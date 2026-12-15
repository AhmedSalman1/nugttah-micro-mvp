import { randomBytes } from "node:crypto";
import { OrderModel } from "../src/modules/orders/order.model.js";
import { orderService, type OrderLineItemSnapshot } from "../src/modules/orders/order.service.js";
import { MenuItemModel } from "../src/modules/pos-sync/menu-item.model.js";
import { MenuSyncAuditModel } from "../src/modules/pos-sync/menu-sync-audit.model.js";
import { menuSyncService } from "../src/modules/pos-sync/menu-sync.service.js";
import { LedgerEntryModel } from "../src/modules/wallet-ledger/ledger-entry.model.js";
import { VoucherModel } from "../src/modules/wallet-ledger/voucher.model.js";
import { WalletHoldModel } from "../src/modules/wallet-ledger/wallet-hold.model.js";
import { WalletModel } from "../src/modules/wallet-ledger/wallet.model.js";
import { walletService } from "../src/modules/wallet-ledger/wallet.service.js";
import { DailyAnalyticsModel } from "../src/modules/wiser-analytics/daily-analytics.model.js";
import {
  formatUtcDate,
  getPreviousUtcDate,
  wiserRollupService,
} from "../src/modules/wiser-analytics/index.js";
import type { AuthenticatedMerchant } from "../src/platform/auth/auth.types.js";
import { sha256Hex } from "../src/platform/auth/token-hash.util.js";
import { getEnv } from "../src/platform/config/env.js";
import { connectMongo, disconnectMongo } from "../src/platform/database/mongo.client.js";
import {
  fromMinorUnits,
  toMinorUnits,
  type SupportedCurrency,
} from "../src/platform/money/minor-units.js";
import { OutboxJobModel } from "../src/platform/outbox/outbox.model.js";
import { BranchModel } from "../src/platform/tenant/branch.model.js";
import { MerchantModel } from "../src/platform/tenant/merchant.model.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const SEED_LOOKBACK_DAYS = 6;

interface SeedMenuItemSpec {
  externalItemId: string;
  category: {
    externalCategoryId: string;
    name: { en: string; ar: string };
  };
  name: { en: string; ar: string };
  price: string;
  modifierGroups?: Array<{
    externalGroupId: string;
    name: { en: string; ar: string };
    minSelections: number;
    maxSelections: number;
    options: Array<{
      externalOptionId: string;
      name: { en: string; ar: string };
      price: string;
    }>;
  }>;
}

interface SeedOrderSpec {
  externalOrderId: string;
  externalBranchId: string;
  customerPhone: string | null;
  daysAgo: number;
  utcHour: number;
  discountMinor?: number;
  lines: Array<{ externalItemId: string; quantity: number }>;
}

interface SeedVoucherSpec {
  code: string;
  valueMinor: number;
  status: "active" | "expired";
  expiresInDays: number;
}

interface SeedHoldRedemptionSpec {
  customerPhone: string;
  idempotencyKey: string;
  orderTotalMinor: number;
  amountMinor: number;
}

