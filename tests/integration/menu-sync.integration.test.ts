import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import type { MenuItemPublicDto, MenuSyncSummary } from "../../src/modules/pos-sync/index.js";
import { MenuItemModel } from "../../src/modules/pos-sync/menu-item.model.js";
import { MenuSyncAuditModel } from "../../src/modules/pos-sync/menu-sync-audit.model.js";
import { sha256Hex } from "../../src/platform/auth/token-hash.util.js";
import { connectMongo, disconnectMongo } from "../../src/platform/database/mongo.client.js";
import type { ApiEnvelope } from "../../src/platform/http/envelope.js";
import { createMerchantRateLimiter } from "../../src/platform/http/rate-limit.middleware.js";
import { createLogger } from "../../src/platform/logging/logger.js";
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

interface BranchMenuResponseData {
  branchId: string;
  externalBranchId: string;
  currency: string;
  itemCount: number;
  items: MenuItemPublicDto[];
}

interface RejectedBatchData {
  auditId: string;
  rejectedCount: number;
  rejectedItems: Array<{ index: number; externalItemId?: string; reason: string }>;
}

function planUsesIndexScan(plan: unknown): boolean {
  const serialized = JSON.stringify(plan);
  return serialized.includes('"IXSCAN"') && !serialized.includes('"COLLSCAN"');
}

