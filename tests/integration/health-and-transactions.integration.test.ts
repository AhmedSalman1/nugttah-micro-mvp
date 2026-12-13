import mongoose, { Schema } from "mongoose";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { connectMongo, disconnectMongo } from "../../src/platform/database/mongo.client.js";
import { withTransactionRetry } from "../../src/platform/database/transaction.helper.js";
import { createLogger } from "../../src/platform/logging/logger.js";

const TEST_MONGODB_URI =
  process.env["MONGODB_TEST_URI"] ??
  "mongodb://localhost:27017/nugttah_test?replicaSet=rs0&directConnection=true";

const silentLogger = createLogger({ level: "silent", pretty: false });

interface TxProbeDoc {
  key: string;
  value: number;
}

const txProbeSchema = new Schema<TxProbeDoc>({
  key: { type: String, required: true, unique: true },
  value: { type: Number, required: true },
});

const TxProbeModel =
  (mongoose.models["T001TxProbe"] as mongoose.Model<TxProbeDoc> | undefined) ??
  mongoose.model<TxProbeDoc>("T001TxProbe", txProbeSchema, "t001_tx_probes");

describe("T001 Integration: Health endpoints & MongoDB 8 Replica Set ACID transactions", () => {
  beforeAll(async () => {
    await connectMongo(TEST_MONGODB_URI, "test");
    await TxProbeModel.createCollection();
    await TxProbeModel.syncIndexes();
  });

  beforeEach(async () => {
    await TxProbeModel.deleteMany({});
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
      await TxProbeModel.collection.drop().catch(() => undefined);
    }
    await disconnectMongo();
  });

  it("returns 200 bilingual envelope and x-request-id on GET /health", async () => {
    const app = createApp({ logger: silentLogger });

    const generatedRes = await request(app).get("/health");
    expect(generatedRes.status).toBe(200);
    expect(generatedRes.headers["x-request-id"]).toBeTruthy();
    expect(generatedRes.body).toMatchObject({
      statusCode: 200,
      message: {
        en: "Service is healthy",
        ar: "الخدمة تعمل بشكل سليم",
      },
      data: {
        status: "ok",
      },
    });

    const echoedRes = await request(app).get("/health").set("x-request-id", "pos-trace-123");
    expect(echoedRes.status).toBe(200);
    expect(echoedRes.headers["x-request-id"]).toBe("pos-trace-123");
  });

  it("returns 200 bilingual envelope with replicaSet rs0 on GET /ready", async () => {
    const app = createApp({ logger: silentLogger });
    const res = await request(app).get("/ready");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      statusCode: 200,
      message: {
        en: "Service is ready",
        ar: "الخدمة جاهزة لاستقبال الطلبات",
      },
      data: {
        status: "ready",
        database: "connected",
        replicaSet: "rs0",
      },
    });
  });

  it("returns 503 bilingual envelope on GET /ready when database readiness fails", async () => {
    const app = createApp({
      logger: silentLogger,
      checkReadiness: () =>
        Promise.resolve({
          ready: false,
          database: "disconnected",
          replicaSet: null,
        }),
    });

    const res = await request(app).get("/ready");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      statusCode: 503,
      message: {
        en: "Service is not ready",
        ar: "الخدمة غير جاهزة حالياً",
      },
      data: null,
    });
  });

  it("commits multi-document ACID transactions via withTransactionRetry", async () => {
    const committedCount = await withTransactionRetry(async (session) => {
      await TxProbeModel.create(
        [
          { key: "tx-commit-1", value: 100 },
          { key: "tx-commit-2", value: 200 },
        ],
        { session, ordered: true },
      );
      return 2;
    });

    expect(committedCount).toBe(2);
    const docs = await TxProbeModel.find({}).sort({ key: 1 }).lean();
    expect(docs).toHaveLength(2);
    expect(docs.map((d) => d.key)).toEqual(["tx-commit-1", "tx-commit-2"]);
  });

  it("rolls back all writes when a multi-document transaction aborts", async () => {
    await expect(
      withTransactionRetry(async (session) => {
        await TxProbeModel.create([{ key: "tx-rollback-1", value: 500 }], { session });
        throw new Error("Simulated domain failure inside transaction");
      }),
    ).rejects.toThrow("Simulated domain failure inside transaction");

    const count = await TxProbeModel.countDocuments({});
    expect(count).toBe(0);
  });
});
