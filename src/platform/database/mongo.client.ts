import mongoose from "mongoose";
import { logger } from "../logging/logger.js";

export interface MongoReadinessResult {
  ready: boolean;
  database: "connected" | "disconnected";
  replicaSet: string | null;
}

export async function connectMongo(
  uri: string,
  nodeEnv: "development" | "test" | "production" = "development",
): Promise<typeof mongoose> {
  mongoose.set("strictQuery", true);

  const autoIndex = nodeEnv !== "production";

  const connection = await mongoose.connect(uri, {
    autoIndex,
    serverSelectionTimeoutMS: 10_000,
  });

  logger.info(
    {
      dbName: connection.connection.name,
      autoIndex,
    },
    "Connected to MongoDB",
  );

  return connection;
}

export async function disconnectMongo(): Promise<void> {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.disconnected) {
    return;
  }
  await mongoose.disconnect();
  logger.info("Disconnected from MongoDB");
}

export async function checkMongoReadiness(): Promise<MongoReadinessResult> {
  if (
    mongoose.connection.readyState !== mongoose.ConnectionStates.connected ||
    !mongoose.connection.db
  ) {
    return {
      ready: false,
      database: "disconnected",
      replicaSet: null,
    };
  }

  try {
    const admin = mongoose.connection.db.admin();
    await admin.command({ ping: 1 });
    const hello = (await admin.command({ hello: 1 })) as {
      isWritablePrimary?: boolean;
      setName?: string;
    };

    const isPrimary = hello.isWritablePrimary === true;
    const replicaSet = typeof hello.setName === "string" ? hello.setName : null;

    return {
      ready: isPrimary && replicaSet !== null,
      database: "connected",
      replicaSet,
    };
  } catch (err) {
    logger.warn({ err }, "MongoDB readiness probe failed");
    return {
      ready: false,
      database: "disconnected",
      replicaSet: null,
    };
  }
}
