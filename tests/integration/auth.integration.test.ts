import { Writable } from "node:stream";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  partnerAuthMiddleware,
  requirePartnerRole,
} from "../../src/platform/auth/partner-auth.middleware.js";
import { posAuthMiddleware } from "../../src/platform/auth/pos-auth.middleware.js";
import { sha256Hex } from "../../src/platform/auth/token-hash.util.js";
import { resetEnvCache } from "../../src/platform/config/env.js";
import { connectMongo, disconnectMongo } from "../../src/platform/database/mongo.client.js";
import { createErrorHandler } from "../../src/platform/errors/error-handler.middleware.js";
import { sendEnvelope, type ApiEnvelope } from "../../src/platform/http/envelope.js";
import type {
  AuthenticatedMerchant,
  AuthenticatedPartner,
} from "../../src/platform/auth/auth.types.js";
import { createLogger } from "../../src/platform/logging/logger.js";
import { createRequestContextMiddleware } from "../../src/platform/logging/request-context.middleware.js";
import { BranchModel } from "../../src/platform/tenant/branch.model.js";
import { MerchantModel } from "../../src/platform/tenant/merchant.model.js";
import { tenantRepository } from "../../src/platform/tenant/tenant.repository.js";

const TEST_MONGODB_URI =
  process.env["MONGODB_TEST_URI"] ??
  "mongodb://localhost:27017/nugttah_test?replicaSet=rs0&directConnection=true";

interface ExplainPlan {
  queryPlanner?: {
    winningPlan?: unknown;
  };
}

function planUsesIndexScan(plan: unknown): boolean {
  const serialized = JSON.stringify(plan);
  return serialized.includes('"IXSCAN"') && !serialized.includes('"COLLSCAN"');
}

