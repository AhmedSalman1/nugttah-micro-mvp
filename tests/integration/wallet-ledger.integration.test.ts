import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import {
  WalletHoldSweeper,
  walletLedgerFacade,
  type WalletBalanceDto,
  type WalletHoldDto,
} from "../../src/modules/wallet-ledger/index.js";
import { LedgerEntryModel } from "../../src/modules/wallet-ledger/ledger-entry.model.js";
import { VoucherModel } from "../../src/modules/wallet-ledger/voucher.model.js";
import { WalletHoldModel } from "../../src/modules/wallet-ledger/wallet-hold.model.js";
import { WalletModel } from "../../src/modules/wallet-ledger/wallet.model.js";
import { sha256Hex } from "../../src/platform/auth/token-hash.util.js";
import { connectMongo, disconnectMongo } from "../../src/platform/database/mongo.client.js";
import { withTransactionRetry } from "../../src/platform/database/transaction.helper.js";
import type { ApiEnvelope } from "../../src/platform/http/envelope.js";
import {
  createMerchantRateLimiter,
  createRateLimiter,
  createRewardCheckRateLimiter,
  createRewardRedeemRateLimiter,
} from "../../src/platform/http/rate-limit.middleware.js";
import { createLogger } from "../../src/platform/logging/logger.js";
import { OutboxJobModel } from "../../src/platform/outbox/outbox.model.js";
import { MerchantModel } from "../../src/platform/tenant/merchant.model.js";

const TEST_MONGODB_URI =
  process.env["MONGODB_TEST_URI"] ??
  "mongodb://localhost:27017/nugttah_test?replicaSet=rs0&directConnection=true";

interface ExplainPlan {
  queryPlanner?: {
    winningPlan?: unknown;
  };
  executionStats?: {
    totalDocsExamined?: number;
    nReturned?: number;
  };
}

function planUsesIndexScan(plan: unknown): boolean {
  const serialized = JSON.stringify(plan);
  return serialized.includes('"IXSCAN"') && !serialized.includes('"COLLSCAN"');
}

function planHasNoBlockingSort(plan: unknown): boolean {
  return !JSON.stringify(plan).includes('"stage":"SORT"');
}

