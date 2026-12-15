import { Types } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../../src/app.js";
import { OrderModel } from "../../../src/modules/orders/order.model.js";
import { LedgerEntryModel } from "../../../src/modules/wallet-ledger/ledger-entry.model.js";
import { DailyAnalyticsModel } from "../../../src/modules/wiser-analytics/daily-analytics.model.js";
import {
  createWiserService,
  formatUtcDate,
  getPreviousUtcDate,
  wiserRollupService,
} from "../../../src/modules/wiser-analytics/index.js";
import { sha256Hex } from "../../../src/platform/auth/token-hash.util.js";
import { resetEnvCache } from "../../../src/platform/config/env.js";
import { connectMongo, disconnectMongo } from "../../../src/platform/database/mongo.client.js";
import { createMerchantRateLimiter } from "../../../src/platform/http/rate-limit.middleware.js";
import { createLogger } from "../../../src/platform/logging/logger.js";
import { BranchModel } from "../../../src/platform/tenant/branch.model.js";
import { MerchantModel } from "../../../src/platform/tenant/merchant.model.js";

const TEST_MONGODB_URI =
  process.env["MONGODB_TEST_URI"] ??
  "mongodb://localhost:27017/nugttah_test?replicaSet=rs0&directConnection=true";

const OPS_OPERATOR_KEY = "ops_operator_key_t007_integration";
const PARTNER_A_KEY = "partner_key_t007_merchant_a";
const PARTNER_B_KEY = "partner_key_t007_merchant_b";
const PARTNER_KWD_KEY = "partner_key_t007_merchant_kwd";
const POS_A_TOKEN = "pos_token_t007_merchant_a";

interface ApiEnvelope<T = unknown> {
  statusCode: number;
  message: { en: string; ar: string };
  data: T;
}

interface MenuEngineeringItemResponse {
  externalItemId: string;
  name: { en: string; ar: string };
  unitsSold: number;
  grossRevenueMinor: number;
  grossRevenue: number;
}

interface MenuEngineeringResponseData {
  period: { startDate: string; endDate: string };
  branchId: string | null;
  currency: string;
  limit: number;
  totalDistinctItems: number;
  topByRevenue: MenuEngineeringItemResponse[];
  bottomByRevenue: MenuEngineeringItemResponse[];
  topByUnitsSold: MenuEngineeringItemResponse[];
  bottomByUnitsSold: MenuEngineeringItemResponse[];
  dataSources: { historicalDaysCount: number; includesLiveTodayUtc: boolean };
}