function buildItem(
  externalItemId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    externalItemId,
    category: {
      externalCategoryId: "CAT-MAIN",
      name: { en: "Main Dishes", ar: "الأطباق الرئيسية" },
    },
    name: { en: `Burger ${externalItemId}`, ar: `برجر ${externalItemId}` },
    price: 35.5,
    isAvailable: true,
    modifierGroups: [
      {
        externalGroupId: "MOD-CHEESE",
        name: { en: "Extra Cheese", ar: "جبنة إضافية" },
        minSelections: 0,
        maxSelections: 1,
        options: [
          {
            externalOptionId: "OPT-CHEDDAR",
            name: { en: "Cheddar", ar: "شيدر" },
            price: 4.0,
            isAvailable: true,
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe("T003 Integration: POS Menu Synchronization (pos-sync)", () => {
  const silentLogger = createLogger({ level: "silent", pretty: false });
  const app = createApp({ logger: silentLogger });

  const merchantAToken = "pos_token_merchant_a_t003_secret";
  const merchantBToken = "pos_token_merchant_b_t003_secret";
  const merchantKwdToken = "pos_token_merchant_kwd_t003_secret";

  let merchantAId: string;
  let merchantABranch1Id: string;
  let merchantKwdId: string;

  beforeAll(async () => {
    await connectMongo(TEST_MONGODB_URI, "test");
    await Promise.all([
      MerchantModel.syncIndexes(),
      BranchModel.syncIndexes(),
      MenuItemModel.syncIndexes(),
      MenuSyncAuditModel.syncIndexes(),
    ]);
  });

  beforeEach(async () => {
    await Promise.all([
      MenuItemModel.deleteMany({}),
      MenuSyncAuditModel.deleteMany({}),
      BranchModel.deleteMany({}),
      MerchantModel.deleteMany({}),
    ]);

    const merchantA = await MerchantModel.create({
      name: { en: "Riyadh Grill", ar: "مشويات الرياض" },
      currency: "SAR",
      cashbackRateBps: 500,
      posTokenHash: sha256Hex(merchantAToken),
      isActive: true,
    });
    merchantAId = merchantA._id.toString();

    const branch1 = await BranchModel.create({
      merchantId: merchantA._id,
      externalBranchId: "BR-RIYADH-01",
      name: { en: "Olaya Branch", ar: "فرع العليا" },
      isActive: true,
    });
    merchantABranch1Id = branch1._id.toString();

    await BranchModel.create({
      merchantId: merchantA._id,
      externalBranchId: "BR-RIYADH-02",
      name: { en: "Tahlia Branch", ar: "فرع التحلية" },
      isActive: true,
    });

    await BranchModel.create({
      merchantId: merchantA._id,
      externalBranchId: "BR-INACTIVE",
      name: { en: "Closed Branch", ar: "فرع مغلق" },
      isActive: false,
    });

    const merchantB = await MerchantModel.create({
      name: { en: "Jeddah Cafe", ar: "مقهى جدة" },
      currency: "SAR",
      cashbackRateBps: 500,
      posTokenHash: sha256Hex(merchantBToken),
      isActive: true,
    });

    await BranchModel.create({
      merchantId: merchantB._id,
      externalBranchId: "BR-JEDDAH-01",
      name: { en: "Corniche Branch", ar: "فرع الكورنيش" },
      isActive: true,
    });

    const merchantKwd = await MerchantModel.create({
      name: { en: "Kuwait Roastery", ar: "محمصة الكويت" },
      currency: "KWD",
      cashbackRateBps: 300,
      posTokenHash: sha256Hex(merchantKwdToken),
      isActive: true,
    });
    merchantKwdId = merchantKwd._id.toString();

    await BranchModel.create({
      merchantId: merchantKwd._id,
      externalBranchId: "BR-KUWAIT-01",
      name: { en: "Salmiya Branch", ar: "فرع السالمية" },
      isActive: true,
    });
  });

  afterAll(async () => {
    await Promise.all([
      MenuItemModel.deleteMany({}),
      MenuSyncAuditModel.deleteMany({}),
      BranchModel.deleteMany({}),
      MerchantModel.deleteMany({}),
    ]);
    await disconnectMongo();
  });

  it("AC1: creates and updates items in exact minor units and formats decimals on GET branch menu", async () => {
    const createRes = await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [buildItem("ITEM-01", { price: 35.5 }), buildItem("ITEM-02", { price: 12.25 })],
      });

    expect(createRes.status).toBe(200);
    const createBody = createRes.body as ApiEnvelope<MenuSyncSummary>;
    expect(createBody.statusCode).toBe(200);
    expect(createBody.message.en).toBeTruthy();
    expect(createBody.message.ar).toBeTruthy();
    expect(createBody.data).toMatchObject({
      branchId: merchantABranch1Id,
      externalBranchId: "BR-RIYADH-01",
      currency: "SAR",
      createdCount: 2,
      updatedCount: 0,
      softDeletedCount: 0,
      rejectedCount: 0,
    });

    const storedItem = await MenuItemModel.findOne({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
      externalItemId: "ITEM-01",
    }).exec();
    expect(storedItem?.priceMinor).toBe(3550);
    expect(storedItem?.modifierGroups[0]?.options[0]?.priceMinor).toBe(400);

    const updateRes = await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [
          buildItem("ITEM-01", {
            name: { en: "Double Burger", ar: "دبل برجر" },
            price: 42.75,
            isAvailable: false,
          }),
        ],
      });

    expect(updateRes.status).toBe(200);
    const updateBody = updateRes.body as ApiEnvelope<MenuSyncSummary>;
    expect(updateBody.data).toMatchObject({
      createdCount: 0,
      updatedCount: 1,
      softDeletedCount: 0,
    });

    const getRes = await request(app)
      .get("/api/v1/pos/branches/BR-RIYADH-01/menu")
      .set("x-pos-token", merchantAToken);

    expect(getRes.status).toBe(200);
    const getBody = getRes.body as ApiEnvelope<BranchMenuResponseData>;
    expect(getBody.data.itemCount).toBe(2);
    const item1 = getBody.data.items.find((i) => i.externalItemId === "ITEM-01");
    expect(item1?.name.en).toBe("Double Burger");
    expect(item1?.price).toBe(42.75);
    expect(item1?.isAvailable).toBe(false);
    expect(item1?.modifierGroups[0]?.options[0]?.price).toBe(4);
  });

  it("AC2: leaves previously synced active items untouched when omitted from subsequent menu-push", async () => {
    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [buildItem("ITEM-A", { price: 20 }), buildItem("ITEM-B", { price: 30 })],
      })
      .expect(200);

    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [buildItem("ITEM-B", { price: 32 })],
      })
      .expect(200);

    const itemA = await MenuItemModel.findOne({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
      externalItemId: "ITEM-A",
    }).exec();

    expect(itemA).not.toBeNull();
    expect(itemA?.isDeleted).toBe(false);
    expect(itemA?.isAvailable).toBe(true);
    expect(itemA?.priceMinor).toBe(2000);
  });

  it("AC3: supports explicit soft-delete (preserving DB doc) and reactivation when re-pushed", async () => {
    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [buildItem("ITEM-A"), buildItem("ITEM-B")],
      })
      .expect(200);

    const delRes = await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [buildItem("ITEM-A", { isDeleted: true })],
      })
      .expect(200);

    const delBody = delRes.body as ApiEnvelope<MenuSyncSummary>;
    expect(delBody.data).toMatchObject({
      createdCount: 0,
      updatedCount: 0,
      softDeletedCount: 1,
    });

    const softDeletedDoc = await MenuItemModel.findOne({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
      externalItemId: "ITEM-A",
    }).exec();
    expect(softDeletedDoc?.isDeleted).toBe(true);
    expect(softDeletedDoc?.deletedAt).toBeInstanceOf(Date);

    const activeRes = await request(app)
      .get("/api/v1/pos/branches/BR-RIYADH-01/menu")
      .set("x-pos-token", merchantAToken)
      .expect(200);
    const activeBody = activeRes.body as ApiEnvelope<BranchMenuResponseData>;
    expect(activeBody.data.itemCount).toBe(1);
    expect(activeBody.data.items[0]?.externalItemId).toBe("ITEM-B");

    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [buildItem("ITEM-A", { price: 39 })],
      })
      .expect(200);

    const reactivatedDoc = await MenuItemModel.findOne({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
      externalItemId: "ITEM-A",
    }).exec();
    expect(reactivatedDoc?.isDeleted).toBe(false);
    expect(reactivatedDoc?.deletedAt).toBeNull();
    expect(reactivatedDoc?.priceMinor).toBe(3900);
  });

  it("AC4: is idempotent on repeated pushes with zero duplicate menu_items documents", async () => {
    const payload = {
      externalBranchId: "BR-RIYADH-01",
      items: [buildItem("ITEM-1"), buildItem("ITEM-2")],
    };

    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send(payload)
      .expect(200);

    const secondRes = await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send(payload)
      .expect(200);

    const secondBody = secondRes.body as ApiEnvelope<MenuSyncSummary>;
    expect(secondBody.data).toMatchObject({
      createdCount: 0,
      updatedCount: 2,
      softDeletedCount: 0,
    });

    const count = await MenuItemModel.countDocuments({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
    }).exec();
    expect(count).toBe(2);

    // Concurrent identical pushes of brand-new items are also idempotent with zero duplicates
    const concurrentPayload = {
      externalBranchId: "BR-RIYADH-01",
      items: [buildItem("ITEM-CONC-1"), buildItem("ITEM-CONC-2"), buildItem("ITEM-CONC-3")],
    };
    const [concRes1, concRes2, concRes3] = await Promise.all([
      request(app)
        .post("/api/v1/pos/menu-push")
        .set("x-pos-token", merchantAToken)
        .send(concurrentPayload),
      request(app)
        .post("/api/v1/pos/menu-push")
        .set("x-pos-token", merchantAToken)
        .send(concurrentPayload),
      request(app)
        .post("/api/v1/pos/menu-push")
        .set("x-pos-token", merchantAToken)
        .send(concurrentPayload),
    ]);

    expect(concRes1.status).toBe(200);
    expect(concRes2.status).toBe(200);
    expect(concRes3.status).toBe(200);

    const totalAfterConcurrent = await MenuItemModel.countDocuments({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
    }).exec();
    expect(totalAfterConcurrent).toBe(5);
  });

  it("AC5: isolates branches within the same merchant and isolates Merchant A from Merchant B", async () => {
    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [buildItem("ITEM-SHARED", { price: 25 })],
      })
      .expect(200);

    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-02",
        items: [buildItem("ITEM-SHARED", { price: 30 })],
      })
      .expect(200);

    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [buildItem("ITEM-SHARED", { price: 28 })],
      })
      .expect(200);

    const br2MenuRes = await request(app)
      .get("/api/v1/pos/branches/BR-RIYADH-02/menu")
      .set("x-pos-token", merchantAToken)
      .expect(200);
    const br2MenuBody = br2MenuRes.body as ApiEnvelope<BranchMenuResponseData>;
    expect(br2MenuBody.data.items[0]?.price).toBe(30);

    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-JEDDAH-01",
        items: [buildItem("ITEM-X")],
      })
      .expect(404);

    await request(app)
      .get("/api/v1/pos/branches/BR-JEDDAH-01/menu")
      .set("x-pos-token", merchantAToken)
      .expect(404);
  });

  it("AC6: rejects invalid batch all-or-nothing with audit record and enforces SAR (2) vs KWD (3) precision", async () => {
    const badRes = await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [
          buildItem("ITEM-GOOD", { price: 15.5 }),
          buildItem("ITEM-BAD-PREC", { price: 10.123 }),
        ],
      })
      .expect(400);

    const badBody = badRes.body as ApiEnvelope<RejectedBatchData>;
    expect(badBody.statusCode).toBe(400);
    expect(badBody.message.en).toBeTruthy();
    expect(badBody.message.ar).toBeTruthy();
    expect(badBody.data.rejectedCount).toBe(1);
    expect(badBody.data.rejectedItems[0]).toMatchObject({
      index: 1,
      externalItemId: "ITEM-BAD-PREC",
    });

    const itemCount = await MenuItemModel.countDocuments({ merchantId: merchantAId }).exec();
    expect(itemCount).toBe(0);

    const audit = await MenuSyncAuditModel.findById(badBody.data.auditId).exec();
    expect(audit).not.toBeNull();
    expect(audit?.rejectedCount).toBe(1);
    expect(audit?.createdCount).toBe(0);

    const kwdRes = await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantKwdToken)
      .send({
        externalBranchId: "BR-KUWAIT-01",
        items: [buildItem("ITEM-KWD-1", { price: 10.123, modifierGroups: [] })],
      })
      .expect(200);

    const kwdBody = kwdRes.body as ApiEnvelope<MenuSyncSummary>;
    expect(kwdBody.data.currency).toBe("KWD");
    expect(kwdBody.data.createdCount).toBe(1);

    const kwdStored = await MenuItemModel.findOne({
      merchantId: merchantKwdId,
      externalItemId: "ITEM-KWD-1",
    }).exec();
    expect(kwdStored?.priceMinor).toBe(10123);

    const kwdGetRes = await request(app)
      .get("/api/v1/pos/branches/BR-KUWAIT-01/menu")
      .set("x-pos-token", merchantKwdToken)
      .expect(200);
    const kwdGetBody = kwdGetRes.body as ApiEnvelope<BranchMenuResponseData>;
    expect(kwdGetBody.data.items[0]?.price).toBe(10.123);
  });

  it("AC7: handles 1,000-item menu push reliably via chunked bulkWrite and records accurate audit", async () => {
    const items = Array.from({ length: 1000 }, (_, i) =>
      buildItem(`BULK-ITEM-${String(i).padStart(4, "0")}`, {
        price: 10 + (i % 50) * 0.5,
        modifierGroups: [],
      }),
    );

    const res = await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items,
      })
      .expect(200);

    const body = res.body as ApiEnvelope<MenuSyncSummary>;
    expect(body.data).toMatchObject({
      createdCount: 1000,
      updatedCount: 0,
      softDeletedCount: 0,
      rejectedCount: 0,
    });

    const persistedCount = await MenuItemModel.countDocuments({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
      isDeleted: false,
    }).exec();
    expect(persistedCount).toBe(1000);

    const audit = await MenuSyncAuditModel.findById(body.data.auditId).exec();
    expect(audit?.createdCount).toBe(1000);
  });

  it("enforces POS auth (401), inactive branch (404), and merchant rate limit (429 + Retry-After)", async () => {
    await request(app)
      .post("/api/v1/pos/menu-push")
      .send({ externalBranchId: "BR-RIYADH-01", items: [buildItem("I-1")] })
      .expect(401);

    await request(app)
      .get("/api/v1/pos/branches/BR-RIYADH-01/menu")
      .set("x-pos-token", "invalid_token")
      .expect(401);

    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({ externalBranchId: "BR-INACTIVE", items: [buildItem("I-1")] })
      .expect(404);

    const strictLimiter = createMerchantRateLimiter(2, 60_000);
    const limitedApp = createApp({
      logger: silentLogger,
      posSyncRouterOptions: { rateLimiter: strictLimiter },
    });

    try {
      await request(limitedApp)
        .get("/api/v1/pos/branches/BR-RIYADH-01/menu")
        .set("x-pos-token", merchantAToken)
        .expect(200);
      await request(limitedApp)
        .get("/api/v1/pos/branches/BR-RIYADH-01/menu")
        .set("x-pos-token", merchantAToken)
        .expect(200);

      const throttledRes = await request(limitedApp)
        .get("/api/v1/pos/branches/BR-RIYADH-01/menu")
        .set("x-pos-token", merchantAToken)
        .expect(429);

      const throttledBody = throttledRes.body as ApiEnvelope<null>;
      expect(throttledRes.headers["retry-after"]).toBeTruthy();
      expect(throttledBody.statusCode).toBe(429);
      expect(throttledBody.message.en).toBeTruthy();
      expect(throttledBody.message.ar).toBeTruthy();
    } finally {
      strictLimiter.dispose();
    }
  });

  it("AC8: uses IXSCAN (zero COLLSCAN) for menu_items and menu_sync_audits queries", async () => {
    await request(app)
      .post("/api/v1/pos/menu-push")
      .set("x-pos-token", merchantAToken)
      .send({
        externalBranchId: "BR-RIYADH-01",
        items: [buildItem("ITEM-PLAN-1"), buildItem("ITEM-PLAN-2")],
      })
      .expect(200);

    const upsertKeyExplain = (await MenuItemModel.findOne({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
      externalItemId: "ITEM-PLAN-1",
    }).explain("executionStats")) as unknown as ExplainPlan;
    expect(planUsesIndexScan(upsertKeyExplain.queryPlanner?.winningPlan)).toBe(true);
    expect(upsertKeyExplain.executionStats?.totalDocsExamined).toBe(1);

    const activeCatalogExplain = (await MenuItemModel.find({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
      isDeleted: false,
    })
      .sort({ externalItemId: 1 })
      .explain("executionStats")) as unknown as ExplainPlan;
    expect(planUsesIndexScan(activeCatalogExplain.queryPlanner?.winningPlan)).toBe(true);
    expect(activeCatalogExplain.executionStats?.totalDocsExamined).toBe(2);

    const auditHistoryExplain = (await MenuSyncAuditModel.find({
      merchantId: merchantAId,
      branchId: merchantABranch1Id,
    })
      .sort({ completedAt: -1 })
      .explain("executionStats")) as unknown as ExplainPlan;
    expect(planUsesIndexScan(auditHistoryExplain.queryPlanner?.winningPlan)).toBe(true);
    expect(auditHistoryExplain.executionStats?.totalDocsExamined).toBe(1);
  });
});