describe("T004 Integration: Wallet, Double-Entry Ledger, Vouchers & Hold Lifecycle (wallet-ledger)", () => {
  const silentLogger = createLogger({ level: "silent", pretty: false });

  // Dedicated high-limit app for concurrency tests so parallel races hit MongoDB directly
  const highLimitMerchantLimiter = createMerchantRateLimiter(10_000, 60_000);
  const highLimitCheckLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10_000,
    keyGenerator: () => "test-check",
  });
  const highLimitRedeemLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 10_000,
    keyGenerator: () => "test-redeem",
  });

  const app = createApp({
    logger: silentLogger,
    walletLedgerRouterOptions: {
      merchantRateLimiter: highLimitMerchantLimiter,
      rewardCheckRateLimiter: highLimitCheckLimiter,
      rewardRedeemRateLimiter: highLimitRedeemLimiter,
    },
  });

  const merchantAToken = "pos_token_merchant_a_t004_secret";
  const merchantKwdToken = "pos_token_merchant_kwd_t004_secret";

  let merchantAId: string;
  let merchantKwdId: string;

  beforeAll(async () => {
    await connectMongo(TEST_MONGODB_URI, "test");
    await Promise.all([
      MerchantModel.syncIndexes(),
      VoucherModel.syncIndexes(),
      WalletModel.syncIndexes(),
      WalletHoldModel.syncIndexes(),
      LedgerEntryModel.syncIndexes(),
      OutboxJobModel.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    highLimitMerchantLimiter.reset();
    highLimitCheckLimiter.reset();
    highLimitRedeemLimiter.reset();

    await Promise.all([
      MerchantModel.deleteMany({}),
      VoucherModel.deleteMany({}),
      WalletModel.deleteMany({}),
      WalletHoldModel.deleteMany({}),
      LedgerEntryModel.collection.deleteMany({}),
      OutboxJobModel.deleteMany({}),
    ]);

    const [merchantA, merchantKwd] = await MerchantModel.create([
      {
        name: { en: "Riyadh Cafe", ar: "مقهى الرياض" },
        currency: "SAR",
        cashbackRateBps: 500,
        posTokenHash: sha256Hex(merchantAToken),
        isActive: true,
      },
      {
        name: { en: "Kuwait Grill", ar: "مشويات الكويت" },
        currency: "KWD",
        cashbackRateBps: 1000,
        posTokenHash: sha256Hex(merchantKwdToken),
        isActive: true,
      },
    ]);

    merchantAId = merchantA!._id.toString();
    merchantKwdId = merchantKwd!._id.toString();
  });

  afterAll(async () => {
    highLimitMerchantLimiter.dispose();
    highLimitCheckLimiter.dispose();
    highLimitRedeemLimiter.dispose();
    await disconnectMongo();
  });

  describe("AC1 & AC2: Single-Use Reward Vouchers & Anti-Enumeration", () => {
    it("checks a valid voucher and atomically redeems it under 10 parallel requests (1 win, 9 vague 404s)", async () => {
      const expiresAt = new Date(Date.now() + 3_600_000);
      await VoucherModel.create({
        merchantId: merchantAId,
        code: "PROMO-SAR-50",
        status: "active",
        valueMinor: 5050,
        currency: "SAR",
        expiresAt,
      });

      const checkRes = await request(app)
        .post("/api/v1/pos/reward-check")
        .set("x-pos-token", merchantAToken)
        .send({ code: "PROMO-SAR-50" });

      expect(checkRes.status).toBe(200);
      const checkBody = checkRes.body as ApiEnvelope<{
        code: string;
        value: number;
        currency: string;
        expiresAt: string;
      }>;
      expect(checkBody.data).toEqual({
        code: "PROMO-SAR-50",
        value: 50.5,
        currency: "SAR",
        expiresAt: expiresAt.toISOString(),
      });

      // Fire 10 concurrent redeem requests
      const responses = await Promise.all(
        Array.from({ length: 10 }, (_, idx) =>
          request(app)
            .post("/api/v1/pos/reward-redeem")
            .set("x-pos-token", merchantAToken)
            .send({ code: "PROMO-SAR-50", externalOrderRef: `POS-ORD-${idx}` }),
        ),
      );

      const winners = responses.filter((r) => r.status === 200);
      const losers = responses.filter((r) => r.status === 404);

      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(9);

      const winBody = winners[0]!.body as ApiEnvelope<{
        code: string;
        status: string;
        value: number;
        currency: string;
        redeemedAt: string;
        redeemedOrderRef: string;
      }>;
      expect(winBody.data.status).toBe("redeemed");
      expect(winBody.data.value).toBe(50.5);
      expect(winBody.data.currency).toBe("SAR");
      expect(winBody.data.redeemedOrderRef).toMatch(/^POS-ORD-\d$/);

      const persisted = await VoucherModel.findOne({
        merchantId: merchantAId,
        code: "PROMO-SAR-50",
      }).exec();
      expect(persisted?.status).toBe("redeemed");
    });

    it("returns identical vague 404 envelope for non-existent, expired, redeemed, and other-merchant vouchers", async () => {
      await VoucherModel.create([
        {
          merchantId: merchantAId,
          code: "EXPIRED-CODE",
          status: "active",
          valueMinor: 1000,
          currency: "SAR",
          expiresAt: new Date(Date.now() - 60_000),
        },
        {
          merchantId: merchantAId,
          code: "USED-CODE",
          status: "redeemed",
          valueMinor: 1000,
          currency: "SAR",
          expiresAt: new Date(Date.now() + 60_000),
          redeemedAt: new Date(),
        },
        {
          merchantId: merchantKwdId,
          code: "OTHER-MERCHANT-CODE",
          status: "active",
          valueMinor: 5000,
          currency: "KWD",
          expiresAt: new Date(Date.now() + 60_000),
        },
      ]);

      const codes = ["DOES-NOT-EXIST", "EXPIRED-CODE", "USED-CODE", "OTHER-MERCHANT-CODE"];

      const checkResults = await Promise.all(
        codes.map((code) =>
          request(app)
            .post("/api/v1/pos/reward-check")
            .set("x-pos-token", merchantAToken)
            .send({ code }),
        ),
      );
      const redeemResults = await Promise.all(
        codes.map((code) =>
          request(app)
            .post("/api/v1/pos/reward-redeem")
            .set("x-pos-token", merchantAToken)
            .send({ code }),
        ),
      );

      const expectedBody = {
        statusCode: 404,
        message: {
          en: "Reward voucher not found or unavailable",
          ar: "قسيمة المكافأة غير موجودة أو غير متاحة",
        },
        data: null,
      };

      for (const res of [...checkResults, ...redeemResults]) {
        expect(res.status).toBe(404);
        expect(res.body).toEqual(expectedBody);
      }
    });
  });

  describe("AC3: Per-Voucher Rate Limits (5/5s check, 1/5s redeem)", () => {
    it("returns 429 with Retry-After and bilingual envelope when voucher rate limits are exceeded", async () => {
      let fakeNow = 1_700_000_000_000;
      const checkLimiter = createRewardCheckRateLimiter(() => fakeNow);
      const redeemLimiter = createRewardRedeemRateLimiter(() => fakeNow);
      const merchantLimiter = createMerchantRateLimiter(1000, 60_000, () => fakeNow);

      const rateLimitedApp = createApp({
        logger: silentLogger,
        walletLedgerRouterOptions: {
          merchantRateLimiter: merchantLimiter,
          rewardCheckRateLimiter: checkLimiter,
          rewardRedeemRateLimiter: redeemLimiter,
        },
      });

      try {
        await VoucherModel.create({
          merchantId: merchantAId,
          code: "RATE-VOUCHER",
          status: "active",
          valueMinor: 2000,
          currency: "SAR",
          expiresAt: new Date(Date.now() + 3_600_000),
        });

        // 5 checks succeed
        for (let i = 0; i < 5; i += 1) {
          const res = await request(rateLimitedApp)
            .post("/api/v1/pos/reward-check")
            .set("x-pos-token", merchantAToken)
            .send({ code: "RATE-VOUCHER" });
          expect(res.status).toBe(200);
        }

        // 6th check within 5s returns 429 with Retry-After
        const blockedCheck = await request(rateLimitedApp)
          .post("/api/v1/pos/reward-check")
          .set("x-pos-token", merchantAToken)
          .send({ code: "RATE-VOUCHER" });
        expect(blockedCheck.status).toBe(429);
        expect(blockedCheck.headers["retry-after"]).toBeDefined();
        expect((blockedCheck.body as ApiEnvelope<null>).message.ar).toBeTruthy();

        // 1st redeem succeeds
        const firstRedeem = await request(rateLimitedApp)
          .post("/api/v1/pos/reward-redeem")
          .set("x-pos-token", merchantAToken)
          .send({ code: "RATE-VOUCHER" });
        expect(firstRedeem.status).toBe(200);

        // 2nd redeem within 5s returns 429
        const blockedRedeem = await request(rateLimitedApp)
          .post("/api/v1/pos/reward-redeem")
          .set("x-pos-token", merchantAToken)
          .send({ code: "RATE-VOUCHER" });
        expect(blockedRedeem.status).toBe(429);
        expect(blockedRedeem.headers["retry-after"]).toBeDefined();

        // Advance clock > 5s -> window resets
        fakeNow += 5001;
        const afterWindow = await request(rateLimitedApp)
          .post("/api/v1/pos/reward-redeem")
          .set("x-pos-token", merchantAToken)
          .send({ code: "RATE-VOUCHER" });
        expect(afterWindow.status).toBe(404); // Already redeemed, not rate-limited
      } finally {
        checkLimiter.dispose();
        redeemLimiter.dispose();
        merchantLimiter.dispose();
      }
    });
  });

  describe("AC4: Wallet Balance, Tenant Isolation & GCC Currency Precision", () => {
    it("returns 0/0/0 for unknown customer without creating a wallet and isolates tenants across SAR & KWD", async () => {
      const phone = "+966501112233";

      const emptyRes = await request(app)
        .post("/api/v1/pos/wallet/check")
        .set("x-pos-token", merchantAToken)
        .send({ customerPhone: "00966 50-111-2233" });

      expect(emptyRes.status).toBe(200);
      expect((emptyRes.body as ApiEnvelope<WalletBalanceDto>).data).toEqual({
        customerPhone: phone,
        currency: "SAR",
        currentBalance: 0,
        heldBalance: 0,
        availableBalance: 0,
      });
      expect(await WalletModel.countDocuments({ merchantId: merchantAId })).toBe(0);

      // Credit same phone in Merchant A (SAR) and Merchant B (KWD) via public facade
      await withTransactionRetry(async (session) => {
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantAId,
            customerPhone: phone,
            currency: "SAR",
            amountMinor: 1050, // 10.50 SAR
            referenceId: "ORD-A-1",
          },
          session,
        );
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantKwdId,
            customerPhone: phone,
            currency: "KWD",
            amountMinor: 12345, // 12.345 KWD
            referenceId: "ORD-K-1",
          },
          session,
        );
      });

      const sarRes = await request(app)
        .post("/api/v1/pos/wallet/check")
        .set("x-pos-token", merchantAToken)
        .send({ customerPhone: phone });
      expect(sarRes.status).toBe(200);
      expect((sarRes.body as ApiEnvelope<WalletBalanceDto>).data).toEqual({
        customerPhone: phone,
        currency: "SAR",
        currentBalance: 10.5,
        heldBalance: 0,
        availableBalance: 10.5,
      });

      const kwdRes = await request(app)
        .post("/api/v1/pos/wallet/check")
        .set("x-pos-token", merchantKwdToken)
        .send({ customerPhone: phone });
      expect(kwdRes.status).toBe(200);
      expect((kwdRes.body as ApiEnvelope<WalletBalanceDto>).data).toEqual({
        customerPhone: phone,
        currency: "KWD",
        currentBalance: 12.345,
        heldBalance: 0,
        availableBalance: 12.345,
      });
    });
  });

  describe("AC5: Hold Placement, Partial & 100% Payment, Concurrency & Idempotency", () => {
    it("supports partial hold (SAR) and 100% full payment hold (KWD) with exact remainingDue", async () => {
      const phone = "+966509998877";
      await withTransactionRetry(async (session) => {
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantAId,
            customerPhone: phone,
            currency: "SAR",
            amountMinor: 10000, // 100.00 SAR
            referenceId: "SEED-SAR",
          },
          session,
        );
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantKwdId,
            customerPhone: phone,
            currency: "KWD",
            amountMinor: 12345, // 12.345 KWD
            referenceId: "SEED-KWD",
          },
          session,
        );
      });

      // Partial payment in SAR
      const partialRes = await request(app)
        .post("/api/v1/pos/wallet/holds")
        .set("x-pos-token", merchantAToken)
        .set("Idempotency-Key", "hold-sar-partial-1")
        .send({ customerPhone: phone, orderTotal: "100.00", amount: "35.50" });

      expect(partialRes.status).toBe(200);
      const partialData = (partialRes.body as ApiEnvelope<WalletHoldDto>).data;
      expect(partialData.status).toBe("held");
      expect(partialData.orderTotal).toBe(100);
      expect(partialData.amount).toBe(35.5);
      expect(partialData.remainingDue).toBe(64.5);
      expect(partialData.availableBalance).toBe(64.5);

      // 100% full order payment in KWD
      const fullRes = await request(app)
        .post("/api/v1/pos/wallet/holds")
        .set("x-pos-token", merchantKwdToken)
        .set("Idempotency-Key", "hold-kwd-full-1")
        .send({ customerPhone: phone, orderTotal: "12.345", amount: "12.345" });

      expect(fullRes.status).toBe(200);
      const fullData = (fullRes.body as ApiEnvelope<WalletHoldDto>).data;
      expect(fullData.remainingDue).toBe(0);
      expect(fullData.availableBalance).toBe(0);

      // Reject amount > orderTotal
      const overOrderRes = await request(app)
        .post("/api/v1/pos/wallet/holds")
        .set("x-pos-token", merchantAToken)
        .set("Idempotency-Key", "hold-sar-over-order")
        .send({ customerPhone: phone, orderTotal: "20.00", amount: "25.00" });
      expect(overOrderRes.status).toBe(400);
    });

    it("prevents negative available balance under 5 parallel 100% hold requests", async () => {
      const phone = "+966507776655";
      await withTransactionRetry(async (session) => {
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantAId,
            customerPhone: phone,
            currency: "SAR",
            amountMinor: 5000, // 50.00 SAR
            referenceId: "SEED-RACE",
          },
          session,
        );
      });

      const responses = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          request(app)
            .post("/api/v1/pos/wallet/holds")
            .set("x-pos-token", merchantAToken)
            .set("Idempotency-Key", `race-hold-${idx}`)
            .send({ customerPhone: phone, orderTotal: 50, amount: 50 }),
        ),
      );

      const successes = responses.filter((r) => r.status === 200);
      const failures = responses.filter((r) => r.status === 400);

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(4);

      const wallet = await WalletModel.findOne({
        merchantId: merchantAId,
        customerPhone: phone,
      }).exec();
      expect(wallet?.currentBalanceMinor).toBe(5000);
      expect(wallet?.heldBalanceMinor).toBe(5000);
      expect((wallet?.currentBalanceMinor ?? 0) - (wallet?.heldBalanceMinor ?? 0)).toBe(0);
    });

    it("enforces Idempotency-Key replay (sequential & concurrent) and returns 409 on parameter mismatch", async () => {
      const phone = "+966503334455";
      await withTransactionRetry(async (session) => {
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantAId,
            customerPhone: phone,
            currency: "SAR",
            amountMinor: 10000,
            referenceId: "SEED-IDEM",
          },
          session,
        );
      });

      // Concurrent identical-key retries
      const concurrent = await Promise.all(
        Array.from({ length: 3 }, () =>
          request(app)
            .post("/api/v1/pos/wallet/holds")
            .set("x-pos-token", merchantAToken)
            .set("Idempotency-Key", "same-idem-key-1")
            .send({ customerPhone: phone, orderTotal: 60, amount: 40 }),
        ),
      );

      for (const res of concurrent) {
        expect(res.status).toBe(200);
      }
      const holdIds = new Set(
        concurrent.map((r) => (r.body as ApiEnvelope<WalletHoldDto>).data.holdId),
      );
      expect(holdIds.size).toBe(1);

      // Wallet was only held once (40.00 SAR)
      const wallet = await WalletModel.findOne({
        merchantId: merchantAId,
        customerPhone: phone,
      }).exec();
      expect(wallet?.heldBalanceMinor).toBe(4000);

      // Same Idempotency-Key with mismatched amount -> 409 Conflict
      const mismatch = await request(app)
        .post("/api/v1/pos/wallet/holds")
        .set("x-pos-token", merchantAToken)
        .set("Idempotency-Key", "same-idem-key-1")
        .send({ customerPhone: phone, orderTotal: 60, amount: 30 });
      expect(mismatch.status).toBe(409);
    });
  });

  describe("AC6: Hold Confirm, Release, Expiry Guard, Sweeper & Confirm-vs-Release Race", () => {
    it("confirms hold atomically, writes balanced double-entry ledger + outbox event, and is idempotent", async () => {
      const phone = "+966501231234";
      await withTransactionRetry(async (session) => {
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantAId,
            customerPhone: phone,
            currency: "SAR",
            amountMinor: 8000,
            referenceId: "SEED-CONFIRM",
          },
          session,
        );
      });

      const holdRes = await request(app)
        .post("/api/v1/pos/wallet/holds")
        .set("x-pos-token", merchantAToken)
        .set("Idempotency-Key", "hold-confirm-1")
        .send({ customerPhone: phone, orderTotal: 50, amount: 30 });
      const holdId = (holdRes.body as ApiEnvelope<WalletHoldDto>).data.holdId;

      // Cross-merchant tenant isolation: Merchant B cannot confirm or release Merchant A's hold
      const crossConfirm = await request(app)
        .post(`/api/v1/pos/wallet/holds/${holdId}/confirm`)
        .set("x-pos-token", merchantKwdToken);
      expect(crossConfirm.status).toBe(404);

      const crossRelease = await request(app)
        .post(`/api/v1/pos/wallet/holds/${holdId}/release`)
        .set("x-pos-token", merchantKwdToken);
      expect(crossRelease.status).toBe(404);

      const confirmRes = await request(app)
        .post(`/api/v1/pos/wallet/holds/${holdId}/confirm`)
        .set("x-pos-token", merchantAToken);
      expect(confirmRes.status).toBe(200);
      const confirmData = (
        confirmRes.body as ApiEnvelope<{
          status: string;
          currentBalance: number;
          heldBalance: number;
          availableBalance: number;
        }>
      ).data;
      expect(confirmData.status).toBe("completed");
      expect(confirmData.currentBalance).toBe(50);
      expect(confirmData.heldBalance).toBe(0);
      expect(confirmData.availableBalance).toBe(50);

      // Verify paired ledger entries sum to 0
      const redeemEntries = await LedgerEntryModel.find({
        merchantId: merchantAId,
        referenceId: holdId,
        type: "wallet_redeem",
      }).exec();
      expect(redeemEntries).toHaveLength(2);
      expect(redeemEntries[0]!.transactionGroupId).toBe(redeemEntries[1]!.transactionGroupId);
      expect(redeemEntries.reduce((sum, entry) => sum + entry.amountMinor, 0)).toBe(0);

      // Verify outbox event enqueued atomically
      const outboxJobs = await OutboxJobModel.find({
        merchantId: merchantAId,
        type: "wallet.hold.completed",
      }).exec();
      expect(outboxJobs).toHaveLength(1);

      // Idempotent repeat confirm returns 200 without duplicating ledger entries
      const repeatConfirm = await request(app)
        .post(`/api/v1/pos/wallet/holds/${holdId}/confirm`)
        .set("x-pos-token", merchantAToken);
      expect(repeatConfirm.status).toBe(200);
      expect(
        await LedgerEntryModel.countDocuments({
          merchantId: merchantAId,
          referenceId: holdId,
          type: "wallet_redeem",
        }),
      ).toBe(2);

      // Release after completed returns 409
      const releaseAfterConfirm = await request(app)
        .post(`/api/v1/pos/wallet/holds/${holdId}/release`)
        .set("x-pos-token", merchantAToken);
      expect(releaseAfterConfirm.status).toBe(409);
    });

    it("releases hold via POS cancel with zero ledger debit and rejects expired unswept hold on confirm", async () => {
      const phone = "+966504564567";
      await withTransactionRetry(async (session) => {
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantAId,
            customerPhone: phone,
            currency: "SAR",
            amountMinor: 10000,
            referenceId: "SEED-RELEASE",
          },
          session,
        );
      });

      const holdRes = await request(app)
        .post("/api/v1/pos/wallet/holds")
        .set("x-pos-token", merchantAToken)
        .set("Idempotency-Key", "hold-cancel-1")
        .send({ customerPhone: phone, orderTotal: 40, amount: 40 });
      const holdId = (holdRes.body as ApiEnvelope<WalletHoldDto>).data.holdId;

      const releaseRes = await request(app)
        .post(`/api/v1/pos/wallet/holds/${holdId}/release`)
        .set("x-pos-token", merchantAToken);
      expect(releaseRes.status).toBe(200);
      expect(
        (releaseRes.body as ApiEnvelope<{ status: string; releaseReason: string }>).data.status,
      ).toBe("released");
      expect(
        (releaseRes.body as ApiEnvelope<{ status: string; releaseReason: string }>).data
          .releaseReason,
      ).toBe("cancelled");

      // Zero wallet_redeem ledger entries created
      expect(
        await LedgerEntryModel.countDocuments({
          merchantId: merchantAId,
          type: "wallet_redeem",
        }),
      ).toBe(0);

      // Confirm after release returns 409
      const confirmAfterRelease = await request(app)
        .post(`/api/v1/pos/wallet/holds/${holdId}/confirm`)
        .set("x-pos-token", merchantAToken);
      expect(confirmAfterRelease.status).toBe(409);

      // Unswept expired hold -> confirm returns 409, then sweeper releases it cleanly
      const expiredHoldRes = await request(app)
        .post("/api/v1/pos/wallet/holds")
        .set("x-pos-token", merchantAToken)
        .set("Idempotency-Key", "hold-expired-1")
        .send({ customerPhone: phone, orderTotal: 25, amount: 25 });
      const expiredHoldId = (expiredHoldRes.body as ApiEnvelope<WalletHoldDto>).data.holdId;

      // Force expiresAt into the past
      await WalletHoldModel.updateOne(
        { _id: expiredHoldId },
        { $set: { expiresAt: new Date(Date.now() - 1000) } },
      ).exec();

      const confirmExpired = await request(app)
        .post(`/api/v1/pos/wallet/holds/${expiredHoldId}/confirm`)
        .set("x-pos-token", merchantAToken);
      expect(confirmExpired.status).toBe(409);

      const sweeper = new WalletHoldSweeper({ logger: silentLogger });
      const sweepSummary = await sweeper.sweepExpiredHolds(new Date());
      expect(sweepSummary.releasedCount).toBe(1);

      const sweptHold = await WalletHoldModel.findById(expiredHoldId).exec();
      expect(sweptHold?.status).toBe("released");
      expect(sweptHold?.releaseReason).toBe("expired");

      const wallet = await WalletModel.findOne({
        merchantId: merchantAId,
        customerPhone: phone,
      }).exec();
      expect(wallet?.currentBalanceMinor).toBe(10000);
      expect(wallet?.heldBalanceMinor).toBe(0);
    });

    it("resolves a concurrent confirm vs release race into exactly one terminal state", async () => {
      const phone = "+966509876543";
      await withTransactionRetry(async (session) => {
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantAId,
            customerPhone: phone,
            currency: "SAR",
            amountMinor: 5000,
            referenceId: "SEED-RACE-TERM",
          },
          session,
        );
      });

      const holdRes = await request(app)
        .post("/api/v1/pos/wallet/holds")
        .set("x-pos-token", merchantAToken)
        .set("Idempotency-Key", "hold-term-race-1")
        .send({ customerPhone: phone, orderTotal: 30, amount: 30 });
      const holdId = (holdRes.body as ApiEnvelope<WalletHoldDto>).data.holdId;

      const [confirmRes, releaseRes] = await Promise.all([
        request(app)
          .post(`/api/v1/pos/wallet/holds/${holdId}/confirm`)
          .set("x-pos-token", merchantAToken),
        request(app)
          .post(`/api/v1/pos/wallet/holds/${holdId}/release`)
          .set("x-pos-token", merchantAToken),
      ]);

      const statuses = [confirmRes.status, releaseRes.status].sort();
      expect(statuses).toEqual([200, 409]);

      const finalHold = await WalletHoldModel.findById(holdId).exec();
      const wallet = await WalletModel.findOne({
        merchantId: merchantAId,
        customerPhone: phone,
      }).exec();

      expect(wallet?.heldBalanceMinor).toBe(0);
      if (finalHold?.status === "completed") {
        expect(wallet?.currentBalanceMinor).toBe(2000);
        expect(
          await LedgerEntryModel.countDocuments({
            merchantId: merchantAId,
            referenceId: holdId,
            type: "wallet_redeem",
          }),
        ).toBe(2);
      } else {
        expect(finalHold?.status).toBe("released");
        expect(wallet?.currentBalanceMinor).toBe(5000);
        expect(
          await LedgerEntryModel.countDocuments({
            merchantId: merchantAId,
            referenceId: holdId,
            type: "wallet_redeem",
          }),
        ).toBe(0);
      }
    });
  });

  describe("AC7: Append-Only Ledger Guard, Public Facade ACID Rollback & IXSCAN Explain Plans", () => {
    it("blocks updates/deletes on ledger_entries and rolls back facade mutations atomically on outer tx abort", async () => {
      const phone = "+966508889900";

      // Commit via facade
      await withTransactionRetry(async (session) => {
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantAId,
            customerPhone: phone,
            currency: "SAR",
            amountMinor: 2000,
            referenceId: "ORD-COMMIT",
          },
          session,
        );
      });

      // Append-only immutability check (query hooks + document.save())
      await expect(
        LedgerEntryModel.updateOne(
          { merchantId: merchantAId },
          { $set: { amountMinor: 9999 } },
        ).exec(),
      ).rejects.toThrow(/append-only/i);

      await expect(LedgerEntryModel.deleteOne({ merchantId: merchantAId }).exec()).rejects.toThrow(
        /append-only/i,
      );

      await expect(
        LedgerEntryModel.findOneAndReplace(
          { merchantId: merchantAId },
          { reason: "tamper" },
        ).exec(),
      ).rejects.toThrow(/append-only/i);

      const persistedEntry = await LedgerEntryModel.findOne({ merchantId: merchantAId }).exec();
      expect(persistedEntry).not.toBeNull();
      persistedEntry!.reason = "tampered";
      await expect(persistedEntry!.save()).rejects.toThrow(/append-only/i);

      // Rollback via outer transaction abort
      await expect(
        withTransactionRetry(async (session) => {
          await walletLedgerFacade.recordAdjustment(
            {
              merchantId: merchantAId,
              customerPhone: phone,
              currency: "SAR",
              amountMinor: -500,
              referenceId: "REP-ROLLBACK",
              reason: "Test rollback",
            },
            session,
          );
          throw new Error("Simulated downstream failure");
        }),
      ).rejects.toThrow("Simulated downstream failure");

      const wallet = await WalletModel.findOne({
        merchantId: merchantAId,
        customerPhone: phone,
      }).exec();
      expect(wallet?.currentBalanceMinor).toBe(2000);
      expect(
        await LedgerEntryModel.countDocuments({
          merchantId: merchantAId,
          referenceId: "REP-ROLLBACK",
        }),
      ).toBe(0);
    });

    it("uses IXSCAN with zero COLLSCAN on all critical wallet-ledger queries", async () => {
      const phone = "+966502223344";
      const now = new Date();

      await VoucherModel.create({
        merchantId: merchantAId,
        code: "EXPLAIN-VOUCHER",
        status: "active",
        valueMinor: 1500,
        currency: "SAR",
        expiresAt: new Date(now.getTime() + 3_600_000),
      });

      await withTransactionRetry(async (session) => {
        await walletLedgerFacade.creditCashback(
          {
            merchantId: merchantAId,
            customerPhone: phone,
            currency: "SAR",
            amountMinor: 3000,
            referenceId: "ORD-EXPLAIN",
          },
          session,
        );
      });

      await request(app)
        .post("/api/v1/pos/wallet/holds")
        .set("x-pos-token", merchantAToken)
        .set("Idempotency-Key", "explain-idem-1")
        .send({ customerPhone: phone, orderTotal: 20, amount: 10 });

      const voucherExplain = (await VoucherModel.find({
        merchantId: merchantAId,
        code: "EXPLAIN-VOUCHER",
        status: "active",
        expiresAt: { $gt: now },
      }).explain("executionStats")) as unknown as ExplainPlan;
      expect(planUsesIndexScan(voucherExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(voucherExplain.executionStats?.totalDocsExamined).toBe(1);

      const walletExplain = (await WalletModel.find({
        merchantId: merchantAId,
        customerPhone: phone,
      }).explain("executionStats")) as unknown as ExplainPlan;
      expect(planUsesIndexScan(walletExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(walletExplain.executionStats?.totalDocsExamined).toBe(1);

      const holdIdemExplain = (await WalletHoldModel.find({
        merchantId: merchantAId,
        idempotencyKey: "explain-idem-1",
      }).explain("executionStats")) as unknown as ExplainPlan;
      expect(planUsesIndexScan(holdIdemExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(holdIdemExplain.executionStats?.totalDocsExamined).toBe(1);

      const holdSweepExplain = (await WalletHoldModel.find({
        status: "held",
        expiresAt: { $lte: now },
      })
        .sort({ expiresAt: 1 })
        .explain("executionStats")) as unknown as ExplainPlan;
      expect(planUsesIndexScan(holdSweepExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(planHasNoBlockingSort(holdSweepExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(holdSweepExplain.executionStats?.totalDocsExamined).toBe(0);

      const ledgerHistoryExplain = (await LedgerEntryModel.find({
        merchantId: merchantAId,
        customerPhone: phone,
      })
        .sort({ createdAt: -1 })
        .explain("executionStats")) as unknown as ExplainPlan;
      expect(planUsesIndexScan(ledgerHistoryExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(planHasNoBlockingSort(ledgerHistoryExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(ledgerHistoryExplain.executionStats?.totalDocsExamined).toBe(1);

      const ledgerReferenceExplain = (await LedgerEntryModel.find({
        merchantId: merchantAId,
        referenceId: "ORD-EXPLAIN",
        type: "cashback_earn",
      }).explain("executionStats")) as unknown as ExplainPlan;
      expect(planUsesIndexScan(ledgerReferenceExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(ledgerReferenceExplain.executionStats?.totalDocsExamined).toBe(2);

      const ledgerLiabilityExplain = (await LedgerEntryModel.findOne({
        merchantId: merchantAId,
        accountType: "merchant_liability",
      })
        .sort({ createdAt: -1 })
        .explain("executionStats")) as unknown as ExplainPlan;
      expect(planUsesIndexScan(ledgerLiabilityExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(planHasNoBlockingSort(ledgerLiabilityExplain.queryPlanner?.winningPlan)).toBe(true);
      expect(ledgerLiabilityExplain.executionStats?.totalDocsExamined).toBe(1);
    });
  });
});