interface SeedMerchantSpec {
  name: { en: string; ar: string };
  currency: SupportedCurrency;
  cashbackRateBps: number;
  branches: Array<{ externalBranchId: string; name: { en: string; ar: string } }>;
  vouchers: SeedVoucherSpec[];
  menuItems: SeedMenuItemSpec[];
  orders: SeedOrderSpec[];
  sampleHoldRedemption: SeedHoldRedemptionSpec;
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
    vouchers: [
      { code: "WELCOME-SAR-25", valueMinor: 2500, status: "active", expiresInDays: 30 },
      { code: "COFFEE-SAR-10", valueMinor: 1000, status: "active", expiresInDays: 30 },
      { code: "EXPIRED-SAR-15", valueMinor: 1500, status: "expired", expiresInDays: -5 },
    ],
    menuItems: [
      {
        externalItemId: "ITEM-ESP-01",
        category: {
          externalCategoryId: "CAT-COFFEE",
          name: { en: "Specialty Coffee", ar: "القهوة المختصة" },
        },
        name: { en: "Flat White", ar: "فلات وايت" },
        price: "18.00",
        modifierGroups: [
          {
            externalGroupId: "MOD-MILK",
            name: { en: "Milk Choice", ar: "نوع الحليب" },
            minSelections: 0,
            maxSelections: 1,
            options: [
              {
                externalOptionId: "OPT-OAT",
                name: { en: "Oat Milk", ar: "حليب الشوفان" },
                price: "3.00",
              },
              {
                externalOptionId: "OPT-ALMOND",
                name: { en: "Almond Milk", ar: "حليب اللوز" },
                price: "3.00",
              },
            ],
          },
        ],
      },
      {
        externalItemId: "ITEM-ESP-02",
        category: {
          externalCategoryId: "CAT-COFFEE",
          name: { en: "Specialty Coffee", ar: "القهوة المختصة" },
        },
        name: { en: "Spanish Latte", ar: "سبانش لاتيه" },
        price: "24.00",
      },
      {
        externalItemId: "ITEM-ESP-03",
        category: {
          externalCategoryId: "CAT-COFFEE",
          name: { en: "Specialty Coffee", ar: "القهوة المختصة" },
        },
        name: { en: "V60 Pour Over", ar: "قهوة مقطرة V60" },
        price: "22.00",
      },
      {
        externalItemId: "ITEM-BAK-01",
        category: {
          externalCategoryId: "CAT-BAKERY",
          name: { en: "Artisan Bakery", ar: "المخبوزات" },
        },
        name: { en: "Pistachio Croissant", ar: "كرواسون فستق" },
        price: "26.00",
      },
      {
        externalItemId: "ITEM-BAK-02",
        category: {
          externalCategoryId: "CAT-BAKERY",
          name: { en: "Artisan Bakery", ar: "المخبوزات" },
        },
        name: { en: "San Sebastian Cheesecake", ar: "تشيز كيك سان سيباستيان" },
        price: "34.00",
      },
    ],
    orders: [
      {
        externalOrderId: "SEED-RUH-001",
        externalBranchId: "BR-RUH-01",
        customerPhone: "+966501112233",
        daysAgo: 6,
        utcHour: 9,
        lines: [
          { externalItemId: "ITEM-ESP-02", quantity: 2 },
          { externalItemId: "ITEM-BAK-02", quantity: 2 },
        ],
      },
      {
        externalOrderId: "SEED-RUH-002",
        externalBranchId: "BR-RUH-02",
        customerPhone: "+966502223344",
        daysAgo: 5,
        utcHour: 11,
        lines: [
          { externalItemId: "ITEM-ESP-01", quantity: 2 },
          { externalItemId: "ITEM-BAK-01", quantity: 1 },
        ],
      },
      {
        externalOrderId: "SEED-RUH-003",
        externalBranchId: "BR-RUH-02",
        customerPhone: "+966501112233",
        daysAgo: 4,
        utcHour: 14,
        lines: [
          { externalItemId: "ITEM-ESP-03", quantity: 2 },
          { externalItemId: "ITEM-BAK-01", quantity: 2 },
        ],
      },
      {
        externalOrderId: "SEED-RUH-004",
        externalBranchId: "BR-RUH-01",
        customerPhone: null,
        daysAgo: 4,
        utcHour: 17,
        lines: [
          { externalItemId: "ITEM-ESP-01", quantity: 1 },
          { externalItemId: "ITEM-BAK-02", quantity: 1 },
        ],
      },
      {
        externalOrderId: "SEED-RUH-005",
        externalBranchId: "BR-RUH-01",
        customerPhone: "+966502223344",
        daysAgo: 3,
        utcHour: 10,
        discountMinor: 400,
        lines: [
          { externalItemId: "ITEM-ESP-02", quantity: 2 },
          { externalItemId: "ITEM-BAK-01", quantity: 1 },
        ],
      },
      {
        externalOrderId: "SEED-RUH-006",
        externalBranchId: "BR-RUH-01",
        customerPhone: "+966501112233",
        daysAgo: 2,
        utcHour: 16,
        lines: [
          { externalItemId: "ITEM-ESP-01", quantity: 3 },
          { externalItemId: "ITEM-BAK-02", quantity: 2 },
        ],
      },
      {
        externalOrderId: "SEED-RUH-007",
        externalBranchId: "BR-RUH-02",
        customerPhone: "+966503334455",
        daysAgo: 2,
        utcHour: 19,
        lines: [
          { externalItemId: "ITEM-ESP-03", quantity: 1 },
          { externalItemId: "ITEM-BAK-01", quantity: 2 },
        ],
      },
      {
        externalOrderId: "SEED-RUH-008",
        externalBranchId: "BR-RUH-02",
        customerPhone: "+966502223344",
        daysAgo: 1,
        utcHour: 13,
        lines: [
          { externalItemId: "ITEM-ESP-02", quantity: 2 },
          { externalItemId: "ITEM-BAK-02", quantity: 1 },
        ],
      },
      {
        externalOrderId: "SEED-RUH-009",
        externalBranchId: "BR-RUH-01",
        customerPhone: null,
        daysAgo: 1,
        utcHour: 18,
        lines: [{ externalItemId: "ITEM-ESP-02", quantity: 3 }],
      },
      {
        externalOrderId: "SEED-RUH-010",
        externalBranchId: "BR-RUH-01",
        customerPhone: "+966501112233",
        daysAgo: 0,
        utcHour: 9,
        lines: [
          { externalItemId: "ITEM-ESP-02", quantity: 2 },
          { externalItemId: "ITEM-BAK-01", quantity: 1 },
        ],
      },
    ],
    sampleHoldRedemption: {
      customerPhone: "+966501112233",
      idempotencyKey: "seed-hold-redeem-ruh-001",
      orderTotalMinor: 5000,
      amountMinor: 500, // 5.00 SAR redeemed
    },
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
    vouchers: [
      { code: "WELCOME-KWD-5", valueMinor: 5000, status: "active", expiresInDays: 30 },
      { code: "GRILL-KWD-2", valueMinor: 2000, status: "active", expiresInDays: 30 },
      { code: "EXPIRED-KWD-3", valueMinor: 3000, status: "expired", expiresInDays: -5 },
    ],
    menuItems: [
      {
        externalItemId: "ITEM-GRL-01",
        category: {
          externalCategoryId: "CAT-MAINS",
          name: { en: "Signature Grills", ar: "المشويات المميزة" },
        },
        name: { en: "Lamb Machboos Platter", ar: "مجبوس لحم" },
        price: "6.500",
      },
      {
        externalItemId: "ITEM-GRL-02",
        category: {
          externalCategoryId: "CAT-MAINS",
          name: { en: "Signature Grills", ar: "المشويات المميزة" },
        },
        name: { en: "Mixed Charcoal Grill", ar: "مشويات مشكلة على الفحم" },
        price: "8.000",
        modifierGroups: [
          {
            externalGroupId: "MOD-SPICE",
            name: { en: "Spice Level", ar: "درجة الحرارة" },
            minSelections: 0,
            maxSelections: 1,
            options: [
              { externalOptionId: "OPT-MILD", name: { en: "Mild", ar: "عادي" }, price: "0.000" },
              { externalOptionId: "OPT-SPICY", name: { en: "Spicy", ar: "حار" }, price: "0.250" },
            ],
          },
        ],
      },
      {
        externalItemId: "ITEM-GRL-03",
        category: {
          externalCategoryId: "CAT-MAINS",
          name: { en: "Signature Grills", ar: "المشويات المميزة" },
        },
        name: { en: "Grilled Sea Bass", ar: "سي باس مشوي" },
        price: "7.250",
      },
      {
        externalItemId: "ITEM-APP-01",
        category: {
          externalCategoryId: "CAT-SIDES",
          name: { en: "Appetizers & Drinks", ar: "المقبلات والمشروبات" },
        },
        name: { en: "Hummus with Pine Nuts", ar: "حمص بالصنوبر" },
        price: "2.000",
      },
      {
        externalItemId: "ITEM-DRK-01",
        category: {
          externalCategoryId: "CAT-SIDES",
          name: { en: "Appetizers & Drinks", ar: "المقبلات والمشروبات" },
        },
        name: { en: "Fresh Lemon Mint", ar: "ليمون بالنعناع طازج" },
        price: "1.750",
      },
    ],
    orders: [
      {
        externalOrderId: "SEED-KWI-001",
        externalBranchId: "BR-KWI-01",
        customerPhone: "+96550112233",
        daysAgo: 5,
        utcHour: 13,
        lines: [
          { externalItemId: "ITEM-GRL-02", quantity: 2 },
          { externalItemId: "ITEM-APP-01", quantity: 1 },
          { externalItemId: "ITEM-DRK-01", quantity: 2 },
        ],
      },
      {
        externalOrderId: "SEED-KWI-002",
        externalBranchId: "BR-KWI-01",
        customerPhone: "+96550223344",
        daysAgo: 4,
        utcHour: 18,
        lines: [
          { externalItemId: "ITEM-GRL-01", quantity: 2 },
          { externalItemId: "ITEM-DRK-01", quantity: 2 },
        ],
      },
      {
        externalOrderId: "SEED-KWI-003",
        externalBranchId: "BR-KWI-01",
        customerPhone: null,
        daysAgo: 3,
        utcHour: 19,
        lines: [
          { externalItemId: "ITEM-GRL-03", quantity: 1 },
          { externalItemId: "ITEM-APP-01", quantity: 1 },
        ],
      },
      {
        externalOrderId: "SEED-KWI-004",
        externalBranchId: "BR-KWI-01",
        customerPhone: "+96550112233",
        daysAgo: 2,
        utcHour: 15,
        lines: [
          { externalItemId: "ITEM-GRL-01", quantity: 1 },
          { externalItemId: "ITEM-GRL-03", quantity: 1 },
          { externalItemId: "ITEM-DRK-01", quantity: 2 },
        ],
      },
      {
        externalOrderId: "SEED-KWI-005",
        externalBranchId: "BR-KWI-01",
        customerPhone: "+96550223344",
        daysAgo: 1,
        utcHour: 17,
        discountMinor: 500,
        lines: [
          { externalItemId: "ITEM-GRL-02", quantity: 1 },
          { externalItemId: "ITEM-APP-01", quantity: 2 },
        ],
      },
      {
        externalOrderId: "SEED-KWI-006",
        externalBranchId: "BR-KWI-01",
        customerPhone: "+96550112233",
        daysAgo: 0,
        utcHour: 10,
        lines: [
          { externalItemId: "ITEM-GRL-02", quantity: 1 },
          { externalItemId: "ITEM-DRK-01", quantity: 1 },
        ],
      },
    ],
    sampleHoldRedemption: {
      customerPhone: "+96550112233",
      idempotencyKey: "seed-hold-redeem-kwi-001",
      orderTotalMinor: 8000,
      amountMinor: 1000, // 1.000 KWD redeemed
    },
  },
];