describe("T002 Integration: POS & Partner Auth Middlewares + Tenant Indexes", () => {
  const originalOpsKey = process.env["OPS_OPERATOR_API_KEY"];

  beforeAll(async () => {
    await connectMongo(TEST_MONGODB_URI, "test");
    await MerchantModel.syncIndexes();
    await BranchModel.syncIndexes();
  });

  beforeEach(async () => {
    await MerchantModel.deleteMany({});
    await BranchModel.deleteMany({});
    process.env["OPS_OPERATOR_API_KEY"] = "ops_test_operator_key_1234567890";
    resetEnvCache();
  });

  afterEach(() => {
    if (originalOpsKey === undefined) {
      delete process.env["OPS_OPERATOR_API_KEY"];
    } else {
      process.env["OPS_OPERATOR_API_KEY"] = originalOpsKey;
    }
    resetEnvCache();
  });

  afterAll(async () => {
    await MerchantModel.deleteMany({});
    await BranchModel.deleteMany({});
    await disconnectMongo();
  });

  function buildAuthTestApp(logLines: string[]): express.Express {
    const stream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(String(chunk));
        cb();
      },
    });
    const testLogger = createLogger({ level: "info", pretty: false, destination: stream });

    const app = express();
    app.use(express.json());
    app.use(createRequestContextMiddleware(testLogger));

    app.get("/pos/ping", posAuthMiddleware, (req, res) => {
      testLogger.info("pos ping handled");
      sendEnvelope(res, 200, { en: "POS OK", ar: "تم" }, { merchant: req.merchant });
    });

    app.get(
      "/partner/analytics",
      partnerAuthMiddleware,
      requirePartnerRole("merchant_partner", "ops_operator"),
      (req, res) => {
        testLogger.info("partner analytics handled");
        sendEnvelope(res, 200, { en: "Partner OK", ar: "تم" }, { partner: req.partner });
      },
    );

    app.post(
      "/partner/reconciliation/approve",
      partnerAuthMiddleware,
      requirePartnerRole("ops_operator"),
      (req, res) => {
        sendEnvelope(res, 200, { en: "Approved", ar: "تمت الموافقة" }, { partner: req.partner });
      },
    );

    app.use(createErrorHandler(testLogger));
    return app;
  }

  it("authenticates active and grace-window rotated POS tokens, injects merchant context, redacts token, and uses IXSCAN", async () => {
    const activeToken = "pos_active_secret_token_alpha";
    const previousToken = "pos_previous_grace_token_beta";
    const expiredGraceToken = "pos_expired_grace_token_gamma";

    const merchant = await MerchantModel.create({
      name: { en: "Al Baik Test", ar: "البيك التجريبي" },
      currency: "SAR",
      cashbackRateBps: 500,
      posTokenHash: sha256Hex(activeToken),
      previousPosTokenHash: sha256Hex(previousToken),
      previousPosTokenExpiresAt: new Date(Date.now() + 60_000),
      isActive: true,
    });

    const inactiveMerchant = await MerchantModel.create({
      name: { en: "Inactive Cafe", ar: "مقهى غير نشط" },
      currency: "KWD",
      cashbackRateBps: 300,
      posTokenHash: sha256Hex("pos_inactive_merchant_token"),
      previousPosTokenHash: sha256Hex(expiredGraceToken),
      previousPosTokenExpiresAt: new Date(Date.now() - 60_000),
      isActive: false,
    });
    expect(inactiveMerchant._id).toBeTruthy();

    const logLines: string[] = [];
    const app = buildAuthTestApp(logLines);

    // 1. Active token succeeds
    const activeRes = await request(app).get("/pos/ping").set("x-pos-token", activeToken);
    expect(activeRes.status).toBe(200);
    const activeBody = activeRes.body as ApiEnvelope<{ merchant: AuthenticatedMerchant }>;
    expect(activeBody.data.merchant).toMatchObject({
      merchantId: merchant._id.toString(),
      currency: "SAR",
      cashbackRateBps: 500,
    });

    // 2. Grace-window rotated token succeeds
    const graceRes = await request(app).get("/pos/ping").set("x-pos-token", previousToken);
    expect(graceRes.status).toBe(200);
    const graceBody = graceRes.body as ApiEnvelope<{ merchant: AuthenticatedMerchant }>;
    expect(graceBody.data.merchant.merchantId).toBe(merchant._id.toString());

    // 3. Expired grace token -> 401
    await MerchantModel.updateOne(
      { _id: merchant._id },
      { $set: { previousPosTokenExpiresAt: new Date(Date.now() - 1000) } },
    );
    const expiredRes = await request(app).get("/pos/ping").set("x-pos-token", previousToken);
    expect(expiredRes.status).toBe(401);
    const expiredBody = expiredRes.body as ApiEnvelope<null>;
    expect(expiredBody.statusCode).toBe(401);
    expect(typeof expiredBody.message.en).toBe("string");
    expect(typeof expiredBody.message.ar).toBe("string");
    expect(expiredBody.data).toBeNull();

    // 4. Inactive merchant & missing/invalid token -> 401
    const inactiveRes = await request(app)
      .get("/pos/ping")
      .set("x-pos-token", "pos_inactive_merchant_token");
    expect(inactiveRes.status).toBe(401);

    const missingRes = await request(app).get("/pos/ping");
    expect(missingRes.status).toBe(401);

    // 5. Structured logs contain merchantId and never leak plaintext x-pos-token
    const combinedLogs = logLines.join("\n");
    expect(combinedLogs).toContain(merchant._id.toString());
    expect(combinedLogs).not.toContain(activeToken);
    expect(combinedLogs).not.toContain(previousToken);

    // 6. Query plan verification (IXSCAN on posTokenHash)
    const explain = (await MerchantModel.findOne({
      posTokenHash: sha256Hex(activeToken),
      isActive: true,
    }).explain("executionStats")) as unknown as ExplainPlan;
    expect(planUsesIndexScan(explain.queryPlanner?.winningPlan)).toBe(true);
  });

  it("enforces strict separation between x-pos-token, merchant_partner, and ops_operator", async () => {
    const posToken = "pos_only_token_123456";
    const partnerApiKey = "prt_merchant_partner_key_123456";

    const merchant = await MerchantModel.create({
      name: { en: "KWD Bistro", ar: "بيسترو الكويت" },
      currency: "KWD",
      cashbackRateBps: 750,
      posTokenHash: sha256Hex(posToken),
      partnerApiKeyHash: sha256Hex(partnerApiKey),
      isActive: true,
    });

    const logLines: string[] = [];
    const app = buildAuthTestApp(logLines);

    // POS token rejected on Partner endpoint (401)
    const posOnPartner = await request(app)
      .get("/partner/analytics")
      .set("x-pos-token", posToken)
      .set("authorization", `Bearer ${posToken}`);
    expect(posOnPartner.status).toBe(401);

    // merchant_partner succeeds on analytics (200)
    const partnerAnalytics = await request(app)
      .get("/partner/analytics")
      .set("authorization", `Bearer ${partnerApiKey}`);
    expect(partnerAnalytics.status).toBe(200);
    const analyticsBody = partnerAnalytics.body as ApiEnvelope<{ partner: AuthenticatedPartner }>;
    expect(analyticsBody.data.partner).toEqual({
      role: "merchant_partner",
      merchantId: merchant._id.toString(),
      currency: "KWD",
    });

    // merchant_partner forbidden on ops_operator approval route (403)
    const partnerApprove = await request(app)
      .post("/partner/reconciliation/approve")
      .set("authorization", `Bearer ${partnerApiKey}`);
    expect(partnerApprove.status).toBe(403);
    const forbiddenBody = partnerApprove.body as ApiEnvelope<null>;
    expect(forbiddenBody.statusCode).toBe(403);
    expect(typeof forbiddenBody.message.en).toBe("string");
    expect(typeof forbiddenBody.message.ar).toBe("string");
    expect(forbiddenBody.data).toBeNull();

    // ops_operator succeeds on approval route (200)
    const opsApprove = await request(app)
      .post("/partner/reconciliation/approve")
      .set("authorization", "Bearer ops_test_operator_key_1234567890");
    expect(opsApprove.status).toBe(200);
    const opsBody = opsApprove.body as ApiEnvelope<{ partner: AuthenticatedPartner }>;
    expect(opsBody.data.partner).toEqual({ role: "ops_operator" });

    // Logs never leak partner bearer keys
    const combinedLogs = logLines.join("\n");
    expect(combinedLogs).not.toContain(partnerApiKey);
    expect(combinedLogs).not.toContain("ops_test_operator_key_1234567890");
  });

  it("enforces merchantId isolation on branch lookups and uses IXSCAN on branches", async () => {
    const merchantA = await MerchantModel.create({
      name: { en: "Merchant A", ar: "تاجر أ" },
      currency: "SAR",
      cashbackRateBps: 500,
      posTokenHash: sha256Hex("pos_branch_test_a"),
      isActive: true,
    });
    const merchantB = await MerchantModel.create({
      name: { en: "Merchant B", ar: "تاجر ب" },
      currency: "KWD",
      cashbackRateBps: 500,
      posTokenHash: sha256Hex("pos_branch_test_b"),
      isActive: true,
    });

    await BranchModel.create({
      merchantId: merchantA._id,
      externalBranchId: "BR-01",
      name: { en: "A Main", ar: "الفرع الرئيسي أ" },
      isActive: true,
    });
    await BranchModel.create({
      merchantId: merchantA._id,
      externalBranchId: "BR-INACTIVE",
      name: { en: "A Closed", ar: "فرع مغلق أ" },
      isActive: false,
    });

    const foundOwn = await tenantRepository.findActiveBranchByExternalId(merchantA._id, "BR-01");
    expect(foundOwn).not.toBeNull();
    expect(foundOwn?.merchantId.toString()).toBe(merchantA._id.toString());

    const crossTenant = await tenantRepository.findActiveBranchByExternalId(merchantB._id, "BR-01");
    expect(crossTenant).toBeNull();

    const inactive = await tenantRepository.findActiveBranchByExternalId(
      merchantA._id,
      "BR-INACTIVE",
    );
    expect(inactive).toBeNull();

    const branchExplain = (await BranchModel.findOne({
      merchantId: merchantA._id,
      externalBranchId: "BR-01",
      isActive: true,
    }).explain("executionStats")) as unknown as ExplainPlan;
    expect(planUsesIndexScan(branchExplain.queryPlanner?.winningPlan)).toBe(true);
  });
});
