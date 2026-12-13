import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createErrorHandler } from "../../../src/platform/errors/error-handler.middleware.js";
import { sendEnvelope, type ApiEnvelope } from "../../../src/platform/http/envelope.js";
import { createLogger } from "../../../src/platform/logging/logger.js";
import {
  createMerchantRateLimiter,
  createRewardCheckRateLimiter,
  createRewardRedeemRateLimiter,
  type RateLimiterMiddleware,
} from "../../../src/platform/http/rate-limit.middleware.js";

const silentLogger = createLogger({ level: "silent", pretty: false });

describe("rate-limit.middleware (in-memory sliding window)", () => {
  const activeLimiters: RateLimiterMiddleware[] = [];

  afterEach(() => {
    while (activeLimiters.length > 0) {
      activeLimiters.pop()?.dispose();
    }
  });

  it("enforces reward-check 5 requests / 5 seconds per voucher and recovers after window slides", async () => {
    let nowMs = 1_700_000_000_000;
    const limiter = createRewardCheckRateLimiter(() => nowMs);
    activeLimiters.push(limiter);

    const app = express();
    app.use(express.json());
    app.post(
      "/reward-check",
      (req, _res, next) => {
        req.merchant = {
          merchantId: (req.headers["x-test-merchant"] as string | undefined) ?? "m1",
          name: { en: "M1", ar: "تاجر ١" },
          currency: "SAR",
          cashbackRateBps: 500,
        };
        next();
      },
      limiter,
      (_req, res) => {
        sendEnvelope(res, 200, { en: "OK", ar: "تم" }, { ok: true });
      },
    );
    app.use(createErrorHandler(silentLogger));

    for (let i = 0; i < 5; i += 1) {
      const res = await request(app).post("/reward-check").send({ code: "VOUCH-1" });
      expect(res.status).toBe(200);
    }

    // 6th request within 5s for the same merchant+voucher -> 429
    const blocked = await request(app).post("/reward-check").send({ code: "VOUCH-1" });
    expect(blocked.status).toBe(429);
    expect(blocked.headers["retry-after"]).toBeTruthy();
    const blockedBody = blocked.body as ApiEnvelope<null>;
    expect(blockedBody.statusCode).toBe(429);
    expect(typeof blockedBody.message.en).toBe("string");
    expect(typeof blockedBody.message.ar).toBe("string");
    expect(blockedBody.data).toBeNull();

    // Different voucher or different merchant is NOT blocked
    const otherVoucher = await request(app).post("/reward-check").send({ code: "VOUCH-2" });
    expect(otherVoucher.status).toBe(200);

    const otherMerchant = await request(app)
      .post("/reward-check")
      .set("x-test-merchant", "m2")
      .send({ code: "VOUCH-1" });
    expect(otherMerchant.status).toBe(200);

    // Advance clock past 5s window -> allowed again
    nowMs += 5001;
    const recovered = await request(app).post("/reward-check").send({ code: "VOUCH-1" });
    expect(recovered.status).toBe(200);
  });

  it("enforces reward-redeem 1 request / 5 seconds per voucher", async () => {
    let nowMs = 1_700_000_000_000;
    const limiter = createRewardRedeemRateLimiter(() => nowMs);
    activeLimiters.push(limiter);

    const app = express();
    app.use(express.json());
    app.post(
      "/reward-redeem",
      (req, _res, next) => {
        req.merchant = {
          merchantId: "m1",
          name: { en: "M1", ar: "تاجر ١" },
          currency: "SAR",
          cashbackRateBps: 500,
        };
        next();
      },
      limiter,
      (_req, res) => {
        sendEnvelope(res, 200, { en: "Redeemed", ar: "تم الاسترداد" }, { ok: true });
      },
    );
    app.use(createErrorHandler(silentLogger));

    const first = await request(app).post("/reward-redeem").send({ code: "VOUCH-99" });
    expect(first.status).toBe(200);

    const second = await request(app).post("/reward-redeem").send({ code: "VOUCH-99" });
    expect(second.status).toBe(429);

    nowMs += 5001;
    const third = await request(app).post("/reward-redeem").send({ code: "VOUCH-99" });
    expect(third.status).toBe(200);
  });

  it("enforces merchant-level rate limiting per merchantId and supports reset()", async () => {
    const nowMs = 1_700_000_000_000;
    const limiter = createMerchantRateLimiter(2, 60_000, () => nowMs);
    activeLimiters.push(limiter);

    const app = express();
    app.get(
      "/merchant-ping",
      (req, _res, next) => {
        req.merchant = {
          merchantId: (req.headers["x-test-merchant"] as string | undefined) ?? "m1",
          name: { en: "M1", ar: "تاجر ١" },
          currency: "SAR",
          cashbackRateBps: 500,
        };
        next();
      },
      limiter,
      (_req, res) => {
        sendEnvelope(res, 200, { en: "OK", ar: "تم" }, { ok: true });
      },
    );
    app.use(createErrorHandler(silentLogger));

    expect((await request(app).get("/merchant-ping")).status).toBe(200);
    expect((await request(app).get("/merchant-ping")).status).toBe(200);
    expect((await request(app).get("/merchant-ping")).status).toBe(429);

    // Different merchant is isolated
    expect((await request(app).get("/merchant-ping").set("x-test-merchant", "m2")).status).toBe(
      200,
    );

    // reset() clears buckets deterministically
    limiter.reset();
    expect((await request(app).get("/merchant-ping")).status).toBe(200);
  });
});