function computeSeedOrderDate(now: Date, daysAgo: number, utcHour: number): Date {
  if (daysAgo === 0) {
    // Keep today's order strictly in the past relative to `now` while staying on today's UTC date
    const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 5, 0);
    return new Date(Math.min(todayStart + utcHour * 60 * 60 * 1000, now.getTime() - 60_000));
  }
  const target = new Date(now.getTime() - daysAgo * MS_PER_DAY);
  return new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), target.getUTCDate(), utcHour, 15, 0),
  );
}

function buildOrderLineSnapshots(
  menuByExternalId: Map<string, SeedMenuItemSpec>,
  currency: SupportedCurrency,
  lines: SeedOrderSpec["lines"],
): { items: OrderLineItemSnapshot[]; grossTotalMinor: number } {
  const items: OrderLineItemSnapshot[] = [];
  let grossTotalMinor = 0;

  for (const line of lines) {
    const spec = menuByExternalId.get(line.externalItemId);
    if (!spec) {
      throw new Error(`Unknown seed menu item "${line.externalItemId}"`);
    }
    const unitPriceMinor = toMinorUnits(spec.price, currency);
    const lineTotalMinor = unitPriceMinor * line.quantity;
    grossTotalMinor += lineTotalMinor;
    items.push({
      externalItemId: spec.externalItemId,
      name: { en: spec.name.en, ar: spec.name.ar },
      unitPriceMinor,
      quantity: line.quantity,
      lineTotalMinor,
    });
  }

  return { items, grossTotalMinor };
}