describe("T007 Integration: Wiser Partner Analytics HTTP API (/api/v1/partner/wiser)", () => {
  const silentLogger = createLogger({ level: "silent", pretty: false });

  let merchantAId: Types.ObjectId;
  let merchantBId: Types.ObjectId;
  let merchantKwdId: Types.ObjectId;
  let branchA1Id: Types.ObjectId;
  let branchA2Id: Types.ObjectId;
  let branchAInactiveId: Types.ObjectId;
  let branchB1Id: Types.ObjectId;
  let branchKwd1Id: Types.ObjectId;

  const originalOpsKey = process.env["OPS_OPERATOR_API_KEY"];

  beforeAll(async () => {
    process.env["OPS_OPERATOR_API_KEY"] = OPS_OPERATOR_KEY;
    resetEnvCache();

    await connectMongo(TEST_MONGODB_URI, "test");
    await Promise.all([
      MerchantModel.syncIndexes(),
      BranchModel.syncIndexes(),
      OrderModel.syncIndexes(),
      LedgerEntryModel.syncIndexes(),
      DailyAnalyticsModel.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    await Promise.all([
      MerchantModel.deleteMany({}),
      BranchModel.deleteMany({}),
      OrderModel.deleteMany({}),
      LedgerEntryModel.collection.deleteMany({}),
      DailyAnalyticsModel.deleteMany({}),
    ]);

    const [merchantA, merchantB, merchantKwd] = await MerchantModel.create([
      {
        name: { en: "Riyadh Roasters", ar: "محمصة الرياض" },
        currency: "SAR",
        cashbackRateBps: 1000,
        posTokenHash: sha256Hex(POS_A_TOKEN),
        partnerApiKeyHash: sha256Hex(PARTNER_A_KEY),
        isActive: true,
      },
      {
        name: { en: "Jeddah Bakery", ar: "مخبز جدة" },
        currency: "SAR",
        cashbackRateBps: 500,
        posTokenHash: sha256Hex("pos_token_t007_merchant_b"),
        partnerApiKeyHash: sha256Hex(PARTNER_B_KEY),
        isActive: true,
      },
      {
        name: { en: "Kuwait Cafe", ar: "مقهى الكويت" },
        currency: "KWD",
        cashbackRateBps: 1000,
        posTokenHash: sha256Hex("pos_token_t007_merchant_kwd"),
        partnerApiKeyHash: sha256Hex(PARTNER_KWD_KEY),
        isActive: true,
      },
    ]);

    if (!merchantA || !merchantB || !merchantKwd) {
      throw new Error("Failed to seed test merchants");
    }

    merchantAId = merchantA._id;
    merchantBId = merchantB._id;
    merchantKwdId = merchantKwd._id;

    const [branchA1, branchA2, branchAInactive, branchB1, branchKwd1] = await BranchModel.create([
      {
        merchantId: merchantAId,
        externalBranchId: "A-BR-1",
        name: { en: "Olaya Branch", ar: "فرع العليا" },
        isActive: true,
      },
      {
        merchantId: merchantAId,
        externalBranchId: "A-BR-2",
        name: { en: "Malqa Branch", ar: "فرع الملقا" },
        isActive: true,
      },
      {
        merchantId: merchantAId,
        externalBranchId: "A-BR-INACTIVE",
        name: { en: "Closed Branch", ar: "فرع مغلق" },
        isActive: false,
      },
      {
        merchantId: merchantBId,
        externalBranchId: "B-BR-1",
        name: { en: "Corniche Branch", ar: "فرع الكورنيش" },
        isActive: true,
      },
      {
        merchantId: merchantKwdId,
        externalBranchId: "KWD-BR-1",
        name: { en: "Salmiya Branch", ar: "فرع السالمية" },
        isActive: true,
      },
    ]);

    if (!branchA1 || !branchA2 || !branchAInactive || !branchB1 || !branchKwd1) {
      throw new Error("Failed to seed test branches");
    }

    branchA1Id = branchA1._id;
    branchA2Id = branchA2._id;
    branchAInactiveId = branchAInactive._id;
    branchB1Id = branchB1._id;
    branchKwd1Id = branchKwd1._id;
  });

  afterAll(async () => {
    if (originalOpsKey === undefined) {
      delete process.env["OPS_OPERATOR_API_KEY"];
    } else {
      process.env["OPS_OPERATOR_API_KEY"] = originalOpsKey;
    }
    resetEnvCache();
    await disconnectMongo();
  });

  describe("Auth boundary, role enforcement, validation & rate limiting", () => {
    it("enforces Bearer auth (401), rejects x-pos-token (401), rejects ops_operator (403), and enforces rate limit (429)", async () => {
      const rateLimiter = createMerchantRateLimiter(2, 60_000);
      const app = createApp({
        logger: silentLogger,
        wiserRouterOptions: { merchantRateLimiter: rateLimiter },
      });

      const todayUtc = formatUtcDate(new Date());
      const query = `?startDate=${todayUtc}&endDate=${todayUtc}`;

      // Missing auth -> 401
      const noAuth = await request(app).get(`/api/v1/partner/wiser/business-health${query}`);
      expect(noAuth.status).toBe(401);
      const noAuthBody = noAuth.body as ApiEnvelope;
      expect(typeof noAuthBody.message.en).toBe("string");
      expect(typeof noAuthBody.message.ar).toBe("string");

      // Invalid bearer -> 401
      const badAuth = await request(app)
        .get(`/api/v1/partner/wiser/business-health${query}`)
        .set("Authorization", "Bearer invalid_key");
      expect(badAuth.status).toBe(401);

      // POS x-pos-token on Partner route -> 401 (A010)
      const posTokenRes = await request(app)
        .get(`/api/v1/partner/wiser/menu-engineering${query}`)
        .set("x-pos-token", POS_A_TOKEN);
      expect(posTokenRes.status).toBe(401);

      // ops_operator token -> 403
      const opsRes = await request(app)
        .get(`/api/v1/partner/wiser/loyalty-roi${query}`)
        .set("Authorization", `Bearer ${OPS_OPERATOR_KEY}`);
      expect(opsRes.status).toBe(403);
      expect((opsRes.body as ApiEnvelope).statusCode).toBe(403);

      // Valid merchant_partner: 2 requests succeed, 3rd hits 429 with Retry-After
      const ok1 = await request(app)
        .get(`/api/v1/partner/wiser/business-health${query}`)
        .set("Authorization", `Bearer ${PARTNER_A_KEY}`);
      expect(ok1.status).toBe(200);

      const ok2 = await request(app)
        .get(`/api/v1/partner/wiser/loyalty-roi${query}`)
        .set("Authorization", `Bearer ${PARTNER_A_KEY}`);
      expect(ok2.status).toBe(200);

      const limited = await request(app)
        .get(`/api/v1/partner/wiser/menu-engineering${query}`)
        .set("Authorization", `Bearer ${PARTNER_A_KEY}`);
      expect(limited.status).toBe(429);
      expect(limited.headers["retry-after"]).toBeDefined();

      rateLimiter.dispose();
    });

    it("returns 400 on invalid query parameters and 404 on unknown/inactive/cross-tenant branchId", async () => {
      const app = createApp({ logger: silentLogger });
      const authHeader = `Bearer ${PARTNER_A_KEY}`;

      // Impossible calendar date
      const resImpossible = await request(app)
        .get("/api/v1/partner/wiser/business-health?startDate=2026-02-30&endDate=2026-03-01")
        .set("Authorization", authHeader);
      expect(resImpossible.status).toBe(400);

      // startDate > endDate
      const resReversed = await request(app)
        .get("/api/v1/partner/wiser/business-health?startDate=2026-12-15&endDate=2026-12-14")
        .set("Authorization", authHeader);
      expect(resReversed.status).toBe(400);

      // Span > 366 days
      const resTooLong = await request(app)
        .get("/api/v1/partner/wiser/loyalty-roi?startDate=2025-01-01&endDate=2026-01-02")
        .set("Authorization", authHeader);
      expect(resTooLong.status).toBe(400);

      // Invalid ObjectId branchId
      const resBadBranch = await request(app)
        .get(
          "/api/v1/partner/wiser/business-health?startDate=2026-12-01&endDate=2026-12-02&branchId=bad-id",
        )
        .set("Authorization", authHeader);
      expect(resBadBranch.status).toBe(400);

      // limit < 1 and limit > 50
      const resLimitLow = await request(app)
        .get(
          "/api/v1/partner/wiser/menu-engineering?startDate=2026-12-01&endDate=2026-12-02&limit=0",
        )
        .set("Authorization", authHeader);
      expect(resLimitLow.status).toBe(400);

      const resLimitHigh = await request(app)
        .get(
          "/api/v1/partner/wiser/menu-engineering?startDate=2026-12-01&endDate=2026-12-02&limit=51",
        )
        .set("Authorization", authHeader);
      expect(resLimitHigh.status).toBe(400);

      // Non-existent branchId -> 404
      const resNotFound = await request(app)
        .get(
          `/api/v1/partner/wiser/business-health?startDate=2026-12-01&endDate=2026-12-02&branchId=${new Types.ObjectId().toString()}`,
        )
        .set("Authorization", authHeader);
      expect(resNotFound.status).toBe(404);

      // Inactive branchId -> 404
      const resInactive = await request(app)
        .get(
          `/api/v1/partner/wiser/menu-engineering?startDate=2026-12-01&endDate=2026-12-02&branchId=${branchAInactiveId.toString()}`,
        )
        .set("Authorization", authHeader);
      expect(resInactive.status).toBe(404);

      // Cross-tenant branchId (belongs to Merchant B) -> 404
      const resCrossTenant = await request(app)
        .get(
          `/api/v1/partner/wiser/loyalty-roi?startDate=2026-12-01&endDate=2026-12-02&branchId=${branchB1Id.toString()}`,
        )
        .set("Authorization", authHeader);
      expect(resCrossTenant.status).toBe(404);
    });
  });

  describe("Hybrid accuracy, branch filtering, multi-tenant isolation & KWD 3-decimal precision", () => {
    it("accurately blends historical daily_analytics rollups with live today-UTC orders and ledger entries across 2 branches and isolates tenants", async () => {
      const now = new Date();
      const todayUtc = formatUtcDate(now);
      const yesterdayUtc = getPreviousUtcDate(now);
      const yesterdayNoon = new Date(`${yesterdayUtc}T12:00:00.000Z`);
      const todayStartPlus1h = new Date(`${todayUtc}T01:00:00.000Z`);

      // Seed yesterday's completed orders for Merchant A (2 branches) + Merchant B (for isolation)
      await OrderModel.create([
        // Merchant A, Branch 1, Yesterday: 2 orders by same customer (+966500000001 -> repeat)
        {
          merchantId: merchantAId,
          branchId: branchA1Id,
          externalOrderId: "A-Y-1",
          customerPhone: "+966500000001",
          items: [
            {
              externalItemId: "ITEM-SHAWARMA",
              name: { en: "Chicken Shawarma", ar: "شاورما دجاج" },
              quantity: 2,
              unitPriceMinor: 2_500,
              lineTotalMinor: 5_000,
            },
            {
              externalItemId: "ITEM-COLA",
              name: { en: "Cola", ar: "كولا" },
              quantity: 1,
              unitPriceMinor: 500,
              lineTotalMinor: 500,
            },
          ],
          grossTotalMinor: 5_500,
          discountMinor: 0,
          walletRedeemedMinor: 500,
          netPaidMinor: 5_000,
          cashbackEarnedMinor: 500,
          currency: "SAR",
          status: "closed",
          completedAt: yesterdayNoon,
        },
        {
          merchantId: merchantAId,
          branchId: branchA1Id,
          externalOrderId: "A-Y-2",
          customerPhone: "+966500000001",
          items: [
            {
              externalItemId: "ITEM-SHAWARMA",
              name: { en: "Chicken Shawarma", ar: "شاورما دجاج" },
              quantity: 1,
              unitPriceMinor: 2_500,
              lineTotalMinor: 2_500,
            },
          ],
          grossTotalMinor: 2_500,
          discountMinor: 0,
          walletRedeemedMinor: 0,
          netPaidMinor: 2_500,
          cashbackEarnedMinor: 250,
          currency: "SAR",
          status: "closed",
          completedAt: new Date(yesterdayNoon.getTime() + 60_000),
        },
        // Merchant A, Branch 2, Yesterday: 1 order by customer +966500000002
        {
          merchantId: merchantAId,
          branchId: branchA2Id,
          externalOrderId: "A-Y-3",
          customerPhone: "+966500000002",
          items: [
            {
              externalItemId: "ITEM-BURGER",
              name: { en: "Beef Burger", ar: "برجر لحم" },
              quantity: 3,
              unitPriceMinor: 3_000,
              lineTotalMinor: 9_000,
            },
          ],
          grossTotalMinor: 9_000,
          discountMinor: 0,
          walletRedeemedMinor: 1_000,
          netPaidMinor: 8_000,
          cashbackEarnedMinor: 800,
          currency: "SAR",
          status: "closed",
          completedAt: yesterdayNoon,
        },
        // Merchant B, Yesterday (must never leak into Merchant A)
        {
          merchantId: merchantBId,
          branchId: branchB1Id,
          externalOrderId: "B-Y-1",
          customerPhone: "+966599999999",
          items: [
            {
              externalItemId: "ITEM-SECRET",
              name: { en: "Secret Cake", ar: "كيك سري" },
              quantity: 99,
              unitPriceMinor: 10_000,
              lineTotalMinor: 990_000,
            },
          ],
          grossTotalMinor: 990_000,
          discountMinor: 0,
          walletRedeemedMinor: 0,
          netPaidMinor: 990_000,
          cashbackEarnedMinor: 49_500,
          currency: "SAR",
          status: "closed",
          completedAt: yesterdayNoon,
        },
      ]);

      // Seed yesterday's ledger entries for Merchant A (merchant-wide: issued 1550, redeemed 1500)
      await LedgerEntryModel.collection.insertMany([
        {
          merchantId: merchantAId,
          transactionGroupId: "grp-a-y-1",
          accountType: "customer_wallet",
          customerPhone: "+966500000001",
          type: "cashback_earn",
          reason: "order_cashback",
          referenceId: "A-Y-1",
          amountMinor: 500,
          balanceAfterMinor: 500,
          currency: "SAR",
          createdAt: yesterdayNoon,
        },
        {
          merchantId: merchantAId,
          transactionGroupId: "grp-a-y-2",
          accountType: "customer_wallet",
          customerPhone: "+966500000001",
          type: "wallet_redeem",
          reason: "voucher_redeem",
          referenceId: "A-Y-1",
          amountMinor: -500,
          balanceAfterMinor: 0,
          currency: "SAR",
          createdAt: yesterdayNoon,
        },
        {
          merchantId: merchantAId,
          transactionGroupId: "grp-a-y-3",
          accountType: "customer_wallet",
          customerPhone: "+966500000001",
          type: "cashback_earn",
          reason: "order_cashback",
          referenceId: "A-Y-2",
          amountMinor: 250,
          balanceAfterMinor: 250,
          currency: "SAR",
          createdAt: yesterdayNoon,
        },
        {
          merchantId: merchantAId,
          transactionGroupId: "grp-a-y-4",
          accountType: "customer_wallet",
          customerPhone: "+966500000002",
          type: "cashback_earn",
          reason: "order_cashback",
          referenceId: "A-Y-3",
          amountMinor: 800,
          balanceAfterMinor: 800,
          currency: "SAR",
          createdAt: yesterdayNoon,
        },
        {
          merchantId: merchantAId,
          transactionGroupId: "grp-a-y-5",
          accountType: "customer_wallet",
          customerPhone: "+966500000002",
          type: "wallet_redeem",
          reason: "voucher_redeem",
          referenceId: "A-Y-3",
          amountMinor: -1_000,
          balanceAfterMinor: 0,
          currency: "SAR",
          createdAt: yesterdayNoon,
        },
      ]);

      // Run T006 rollup for yesterday for both Merchant A and Merchant B
      await wiserRollupService.rollupMerchantDay(merchantAId, yesterdayUtc, now);
      await wiserRollupService.rollupMerchantDay(merchantBId, yesterdayUtc, now);

      // Seed live today-UTC order for Merchant A Branch 1 + live ledger entry
      await OrderModel.create([
        {
          merchantId: merchantAId,
          branchId: branchA1Id,
          externalOrderId: "A-T-1",
          customerPhone: "+966500000003",
          items: [
            {
              externalItemId: "ITEM-SHAWARMA",
              name: { en: "Chicken Shawarma", ar: "شاورما دجاج" },
              quantity: 2,
              unitPriceMinor: 2_500,
              lineTotalMinor: 5_000,
            },
          ],
          grossTotalMinor: 5_000,
          discountMinor: 0,
          walletRedeemedMinor: 500,
          netPaidMinor: 4_500,
          cashbackEarnedMinor: 450,
          currency: "SAR",
          status: "closed",
          completedAt: todayStartPlus1h,
        },
        // Live today-UTC order for Merchant B (must not leak)
        {
          merchantId: merchantBId,
          branchId: branchB1Id,
          externalOrderId: "B-T-1",
          customerPhone: "+966588888888",
          items: [
            {
              externalItemId: "ITEM-SECRET",
              name: { en: "Secret Cake", ar: "كيك سري" },
              quantity: 10,
              unitPriceMinor: 10_000,
              lineTotalMinor: 100_000,
            },
          ],
          grossTotalMinor: 100_000,
          discountMinor: 0,
          walletRedeemedMinor: 0,
          netPaidMinor: 100_000,
          cashbackEarnedMinor: 5_000,
          currency: "SAR",
          status: "closed",
          completedAt: todayStartPlus1h,
        },
      ]);

      await LedgerEntryModel.collection.insertMany([
        {
          merchantId: merchantAId,
          transactionGroupId: "grp-a-t-1",
          accountType: "customer_wallet",
          customerPhone: "+966500000003",
          type: "cashback_earn",
          reason: "order_cashback",
          referenceId: "A-T-1",
          amountMinor: 450,
          balanceAfterMinor: 450,
          currency: "SAR",
          createdAt: todayStartPlus1h,
        },
        {
          merchantId: merchantAId,
          transactionGroupId: "grp-a-t-2",
          accountType: "customer_wallet",
          customerPhone: "+966500000003",
          type: "wallet_redeem",
          reason: "voucher_redeem",
          referenceId: "A-T-1",
          amountMinor: -500,
          balanceAfterMinor: 0,
          currency: "SAR",
          createdAt: todayStartPlus1h,
        },
      ]);

      const app = createApp({
        logger: silentLogger,
        wiserRouterOptions: {
          wiserService: createWiserService({ now: () => now }),
        },
      });
      const authA = `Bearer ${PARTNER_A_KEY}`;

      // 1. Merchant-wide hybrid Business Health (yesterday + today)
      // Yesterday: 3 orders, gross 17000, net 15500, unique 2, repeat 1
      // Today: 1 order, gross 5000, net 4500, unique 1, repeat 0
      // Combined: 4 orders, gross 22000 (220 SAR), net 20000 (200 SAR), AOV 5500 (55 SAR), unique 3, repeat 1 (33.33%)
      const healthRes = await request(app)
        .get(`/api/v1/partner/wiser/business-health?startDate=${yesterdayUtc}&endDate=${todayUtc}`)
        .set("Authorization", authA);

      expect(healthRes.status).toBe(200);
      const healthBody = healthRes.body as ApiEnvelope;
      expect(healthBody.statusCode).toBe(200);
      expect(healthBody.message).toEqual({
        en: "Business health summary retrieved successfully",
        ar: "تم استرجاع ملخص الأداء التجاري بنجاح",
      });
      expect(healthBody.data).toEqual({
        period: { startDate: yesterdayUtc, endDate: todayUtc },
        branchId: null,
        currency: "SAR",
        orderCount: 4,
        grossSalesMinor: 22_000,
        grossSales: 220,
        netPaidMinor: 20_000,
        netPaid: 200,
        averageOrderValueMinor: 5_500,
        averageOrderValue: 55,
        uniqueCustomersCount: 3,
        repeatCustomersCount: 1,
        repeatCustomerRatePct: 33.33,
        dataSources: { historicalDaysCount: 1, includesLiveTodayUtc: true },
      });

      // 2. Branch-filtered hybrid Business Health (Branch A1 only)
      // Yesterday A1: 2 orders, gross 8000, net 7500, unique 1, repeat 1
      // Today A1: 1 order, gross 5000, net 4500, unique 1, repeat 0
      // Combined: 3 orders, gross 13000, net 12000, AOV 4333 (43.33 SAR), unique 2, repeat 1 (50%)
      const branchHealthRes = await request(app)
        .get(
          `/api/v1/partner/wiser/business-health?startDate=${yesterdayUtc}&endDate=${todayUtc}&branchId=${branchA1Id.toString()}`,
        )
        .set("Authorization", authA);

      expect(branchHealthRes.status).toBe(200);
      expect((branchHealthRes.body as ApiEnvelope).data).toEqual({
        period: { startDate: yesterdayUtc, endDate: todayUtc },
        branchId: branchA1Id.toString(),
        currency: "SAR",
        orderCount: 3,
        grossSalesMinor: 13_000,
        grossSales: 130,
        netPaidMinor: 12_000,
        netPaid: 120,
        averageOrderValueMinor: 4_333,
        averageOrderValue: 43.33,
        uniqueCustomersCount: 2,
        repeatCustomersCount: 1,
        repeatCustomerRatePct: 50,
        dataSources: { historicalDaysCount: 1, includesLiveTodayUtc: true },
      });

      // 3. Merchant-wide hybrid Menu Engineering (limit=2)
      // ITEM-SHAWARMA: 2 + 1 (yesterday) + 2 (today) = 5 units, 12500 minor (125 SAR)
      // ITEM-BURGER: 3 units, 9000 minor (90 SAR)
      // ITEM-COLA: 1 unit, 500 minor (5 SAR)
      const menuRes = await request(app)
        .get(
          `/api/v1/partner/wiser/menu-engineering?startDate=${yesterdayUtc}&endDate=${todayUtc}&limit=2`,
        )
        .set("Authorization", authA);

      expect(menuRes.status).toBe(200);
      const menuData = (menuRes.body as ApiEnvelope<MenuEngineeringResponseData>).data;
      expect(menuData.totalDistinctItems).toBe(3);
      expect(menuData.limit).toBe(2);
      expect(menuData.topByRevenue).toEqual([
        {
          externalItemId: "ITEM-SHAWARMA",
          name: { en: "Chicken Shawarma", ar: "شاورما دجاج" },
          unitsSold: 5,
          grossRevenueMinor: 12_500,
          grossRevenue: 125,
        },
        {
          externalItemId: "ITEM-BURGER",
          name: { en: "Beef Burger", ar: "برجر لحم" },
          unitsSold: 3,
          grossRevenueMinor: 9_000,
          grossRevenue: 90,
        },
      ]);
      expect(menuData.bottomByRevenue.map((i) => i.externalItemId)).toEqual([
        "ITEM-COLA",
        "ITEM-BURGER",
      ]);
      expect(menuData.topByUnitsSold.map((i) => i.externalItemId)).toEqual([
        "ITEM-SHAWARMA",
        "ITEM-BURGER",
      ]);
      expect(menuData.bottomByUnitsSold.map((i) => i.externalItemId)).toEqual([
        "ITEM-COLA",
        "ITEM-BURGER",
      ]);

      // 4. Merchant-wide hybrid Loyalty ROI
      // Gross: 22000, Issued: 1550 (yesterday) + 450 (today) = 2000 (20 SAR), Redeemed: 1500 + 500 = 2000 (20 SAR)
      // redemptionRatePct: 100, loyaltyCostPct: 2000/22000 = 9.09%
      const loyaltyRes = await request(app)
        .get(`/api/v1/partner/wiser/loyalty-roi?startDate=${yesterdayUtc}&endDate=${todayUtc}`)
        .set("Authorization", authA);

      expect(loyaltyRes.status).toBe(200);
      expect((loyaltyRes.body as ApiEnvelope).data).toEqual({
        period: { startDate: yesterdayUtc, endDate: todayUtc },
        branchId: null,
        currency: "SAR",
        grossSalesMinor: 22_000,
        grossSales: 220,
        cashbackIssuedMinor: 2_000,
        cashbackIssued: 20,
        cashbackRedeemedMinor: 2_000,
        cashbackRedeemed: 20,
        redemptionRatePct: 100,
        loyaltyCostPct: 9.09,
        dataSources: { historicalDaysCount: 1, includesLiveTodayUtc: true },
      });

      // 5. Branch-filtered hybrid Loyalty ROI (Branch A1)
      // Yesterday A1: gross 8000, issued 750, redeemed 500
      // Today A1: gross 5000, issued 450, redeemed 500
      // Combined: gross 13000, issued 1200, redeemed 1000 -> redemptionRatePct: 83.33, loyaltyCostPct: 9.23
      const branchLoyaltyRes = await request(app)
        .get(
          `/api/v1/partner/wiser/loyalty-roi?startDate=${yesterdayUtc}&endDate=${todayUtc}&branchId=${branchA1Id.toString()}`,
        )
        .set("Authorization", authA);

      expect(branchLoyaltyRes.status).toBe(200);
      expect((branchLoyaltyRes.body as ApiEnvelope).data).toEqual({
        period: { startDate: yesterdayUtc, endDate: todayUtc },
        branchId: branchA1Id.toString(),
        currency: "SAR",
        grossSalesMinor: 13_000,
        grossSales: 130,
        cashbackIssuedMinor: 1_200,
        cashbackIssued: 12,
        cashbackRedeemedMinor: 1_000,
        cashbackRedeemed: 10,
        redemptionRatePct: 83.33,
        loyaltyCostPct: 9.23,
        dataSources: { historicalDaysCount: 1, includesLiveTodayUtc: true },
      });

      // 6. KWD 3-decimal currency verification
      await OrderModel.create({
        merchantId: merchantKwdId,
        branchId: branchKwd1Id,
        externalOrderId: "KWD-T-1",
        customerPhone: "+96550000001",
        items: [
          {
            externalItemId: "KWD-LATTE",
            name: { en: "Arabic Latte", ar: "لاتيه عربي" },
            quantity: 1,
            unitPriceMinor: 1_750, // 1.750 KWD
            lineTotalMinor: 1_750,
          },
        ],
        grossTotalMinor: 1_750,
        discountMinor: 0,
        walletRedeemedMinor: 250, // 0.250 KWD
        netPaidMinor: 1_500, // 1.500 KWD
        cashbackEarnedMinor: 150, // 0.150 KWD
        currency: "KWD",
        status: "closed",
        completedAt: todayStartPlus1h,
      });

      const kwdHealthRes = await request(app)
        .get(`/api/v1/partner/wiser/business-health?startDate=${todayUtc}&endDate=${todayUtc}`)
        .set("Authorization", `Bearer ${PARTNER_KWD_KEY}`);

      expect(kwdHealthRes.status).toBe(200);
      expect((kwdHealthRes.body as ApiEnvelope).data).toMatchObject({
        currency: "KWD",
        grossSalesMinor: 1_750,
        grossSales: 1.75,
        netPaidMinor: 1_500,
        netPaid: 1.5,
        averageOrderValueMinor: 1_750,
        averageOrderValue: 1.75,
      });
    });
  });
});
