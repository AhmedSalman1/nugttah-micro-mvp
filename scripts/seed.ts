import { randomBytes } from "node:crypto";
import { VoucherModel } from "../src/modules/wallet-ledger/voucher.model.js";
import { sha256Hex } from "../src/platform/auth/token-hash.util.js";
import { getEnv } from "../src/platform/config/env.js";
import { connectMongo, disconnectMongo } from "../src/platform/database/mongo.client.js";
import { BranchModel } from "../src/platform/tenant/branch.model.js";
import { MerchantModel } from "../src/platform/tenant/merchant.model.js";

interface SeedMerchantSpec {
  name: { en: string; ar: string };
  currency: "SAR" | "KWD" | "AED";
  cashbackRateBps: number;
  branches: Array<{ externalBranchId: string; name: { en: string; ar: string } }>;
  sampleVoucher: { code: string; valueMinor: number };
}

const SAMPLE_MERCHANTS: SeedMerchantSpec[] = [
  {
    name: { en: "Riyadh Roasters Cafe", ar: "محمصة الرياض للقهوة" },
    currency: "SAR",
    cashbackRateBps: 500, // 5.00%
    branches: [
      {
        externalBranchId: "BR-RUH-01",
        name: { en: "Olaya Main Branch", ar: "فرع العليا الرئيسي" },
      },
      {
        externalBranchId: "BR-RUH-02",
        name: { en: "Al Malqa Branch", ar: "فرع الملقا" },
      },
    ],
    sampleVoucher: { code: "WELCOME-SAR-25", valueMinor: 2500 },
  },
  {
    name: { en: "Kuwait Bay Grill", ar: "مشويات خليج الكويت" },
    currency: "KWD",
    cashbackRateBps: 1000, // 10.00%
    branches: [
      {
        externalBranchId: "BR-KWI-01",
        name: { en: "Salmiya Seaside", ar: "السالمية البحري" },
      },
    ],
    sampleVoucher: { code: "WELCOME-KWD-5", valueMinor: 5000 },
  },
];

async function runSeed(): Promise<void> {
  const env = getEnv();
  if (env.NODE_ENV === "production") {
    throw new Error("Refusing to run local dev seed script in production");
  }

  await connectMongo(env.MONGODB_URI, env.NODE_ENV);
  await MerchantModel.syncIndexes();
  await BranchModel.syncIndexes();
  await VoucherModel.syncIndexes();

  console.log("Seeding sample GCC merchants and branches (storing SHA-256 hashes only)...\n");

  for (const spec of SAMPLE_MERCHANTS) {
    const posToken = `pos_${randomBytes(24).toString("hex")}`;
    const partnerApiKey = `prt_${randomBytes(24).toString("hex")}`;

    const merchant = await MerchantModel.findOneAndUpdate(
      { "name.en": spec.name.en },
      {
        $set: {
          name: spec.name,
          currency: spec.currency,
          cashbackRateBps: spec.cashbackRateBps,
          posTokenHash: sha256Hex(posToken),
          partnerApiKeyHash: sha256Hex(partnerApiKey),
          isActive: true,
        },
        $unset: {
          previousPosTokenHash: 1,
          previousPosTokenExpiresAt: 1,
        },
      },
      { upsert: true, new: true },
    ).exec();

    for (const branchSpec of spec.branches) {
      await BranchModel.findOneAndUpdate(
        { merchantId: merchant._id, externalBranchId: branchSpec.externalBranchId },
        {
          $set: {
            name: branchSpec.name,
            isActive: true,
          },
        },
        { upsert: true, new: true },
      ).exec();
    }

    const voucherExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await VoucherModel.findOneAndUpdate(
      { merchantId: merchant._id, code: spec.sampleVoucher.code },
      {
        $set: {
          status: "active",
          valueMinor: spec.sampleVoucher.valueMinor,
          currency: spec.currency,
          expiresAt: voucherExpiresAt,
          redeemedAt: null,
          redeemedOrderRef: null,
        },
      },
      { upsert: true, new: true },
    ).exec();

    console.log(`Merchant: ${spec.name.en} (${spec.currency}, ${spec.cashbackRateBps} bps)`);
    console.log(`  merchantId:    ${merchant._id.toString()}`);
    console.log(`  x-pos-token:   ${posToken}`);
    console.log(`  partnerApiKey: ${partnerApiKey}`);
    console.log(`  branches:      ${spec.branches.map((b) => b.externalBranchId).join(", ")}`);
    console.log(`  voucherCode:   ${spec.sampleVoucher.code}\n`);
  }

  console.log(
    "Seed complete. Save the plaintext credentials above; only SHA-256 hashes were stored.",
  );
  await disconnectMongo();
}

runSeed().catch(async (err: unknown) => {
  console.error("Seed failed:", err);
  await disconnectMongo().catch(() => undefined);
  process.exit(1);
});