async function syncAllIndexes(): Promise<void> {
  await Promise.all([
    MerchantModel.syncIndexes(),
    BranchModel.syncIndexes(),
    MenuItemModel.syncIndexes(),
    MenuSyncAuditModel.syncIndexes(),
    VoucherModel.syncIndexes(),
    WalletModel.syncIndexes(),
    LedgerEntryModel.syncIndexes(),
    WalletHoldModel.syncIndexes(),
    OrderModel.syncIndexes(),
    DailyAnalyticsModel.syncIndexes(),
    OutboxJobModel.syncIndexes(),
  ]);
}

async function runSeed(): Promise<void> {
  const env = getEnv();
  if (env.NODE_ENV === "production") {
    throw new Error("Refusing to run local dev seed script in production");
  }

  await connectMongo(env.MONGODB_URI, env.NODE_ENV);
  await syncAllIndexes();

  const now = new Date();
  const startDateUtc = formatUtcDate(new Date(now.getTime() - SEED_LOOKBACK_DAYS * MS_PER_DAY));
  const yesterdayUtc = getPreviousUtcDate(now);
  const todayUtc = formatUtcDate(now);

  console.log(
    "Seeding sample GCC merchants, branches, menus, vouchers, orders, wallets, and Wiser rollups...\n",
  );

  let firstMerchantSummary: {
    posToken: string;
    partnerApiKey: string;
    branchId: string;
    customerPhone: string;
    voucherCode: string;
  } | null = null;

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

    const merchantId = merchant._id.toString();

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

    // Seed active & expired vouchers
    for (const voucherSpec of spec.vouchers) {
      const expiresAt = new Date(now.getTime() + voucherSpec.expiresInDays * MS_PER_DAY);
      await VoucherModel.findOneAndUpdate(
        { merchantId: merchant._id, code: voucherSpec.code },
        {
          $set: {
            status: voucherSpec.status,
            valueMinor: voucherSpec.valueMinor,
            currency: spec.currency,
            expiresAt,
            redeemedAt: null,
            redeemedOrderRef: null,
          },
        },
        { upsert: true, new: true },
      ).exec();
    }

    // Seed branch menus via pos-sync service (idempotent)
    const authMerchant: AuthenticatedMerchant = {
      merchantId,
      name: spec.name,
      currency: spec.currency,
      cashbackRateBps: spec.cashbackRateBps,
    };

    for (const branchSpec of spec.branches) {
      await menuSyncService.syncBranchMenu(authMerchant, {
        externalBranchId: branchSpec.externalBranchId,
        items: spec.menuItems,
      });
    }

    // Seed historical + today orders via orders service (idempotent by externalOrderId)
    const menuByExternalId = new Map(spec.menuItems.map((item) => [item.externalItemId, item]));
    let ordersCreated = 0;
    let ordersSkipped = 0;

    for (const orderSpec of spec.orders) {
      const exists = await OrderModel.exists({
        merchantId: merchant._id,
        externalOrderId: orderSpec.externalOrderId,
      }).exec();

      if (exists) {
        ordersSkipped += 1;
        continue;
      }

      const { items, grossTotalMinor } = buildOrderLineSnapshots(
        menuByExternalId,
        spec.currency,
        orderSpec.lines,
      );
      const discountMinor = orderSpec.discountMinor ?? 0;
      const netPaidMinor = grossTotalMinor - discountMinor;
      const completedAt = computeSeedOrderDate(now, orderSpec.daysAgo, orderSpec.utcHour);

      await orderService.createOrder({
        merchantId,
        currency: spec.currency,
        cashbackRateBps: spec.cashbackRateBps,
        externalOrderId: orderSpec.externalOrderId,
        externalBranchId: orderSpec.externalBranchId,
        customerPhone: orderSpec.customerPhone,
        items,
        grossTotalMinor,
        discountMinor,
        walletRedeemedMinor: 0,
        netPaidMinor,
        completedAt,
      });
      ordersCreated += 1;
    }

    // Seed one confirmed 2-phase wallet hold redemption (idempotent by idempotencyKey)
    const holdSpec = spec.sampleHoldRedemption;
    const holdExists = await WalletHoldModel.exists({
      merchantId: merchant._id,
      idempotencyKey: holdSpec.idempotencyKey,
    }).exec();

    if (!holdExists) {
      const hold = await walletService.placeHold({
        merchantId,
        currency: spec.currency,
        customerPhone: holdSpec.customerPhone,
        idempotencyKey: holdSpec.idempotencyKey,
        orderTotalMinor: holdSpec.orderTotalMinor,
        amountMinor: holdSpec.amountMinor,
        now,
      });
      if (hold.status === "held") {
        await walletService.confirmHold(merchantId, hold.holdId, now);
      }
    }

    // Pre-aggregate completed UTC days into daily_analytics for instant Wiser Analytics responses
    const rollupSummary = await wiserRollupService.rollupMerchantDateRange(
      merchant._id,
      startDateUtc,
      yesterdayUtc,
      now,
    );

    const primaryWallet = await walletService.getWalletBalance(
      merchantId,
      spec.currency,
      holdSpec.customerPhone,
    );

    if (!firstMerchantSummary) {
      firstMerchantSummary = {
        posToken,
        partnerApiKey,
        branchId: spec.branches[0]!.externalBranchId,
        customerPhone: holdSpec.customerPhone,
        voucherCode: spec.vouchers[0]!.code,
      };
    }

    console.log(`Merchant: ${spec.name.en} (${spec.currency}, ${spec.cashbackRateBps} bps)`);
    console.log(`  merchantId:      ${merchantId}`);
    console.log(`  x-pos-token:     ${posToken}`);
    console.log(`  partnerApiKey:   ${partnerApiKey}`);
    console.log(`  branches:        ${spec.branches.map((b) => b.externalBranchId).join(", ")}`);
    console.log(`  menuItems:       ${spec.menuItems.length} items synced per branch`);
    console.log(
      `  vouchers:        ${spec.vouchers.map((v) => `${v.code} (${v.status})`).join(", ")}`,
    );
    console.log(
      `  orders:          ${ordersCreated} created, ${ordersSkipped} already existed (${spec.orders.length} total)`,
    );
    console.log(
      `  demoCustomer:    ${holdSpec.customerPhone} (available balance: ${fromMinorUnits(primaryWallet.availableBalanceMinor, spec.currency)} ${spec.currency})`,
    );
    console.log(
      `  wiserRollups:    ${rollupSummary.daysProcessed} completed UTC days (${startDateUtc}..${yesterdayUtc}) + live today (${todayUtc})\n`,
    );
  }

  if (firstMerchantSummary) {
    const baseUrl = `http://localhost:${env.PORT}`;
    console.log("Quick Copy-Paste Test Commands (Riyadh Roasters Cafe):");
    console.log(
      `  # 1. Fetch synced branch menu\n  curl -s "${baseUrl}/api/v1/pos/branches/${firstMerchantSummary.branchId}/menu" -H "x-pos-token: ${firstMerchantSummary.posToken}"\n`,
    );
    console.log(
      `  # 2. Check customer wallet balance\n  curl -s -X POST "${baseUrl}/api/v1/pos/wallet/check" -H "x-pos-token: ${firstMerchantSummary.posToken}" -H "Content-Type: application/json" -d '{"customerPhone":"${firstMerchantSummary.customerPhone}"}'\n`,
    );
    console.log(
      `  # 3. Validate active voucher\n  curl -s -X POST "${baseUrl}/api/v1/pos/reward-check" -H "x-pos-token: ${firstMerchantSummary.posToken}" -H "Content-Type: application/json" -d '{"code":"${firstMerchantSummary.voucherCode}"}'\n`,
    );
    console.log(
      `  # 4. Query Wiser Business Health (last 7 days)\n  curl -s "${baseUrl}/api/v1/partner/wiser/business-health?startDate=${startDateUtc}&endDate=${todayUtc}" -H "Authorization: Bearer ${firstMerchantSummary.partnerApiKey}"\n`,
    );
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
