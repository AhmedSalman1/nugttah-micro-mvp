import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "../../../src/app.js";
import { AppError } from "../../../src/platform/errors/app-error.js";
import { createErrorHandler } from "../../../src/platform/errors/error-handler.middleware.js";
import { buildEnvelope } from "../../../src/platform/http/envelope.js";
import { createLogger } from "../../../src/platform/logging/logger.js";

const silentLogger = createLogger({ level: "silent", pretty: false });

describe("buildEnvelope & errorHandler", () => {
  it("builds the unified Nugttah bilingual envelope", () => {
    const envelope = buildEnvelope(200, { en: "Success", ar: "نجاح" }, { id: "123" });
    expect(envelope).toEqual({
      statusCode: 200,
      message: { en: "Success", ar: "نجاح" },
      data: { id: "123" },
    });
  });

  it("maps AppError, ZodError, E11000, malformed JSON, and unknown errors into bilingual envelopes", async () => {
    const app = express();
    app.use(express.json());

    app.get("/app-error", () => {
      throw AppError.conflict({ en: "Order already exists", ar: "الطلب مسجل مسبقاً" });
    });

    app.get("/zod-error", () => {
      z.object({ count: z.number().int().positive() }).parse({ count: -1 });
    });

    app.get("/duplicate-key", () => {
      const err = Object.assign(new Error("E11000 duplicate key error"), { code: 11000 });
      throw err;
    });

    app.get("/unknown-error", () => {
      throw new Error("Sensitive internal stack detail");
    });

    app.post("/json", (req, res) => {
      res.json(req.body);
    });

    app.use(createErrorHandler(silentLogger));

    const conflictRes = await request(app).get("/app-error");
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body).toEqual({
      statusCode: 409,
      message: { en: "Order already exists", ar: "الطلب مسجل مسبقاً" },
      data: null,
    });

    const zodRes = await request(app).get("/zod-error");
    expect(zodRes.status).toBe(400);
    const zodBody = zodRes.body as {
      statusCode: number;
      message: { en: string; ar: string };
      data: { issues: Array<{ path: string; code: string; message: string }> };
    };
    expect(zodBody).toMatchObject({
      statusCode: 400,
      message: { en: "Validation failed", ar: "فشل التحقق من صحة البيانات" },
    });
    expect(zodBody.data.issues).toHaveLength(1);
    expect(zodBody.data.issues[0]?.path).toBe("count");

    const dupRes = await request(app).get("/duplicate-key");
    expect(dupRes.status).toBe(409);
    expect(dupRes.body).toEqual({
      statusCode: 409,
      message: { en: "Duplicate resource conflict", ar: "تعارض بسبب تكرار البيانات" },
      data: null,
    });

    const jsonRes = await request(app)
      .post("/json")
      .set("Content-Type", "application/json")
      .send("{invalid-json");
    expect(jsonRes.status).toBe(400);
    expect(jsonRes.body).toEqual({
      statusCode: 400,
      message: { en: "Malformed JSON payload", ar: "صيغة JSON غير صالحة" },
      data: null,
    });

    const unknownRes = await request(app).get("/unknown-error");
    expect(unknownRes.status).toBe(500);
    expect(unknownRes.body).toEqual({
      statusCode: 500,
      message: { en: "Internal server error", ar: "حدث خطأ داخلي في الخادم" },
      data: null,
    });
    expect(JSON.stringify(unknownRes.body)).not.toContain("Sensitive internal stack detail");
  });

  it("returns 413 bilingual envelope when payload exceeds JSON body limit", async () => {
    const app = express();
    app.use(express.json({ limit: "32b" }));
    app.post("/small", (req, res) => {
      res.json(req.body);
    });
    app.use(createErrorHandler(silentLogger));

    const res = await request(app)
      .post("/small")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ payload: "x".repeat(200) }));

    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      statusCode: 413,
      message: {
        en: "Request payload is too large",
        ar: "حجم الطلب يتجاوز الحد المسموح",
      },
      data: null,
    });
  });

  it("includes x-request-id header on malformed JSON 400 responses from createApp", async () => {
    const app = createApp({ logger: silentLogger });
    const res = await request(app)
      .post("/health")
      .set("Content-Type", "application/json")
      .set("x-request-id", "malformed-trace-1")
      .send("{invalid-json");

    expect(res.status).toBe(400);
    expect(res.headers["x-request-id"]).toBe("malformed-trace-1");
    expect(res.body).toEqual({
      statusCode: 400,
      message: { en: "Malformed JSON payload", ar: "صيغة JSON غير صالحة" },
      data: null,
    });
  });

  it("returns 404 bilingual envelope for unmatched routes on createApp", async () => {
    const app = createApp({ logger: silentLogger });
    const res = await request(app).get("/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      statusCode: 404,
      message: { en: "Route not found", ar: "المسار غير موجود" },
      data: null,
    });
  });
});
