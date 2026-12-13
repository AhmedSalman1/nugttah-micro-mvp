import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createErrorHandler } from "../../../src/platform/errors/error-handler.middleware.js";
import { sendEnvelope } from "../../../src/platform/http/envelope.js";
import { validate } from "../../../src/platform/http/validate.middleware.js";
import { createLogger } from "../../../src/platform/logging/logger.js";

const silentLogger = createLogger({ level: "silent", pretty: false });

describe("validate middleware", () => {
  const buildTestApp = () => {
    const app = express();
    app.use(express.json());

    app.post(
      "/items/:itemId",
      validate({
        params: z.object({ itemId: z.string().min(3) }),
        query: z.object({ dryRun: z.enum(["true", "false"]).default("false") }),
        headers: z.object({ "x-client-id": z.string().min(1) }),
        body: z.object({ name: z.string().min(1), quantity: z.number().int().positive() }),
      }),
      (req, res) => {
        const body = req.body as unknown;
        const validated = res.locals["validated"] as unknown;
        sendEnvelope(res, 200, { en: "Valid", ar: "صالح" }, { body, validated });
      },
    );

    app.use(createErrorHandler(silentLogger));
    return app;
  };

  it("passes valid params, query, headers, and body to handler", async () => {
    const app = buildTestApp();
    const res = await request(app)
      .post("/items/abc123?dryRun=true")
      .set("x-client-id", "pos-01")
      .send({ name: "Arabic Coffee", quantity: 2 });

    expect(res.status).toBe(200);
    const body = res.body as {
      data: {
        body: { name: string; quantity: number };
        validated: { query: { dryRun: string }; params: { itemId: string } };
      };
    };
    expect(body.data.body).toEqual({ name: "Arabic Coffee", quantity: 2 });
    expect(body.data.validated.query).toEqual({ dryRun: "true" });
    expect(body.data.validated.params).toEqual({ itemId: "abc123" });
  });

  it("returns 400 bilingual validation envelope when body or headers fail validation", async () => {
    const app = buildTestApp();
    const res = await request(app).post("/items/ab").send({ name: "", quantity: 0 });

    expect(res.status).toBe(400);
    const body = res.body as {
      statusCode: number;
      message: { en: string; ar: string };
      data: { issues: unknown[] };
    };
    expect(body.statusCode).toBe(400);
    expect(body.message).toEqual({
      en: "Validation failed",
      ar: "فشل التحقق من صحة البيانات",
    });
    expect(body.data.issues.length).toBeGreaterThan(0);
  });
});
