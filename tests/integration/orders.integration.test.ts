import { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { ORDER_CREATED_OUTBOX_TYPE, ordersFacade } from "../../src/modules/orders/index.js";
import { OrderModel } from "../../src/modules/orders/order.model.js";
import { createOrderService } from "../../src/modules/orders/order.service.js";
import { LedgerEntryModel } from "../../src/modules/wallet-ledger/ledger-entry.model.js";
import { WalletModel } from "../../src/modules/wallet-ledger/wallet.model.js";
import { sha256Hex } from "../../src/platform/auth/token-hash.util.js";
import { connectMongo, disconnectMongo } from "../../src/platform/database/mongo.client.js";
import type { ApiEnvelope } from "../../src/platform/http/envelope.js";
import { createMerchantRateLimiter } from "../../src/platform/http/rate-limit.middleware.js";
import { createLogger } from "../../src/platform/logging/logger.js";
import { OutboxJobModel } from "../../src/platform/outbox/outbox.model.js";
import { OutboxRunner } from "../../src/platform/outbox/outbox.runner.js";
import { BranchModel } from "../../src/platform/tenant/branch.model.js";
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

function planUsesIndexScanWithoutBlockingSort(plan: unknown): boolean {
  const serialized = JSON.stringify(plan);
  return (
    serialized.includes('"IXSCAN"') &&
    !serialized.includes('"COLLSCAN"') &&
    !serialized.includes('"SORT"')
  );
}

interface OrderCreateResponseData {
  orderId: string;
  externalOrderId: string;
  externalBranchId: string;
  customerPhone: string | null;
  currency: "SAR" | "KWD" | "AED";
  grossTotal: number;
  discount: number;
  walletRedeemed: number;
  netPaid: number;
  cashbackEarned: number;
  walletBalance: {
    currentBalance: number;
    heldBalance: number;
    availableBalance: number;
  } | null;
  status: "closed" | "voided" | "refunded";
  completedAt: string;
}

describe("T005 Integration: POS Order Sync & Loyalty Cashback Earn (orders)", () => {
  const silentLogger = createLogger({ level: "silent", pretty: false });
  const highLimitMerchantLimiter = createMerchantRateLimiter(10_000, 60_000);

  const app = createApp({
    logger: silentLogger,
    ordersRouterOptions: {
      merchantRateLimiter: highLimitMerchantLimiter,
    },
  });

  const merchantAToken = "pos_token_merchant_a_t005_secret";
  const merchantBToken = "pos_token_merchant_b_t005_secret";
  const merchantKwdToken = "pos_token_merchant_kwd_t005_secret";

  let merchantAId: string;
  let merchantBId: string;
  let merchantKwdId: string;
  let branchA1Id: string;
  let branchA2Id: string;

  beforeAll(async () => {
    await connectMongo(TEST_MONGODB_URI, "test");
    await Promise.all([
      MerchantModel.syncIndexes(),
      BranchModel.syncIndexes(),
      OrderModel.syncIndexes(),
      WalletModel.syncIndexes(),
      LedgerEntryModel.syncIndexes(),
      OutboxJobModel.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    highLimitMerchantLimiter.reset();

    await Promise.all([
      MerchantModel.deleteMany({}),
      BranchModel.deleteMany({}),
      OrderModel.deleteMany({}),
      WalletModel.deleteMany({}),
      LedgerEntryModel.collection.deleteMany({}),
      OutboxJobModel.deleteMany({}),
    ]);

    const [merchantA, merchantB, merchantKwd] = await MerchantModel.create([
      {
        name: { en: "Riyadh Roasters", ar: "محمصة الرياض" },
        currency: "SAR",
        cashbackRateBps: 1000, // 10%
        posTokenHash: sha256Hex(merchantAToken),
        isActive: true,
      },
      {
        name: { en: "Jeddah Bakery", ar: "مخبز جدة" },
        currency: "SAR",
        cashbackRateBps: 500, // 5%
        posTokenHash: sha256Hex(merchantBToken),
        isActive: true,
      },
      {
        name: { en: "Kuwait Grill", ar: "مشويات الكويت" },
        currency: "KWD",
        cashbackRateBps: 500, // 5%
        posTokenHash: sha256Hex(merchantKwdToken),
        isActive: true,
      },
    ]);

    merchantAId = merchantA!._id.toString();
    merchantBId = merchantB!._id.toString();
    merchantKwdId = merchantKwd!._id.toString();

    const [branchA1, branchA2] = await BranchModel.create([
      {
        merchantId: merchantA!._id,
        externalBranchId: "BR-RIYADH-01",
        name: { en: "Olaya Branch", ar: "فرع العليا" },
        isActive: true,
      },
      {
        merchantId: merchantA!._id,
        externalBranchId: "BR-RIYADH-02",
        name: { en: "Malqa Branch", ar: "فرع الملقا" },
        isActive: true,
      },
      {
        merchantId: merchantA!._id,
        externalBranchId: "BR-INACTIVE",
        name: { en: "Closed Branch", ar: "فرع مغلق" },
        isActive: false,
      },
      {
        merchantId: merchantB!._id,
        externalBranchId: "BR-JEDDAH-01",
        name: { en: "Tahlia Branch", ar: "فرع التحلية" },
        isActive: true,
      },
      {
        merchantId: merchantKwd!._id,
        externalBranchId: "BR-KUWAIT-01",
        name: { en: "Salmiya Branch", ar: "فرع السالمية" },
        isActive: true,
      },
    ]);

    branchA1Id = branchA1!._id.toString();
    branchA2Id = branchA2!._id.toString();
  });

  afterAll(async () => {
    highLimitMerchantLimiter.dispose();
    await disconnectMongo();
  });

  it("AC1 & AC2: records partial-wallet SAR order atomically, credits net-paid cashback (70 SAR -> 7.00 SAR), writes balanced double-entry ledger, and enqueues order.created", async () => {
    const res = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send({
        externalOrderId: "POS-ORD-2026-0001",
        externalBranchId: "BR-RIYADH-01",
        customerPhone: "+966 50 123 4567",
        items: [
          {
            externalItemId: "ITEM-LATTE-01",
            name: { en: "Iced Latte", ar: "لاتيه مثلج" },
            unitPrice: 25.0,
            quantity: 4,
          },
        ],
        grossTotal: 100.0,
        discount: 0,
        walletRedeemed: 30.0,
        netPaid: 70.0,
        completedAt: "2026-12-14T18:30:00.000Z",
      });

    expect(res.status).toBe(200);
    const body = res.body as ApiEnvelope<OrderCreateResponseData>;
    expect(body.statusCode).toBe(200);
    expect(body.message.en).toBe("Order recorded successfully");
    expect(body.message.ar).toBeTruthy();
    expect(body.data).toMatchObject({
      externalOrderId: "POS-ORD-2026-0001",
      externalBranchId: "BR-RIYADH-01",
      customerPhone: "+966501234567",
      currency: "SAR",
      grossTotal: 100,
      discount: 0,
      walletRedeemed: 30,
      netPaid: 70,
      cashbackEarned: 7,
      walletBalance: {
        currentBalance: 7,
        heldBalance: 0,
        availableBalance: 7,
      },
      status: "closed",
      completedAt: "2026-12-14T18:30:00.000Z",
    });

    const savedOrder = await OrderModel.findOne({
      merchantId: new Types.ObjectId(merchantAId),
      externalOrderId: "POS-ORD-2026-0001",
    }).exec();
    expect(savedOrder).not.toBeNull();
    expect(savedOrder?.grossTotalMinor).toBe(10000);
    expect(savedOrder?.walletRedeemedMinor).toBe(3000);
    expect(savedOrder?.netPaidMinor).toBe(7000);
    expect(savedOrder?.cashbackEarnedMinor).toBe(700);

    const wallet = await WalletModel.findOne({
      merchantId: new Types.ObjectId(merchantAId),
      customerPhone: "+966501234567",
    }).exec();
    expect(wallet?.currentBalanceMinor).toBe(700);
    expect(wallet?.heldBalanceMinor).toBe(0);

    const ledgerEntries = await LedgerEntryModel.find({
      merchantId: new Types.ObjectId(merchantAId),
    }).exec();
    expect(ledgerEntries).toHaveLength(2);
    const ledgerSum = ledgerEntries.reduce((acc, e) => acc + e.amountMinor, 0);
    expect(ledgerSum).toBe(0);
    expect(ledgerEntries.find((e) => e.accountType === "customer_wallet")?.amountMinor).toBe(700);
    expect(ledgerEntries.find((e) => e.accountType === "merchant_liability")?.amountMinor).toBe(
      -700,
    );

    const outboxJobs = await OutboxJobModel.find({
      merchantId: new Types.ObjectId(merchantAId),
      type: ORDER_CREATED_OUTBOX_TYPE,
    }).exec();
    expect(outboxJobs).toHaveLength(1);
    expect(outboxJobs[0]?.status).toBe("pending");
    expect(outboxJobs[0]?.payload).toMatchObject({
      orderId: savedOrder!._id.toString(),
      externalOrderId: "POS-ORD-2026-0001",
      branchId: branchA1Id,
      netPaidMinor: 7000,
      cashbackEarnedMinor: 700,
    });
  });

  it("AC6: handles KWD 3-decimal precision without float drift and rejects excessive decimal places", async () => {
    const okRes = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantKwdToken)
      .send({
        externalOrderId: "KWD-ORD-001",
        externalBranchId: "BR-KUWAIT-01",
        customerPhone: "+96550123456",
        items: [
          {
            externalItemId: "ITEM-GRILL",
            name: { en: "Mixed Grill", ar: "مشويات مشكلة" },
            unitPrice: 10.5,
            quantity: 1,
          },
        ],
        grossTotal: 10.5,
      });

    expect(okRes.status).toBe(200);
    const body = okRes.body as ApiEnvelope<OrderCreateResponseData>;
    expect(body.data.currency).toBe("KWD");
    expect(body.data.netPaid).toBe(10.5);
    expect(body.data.cashbackEarned).toBe(0.525);

    const wallet = await WalletModel.findOne({
      merchantId: new Types.ObjectId(merchantKwdId),
      customerPhone: "+96550123456",
    }).exec();
    expect(wallet?.currentBalanceMinor).toBe(525);

    const badPrecision = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantKwdToken)
      .send({
        externalOrderId: "KWD-ORD-BAD",
        externalBranchId: "BR-KUWAIT-01",
        items: [
          {
            externalItemId: "ITEM-GRILL",
            name: { en: "Mixed Grill", ar: "مشويات مشكلة" },
            unitPrice: "1.2345",
            quantity: 1,
          },
        ],
        grossTotal: "1.2345",
      });

    expect(badPrecision.status).toBe(400);
  });

  it("AC3: sequential duplicate externalOrderId returns 409 Conflict and leaves wallet, ledger, and outbox untouched", async () => {
    const payload = {
      externalOrderId: "POS-ORD-DUP-01",
      externalBranchId: "BR-RIYADH-01",
      customerPhone: "+966501112222",
      items: [
        {
          externalItemId: "ITEM-1",
          name: { en: "Espresso", ar: "إسبريسو" },
          unitPrice: 20,
          quantity: 1,
        },
      ],
      grossTotal: 20,
    };

    const first = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send(payload);
    expect(first.status).toBe(200);

    const second = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send(payload);
    expect(second.status).toBe(409);
    expect((second.body as ApiEnvelope<null>).message.ar).toBeTruthy();

    expect(await OrderModel.countDocuments({ merchantId: new Types.ObjectId(merchantAId) })).toBe(
      1,
    );
    const wallet = await WalletModel.findOne({
      merchantId: new Types.ObjectId(merchantAId),
      customerPhone: "+966501112222",
    }).exec();
    expect(wallet?.currentBalanceMinor).toBe(200); // credited once (10% of 20.00 SAR = 200 halalas)
    expect(
      await LedgerEntryModel.countDocuments({ merchantId: new Types.ObjectId(merchantAId) }),
    ).toBe(2);
    expect(
      await OutboxJobModel.countDocuments({
        merchantId: new Types.ObjectId(merchantAId),
        type: ORDER_CREATED_OUTBOX_TYPE,
      }),
    ).toBe(1);
  });

  it("AC3 (concurrency): 5 parallel identical order-create requests yield exactly 1x 200 and 4x 409 with single cashback credit", async () => {
    const payload = {
      externalOrderId: "POS-ORD-RACE-01",
      externalBranchId: "BR-RIYADH-01",
      customerPhone: "+966509998888",
      items: [
        {
          externalItemId: "ITEM-1",
          name: { en: "Cappuccino", ar: "كابتشينو" },
          unitPrice: 50,
          quantity: 1,
        },
      ],
      grossTotal: 50,
    };

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post("/api/v1/pos/order-create")
          .set("x-pos-token", merchantAToken)
          .send(payload),
      ),
    );

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409, 409, 409, 409]);

    const wallet = await WalletModel.findOne({
      merchantId: new Types.ObjectId(merchantAId),
      customerPhone: "+966509998888",
    }).exec();
    expect(wallet?.currentBalanceMinor).toBe(500);

    expect(
      await LedgerEntryModel.countDocuments({ merchantId: new Types.ObjectId(merchantAId) }),
    ).toBe(2);
    expect(
      await OutboxJobModel.countDocuments({
        merchantId: new Types.ObjectId(merchantAId),
        type: ORDER_CREATED_OUTBOX_TYPE,
      }),
    ).toBe(1);
  });

  it("AC8 (concurrency): 5 parallel distinct orders for the same customer retry WriteConflict cleanly and preserve exact wallet/ledger parity", async () => {
    const customerPhone = "+966507776666";

    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        request(app)
          .post("/api/v1/pos/order-create")
          .set("x-pos-token", merchantAToken)
          .send({
            externalOrderId: `POS-ORD-CONCURRENT-${idx + 1}`,
            externalBranchId: "BR-RIYADH-01",
            customerPhone,
            items: [
              {
                externalItemId: "ITEM-1",
                name: { en: "Flat White", ar: "فلات وايت" },
                unitPrice: 20,
                quantity: 1,
              },
            ],
            grossTotal: 20, // 200 halalas cashback each x 5 = 1000 halalas
          }),
      ),
    );

    expect(responses.every((r) => r.status === 200)).toBe(true);

    const wallet = await WalletModel.findOne({
      merchantId: new Types.ObjectId(merchantAId),
      customerPhone,
    }).exec();
    expect(wallet?.currentBalanceMinor).toBe(1000);

    const ledgerEntries = await LedgerEntryModel.find({
      merchantId: new Types.ObjectId(merchantAId),
    }).exec();
    expect(ledgerEntries).toHaveLength(10);

    const customerSum = ledgerEntries
      .filter((e) => e.accountType === "customer_wallet")
      .reduce((acc, e) => acc + e.amountMinor, 0);
    const totalSum = ledgerEntries.reduce((acc, e) => acc + e.amountMinor, 0);

    expect(customerSum).toBe(wallet?.currentBalanceMinor);
    expect(totalSum).toBe(0);
  });

  it("AC4: same externalOrderId succeeds independently for Merchant B with full tenant & wallet isolation", async () => {
    const sharedOrderId = "SHARED-ORD-999";
    const sharedPhone = "+966503334444";

    const resA = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send({
        externalOrderId: sharedOrderId,
        externalBranchId: "BR-RIYADH-01",
        customerPhone: sharedPhone,
        items: [
          {
            externalItemId: "ITEM-A",
            name: { en: "Item A", ar: "صنف أ" },
            unitPrice: 100,
            quantity: 1,
          },
        ],
        grossTotal: 100,
      });

    const resB = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantBToken)
      .send({
        externalOrderId: sharedOrderId,
        externalBranchId: "BR-JEDDAH-01",
        customerPhone: sharedPhone,
        items: [
          {
            externalItemId: "ITEM-B",
            name: { en: "Item B", ar: "صنف ب" },
            unitPrice: 100,
            quantity: 1,
          },
        ],
        grossTotal: 100,
      });

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect((resA.body as ApiEnvelope<OrderCreateResponseData>).data.cashbackEarned).toBe(10);
    expect((resB.body as ApiEnvelope<OrderCreateResponseData>).data.cashbackEarned).toBe(5);

    const walletA = await WalletModel.findOne({
      merchantId: new Types.ObjectId(merchantAId),
      customerPhone: sharedPhone,
    }).exec();
    const walletB = await WalletModel.findOne({
      merchantId: new Types.ObjectId(merchantBId),
      customerPhone: sharedPhone,
    }).exec();

    expect(walletA?.currentBalanceMinor).toBe(1000);
    expect(walletB?.currentBalanceMinor).toBe(500);

    // Spoofed merchantId in request body must be ignored in favor of req.merchant.merchantId
    const spoofedRes = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send({
        merchantId: merchantBId,
        externalOrderId: "SPOOF-MERCHANT-ORD-1",
        externalBranchId: "BR-RIYADH-01",
        items: [
          {
            externalItemId: "ITEM-A",
            name: { en: "Item A", ar: "صنف أ" },
            unitPrice: 20,
            quantity: 1,
          },
        ],
        grossTotal: 20,
      });
    expect(spoofedRes.status).toBe(200);
    expect(
      await OrderModel.findOne({
        merchantId: new Types.ObjectId(merchantAId),
        externalOrderId: "SPOOF-MERCHANT-ORD-1",
      }).exec(),
    ).not.toBeNull();
    expect(
      await OrderModel.findOne({
        merchantId: new Types.ObjectId(merchantBId),
        externalOrderId: "SPOOF-MERCHANT-ORD-1",
      }).exec(),
    ).toBeNull();
  });

  it("AC5: anonymous order (no customerPhone) persists order and outbox job with zero wallets and zero ledger entries", async () => {
    const res = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send({
        externalOrderId: "POS-ORD-ANON-01",
        externalBranchId: "BR-RIYADH-01",
        items: [
          {
            externalItemId: "ITEM-WATER",
            name: { en: "Water", ar: "ماء" },
            unitPrice: 5,
            quantity: 2,
          },
        ],
        grossTotal: 10,
      });

    expect(res.status).toBe(200);
    const body = res.body as ApiEnvelope<OrderCreateResponseData>;
    expect(body.data.customerPhone).toBeNull();
    expect(body.data.cashbackEarned).toBe(0);
    expect(body.data.walletBalance).toBeNull();

    expect(await OrderModel.countDocuments({ merchantId: new Types.ObjectId(merchantAId) })).toBe(
      1,
    );
    expect(await WalletModel.countDocuments({})).toBe(0);
    expect(await LedgerEntryModel.countDocuments({})).toBe(0);
    expect(
      await OutboxJobModel.countDocuments({
        merchantId: new Types.ObjectId(merchantAId),
        type: ORDER_CREATED_OUTBOX_TYPE,
      }),
    ).toBe(1);
  });

  it("AC7: rolls back entire MongoDB transaction if walletLedgerFacade.creditCashback fails mid-transaction", async () => {
    const failingService = createOrderService({
      walletLedger: {
        creditCashback: () => Promise.reject(new Error("Simulated wallet ledger failure")),
      },
    });

    await expect(
      failingService.createOrder({
        merchantId: merchantAId,
        currency: "SAR",
        cashbackRateBps: 1000,
        externalOrderId: "POS-ORD-ROLLBACK-01",
        externalBranchId: "BR-RIYADH-01",
        customerPhone: "+966505554444",
        items: [
          {
            externalItemId: "ITEM-1",
            name: { en: "Tea", ar: "شاي" },
            unitPriceMinor: 1000,
            quantity: 1,
            lineTotalMinor: 1000,
          },
        ],
        grossTotalMinor: 1000,
        discountMinor: 0,
        walletRedeemedMinor: 0,
        netPaidMinor: 1000,
      }),
    ).rejects.toThrow("Simulated wallet ledger failure");

    expect(await OrderModel.countDocuments({})).toBe(0);
    expect(await WalletModel.countDocuments({})).toBe(0);
    expect(await LedgerEntryModel.countDocuments({})).toBe(0);
    expect(await OutboxJobModel.countDocuments({})).toBe(0);
  });

  it("enforces auth (401), branch isolation/active status (404), and per-merchant rate limiting (429)", async () => {
    const noAuth = await request(app).post("/api/v1/pos/order-create").send({});
    expect(noAuth.status).toBe(401);

    const unknownBranch = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send({
        externalOrderId: "POS-ORD-404-1",
        externalBranchId: "BR-JEDDAH-01", // belongs to Merchant B
        items: [
          {
            externalItemId: "ITEM-1",
            name: { en: "Tea", ar: "شاي" },
            unitPrice: 10,
            quantity: 1,
          },
        ],
        grossTotal: 10,
      });
    expect(unknownBranch.status).toBe(404);

    const inactiveBranch = await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send({
        externalOrderId: "POS-ORD-404-2",
        externalBranchId: "BR-INACTIVE",
        items: [
          {
            externalItemId: "ITEM-1",
            name: { en: "Tea", ar: "شاي" },
            unitPrice: 10,
            quantity: 1,
          },
        ],
        grossTotal: 10,
      });
    expect(inactiveBranch.status).toBe(404);

    const tightLimiter = createMerchantRateLimiter(1, 60_000);
    try {
      const rateLimitedApp = createApp({
        logger: silentLogger,
        ordersRouterOptions: {
          merchantRateLimiter: tightLimiter,
        },
      });

      const first = await request(rateLimitedApp)
        .post("/api/v1/pos/order-create")
        .set("x-pos-token", merchantAToken)
        .send({
          externalOrderId: "POS-ORD-RL-1",
          externalBranchId: "BR-RIYADH-01",
          items: [
            {
              externalItemId: "ITEM-1",
              name: { en: "Tea", ar: "شاي" },
              unitPrice: 10,
              quantity: 1,
            },
          ],
          grossTotal: 10,
        });
      expect(first.status).toBe(200);

      const second = await request(rateLimitedApp)
        .post("/api/v1/pos/order-create")
        .set("x-pos-token", merchantAToken)
        .send({
          externalOrderId: "POS-ORD-RL-2",
          externalBranchId: "BR-RIYADH-01",
          items: [
            {
              externalItemId: "ITEM-1",
              name: { en: "Tea", ar: "شاي" },
              unitPrice: 10,
              quantity: 1,
            },
          ],
          grossTotal: 10,
        });
      expect(second.status).toBe(429);
      expect(second.headers["retry-after"]).toBeDefined();
    } finally {
      tightLimiter.dispose();
    }
  });

  it("AC9 & AC10: ordersFacade reads by date range, transitions status closed -> voided, OutboxRunner completes order.created, and explain() confirms IXSCAN on all 3 ESR indexes", async () => {
    const t1 = "2026-12-14T10:00:00.000Z";
    const t2 = "2026-12-14T14:00:00.000Z";

    await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send({
        externalOrderId: "POS-ORD-FACADE-1",
        externalBranchId: "BR-RIYADH-01",
        items: [
          {
            externalItemId: "ITEM-1",
            name: { en: "Tea", ar: "شاي" },
            unitPrice: 10,
            quantity: 1,
          },
        ],
        grossTotal: 10,
        completedAt: t1,
      });

    await request(app)
      .post("/api/v1/pos/order-create")
      .set("x-pos-token", merchantAToken)
      .send({
        externalOrderId: "POS-ORD-FACADE-2",
        externalBranchId: "BR-RIYADH-02",
        items: [
          {
            externalItemId: "ITEM-2",
            name: { en: "Cake", ar: "كيك" },
            unitPrice: 25,
            quantity: 1,
          },
        ],
        grossTotal: 25,
        completedAt: t2,
      });

    const startUtc = new Date("2026-12-14T00:00:00.000Z");
    const endUtc = new Date("2026-12-15T00:00:00.000Z");

    const allOrders = await ordersFacade.readOrdersByDateRange({
      merchantId: merchantAId,
      startUtc,
      endUtc,
    });
    expect(allOrders).toHaveLength(2);
    expect(allOrders[0]?.externalOrderId).toBe("POS-ORD-FACADE-2");

    const branch1Orders = await ordersFacade.readOrdersByDateRange({
      merchantId: merchantAId,
      branchId: branchA1Id,
      startUtc,
      endUtc,
    });
    expect(branch1Orders).toHaveLength(1);
    expect(branch1Orders[0]?.externalOrderId).toBe("POS-ORD-FACADE-1");

    const voided = await ordersFacade.updateOrderStatus({
      merchantId: merchantAId,
      externalOrderId: "POS-ORD-FACADE-1",
      status: "voided",
    });
    expect(voided.status).toBe("voided");

    // Second transition from non-closed status must fail with 409
    await expect(
      ordersFacade.updateOrderStatus({
        merchantId: merchantAId,
        externalOrderId: "POS-ORD-FACADE-1",
        status: "refunded",
      }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // OutboxRunner processing order.created marks jobs completed
    const runner = new OutboxRunner({ logger: silentLogger });
    let handledCount = 0;
    runner.registerHandler(ORDER_CREATED_OUTBOX_TYPE, () => {
      handledCount += 1;
      return Promise.resolve();
    });

    while (await runner.processNextJob()) {
      // drain
    }
    expect(handledCount).toBe(2);
    const completedJobs = await OutboxJobModel.countDocuments({
      type: ORDER_CREATED_OUTBOX_TYPE,
      status: "completed",
    });
    expect(completedJobs).toBe(2);

    // Verify IXSCAN (zero COLLSCAN, zero blocking SORT) and bounded totalDocsExamined on all 3 ESR indexes
    const merchantObjectId = new Types.ObjectId(merchantAId);
    const branchObjectId = new Types.ObjectId(branchA2Id);

    const explainByExternalId = (await OrderModel.findOne({
      merchantId: merchantObjectId,
      externalOrderId: "POS-ORD-FACADE-1",
    })
      .explain("executionStats")
      .exec()) as unknown as ExplainPlan;
    expect(
      planUsesIndexScanWithoutBlockingSort(explainByExternalId.queryPlanner?.winningPlan),
    ).toBe(true);
    expect(explainByExternalId.executionStats?.totalDocsExamined).toBe(1);

    const explainMerchantRange = (await OrderModel.find({
      merchantId: merchantObjectId,
      completedAt: { $gte: startUtc, $lt: endUtc },
    })
      .sort({ completedAt: -1 })
      .explain("executionStats")
      .exec()) as unknown as ExplainPlan;
    expect(
      planUsesIndexScanWithoutBlockingSort(explainMerchantRange.queryPlanner?.winningPlan),
    ).toBe(true);
    expect(explainMerchantRange.executionStats?.totalDocsExamined).toBe(2);

    const explainBranchRange = (await OrderModel.find({
      merchantId: merchantObjectId,
      branchId: branchObjectId,
      completedAt: { $gte: startUtc, $lt: endUtc },
    })
      .sort({ completedAt: -1 })
      .explain("executionStats")
      .exec()) as unknown as ExplainPlan;
    expect(planUsesIndexScanWithoutBlockingSort(explainBranchRange.queryPlanner?.winningPlan)).toBe(
      true,
    );
    expect(explainBranchRange.executionStats?.totalDocsExamined).toBe(1);
  });
});
