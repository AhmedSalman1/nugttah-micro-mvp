import { type ClientSession, type PipelineStage, Types } from "mongoose";
import type { SupportedCurrency } from "../../platform/money/minor-units.js";
import {
  LedgerEntryModel,
  type LedgerAccountType,
  type LedgerEntryDocument,
  type LedgerEntryType,
} from "./ledger-entry.model.js";

function toObjectId(id: Types.ObjectId | string): Types.ObjectId {
  return typeof id === "string" ? new Types.ObjectId(id) : id;
}

export interface InsertLedgerEntryInput {
  merchantId: Types.ObjectId | string;
  transactionGroupId: string;
  accountType: LedgerAccountType;
  customerPhone: string | null;
  type: LedgerEntryType;
  reason: string;
  referenceId: string;
  amountMinor: number;
  balanceAfterMinor: number;
  currency: SupportedCurrency;
}

export interface AggregateLoyaltyLedgerForWiserQuery {
  merchantId: Types.ObjectId | string;
  startUtc: Date;
  endUtc: Date;
}

export interface WiserLoyaltyLedgerAggregationRecord {
  cashbackEarnMinor: number;
  cashbackIssuedMinor: number;
  cashbackRedeemedMinor: number;
  reconciliationAdjustmentMinor: number;
}

interface LoyaltyLedgerAggregateRow {
  _id: null;
  cashbackEarnMinor: number;
  walletRedeemRawMinor: number;
  reconciliationAdjustmentMinor: number;
}

export function buildLoyaltyLedgerWiserPipeline(
  query: AggregateLoyaltyLedgerForWiserQuery,
): PipelineStage[] {
  return [
    {
      $match: {
        merchantId: toObjectId(query.merchantId),
        accountType: "customer_wallet",
        createdAt: {
          $gte: query.startUtc,
          $lt: query.endUtc,
        },
      },
    },
    {
      $group: {
        _id: null,
        cashbackEarnMinor: {
          $sum: {
            $cond: [{ $eq: ["$type", "cashback_earn"] }, "$amountMinor", 0],
          },
        },
        walletRedeemRawMinor: {
          $sum: {
            $cond: [{ $eq: ["$type", "wallet_redeem"] }, { $abs: "$amountMinor" }, 0],
          },
        },
        reconciliationAdjustmentMinor: {
          $sum: {
            $cond: [{ $eq: ["$type", "reconciliation_adjustment"] }, "$amountMinor", 0],
          },
        },
      },
    },
  ];
}

export interface LedgerRepository {
  insertPairedEntries(
    customerLeg: InsertLedgerEntryInput,
    merchantLeg: InsertLedgerEntryInput,
    session?: ClientSession,
  ): Promise<[LedgerEntryDocument, LedgerEntryDocument]>;
  getLatestMerchantLiabilityBalance(
    merchantId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<number>;
  findByCustomerPhone(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    limit?: number,
  ): Promise<LedgerEntryDocument[]>;
  findByReference(
    merchantId: Types.ObjectId | string,
    referenceId: string,
    type: LedgerEntryType,
  ): Promise<LedgerEntryDocument[]>;
  aggregateLoyaltyForWiser(
    query: AggregateLoyaltyLedgerForWiserQuery,
    session?: ClientSession,
  ): Promise<WiserLoyaltyLedgerAggregationRecord>;
}

/**
 * Strictly append-only ledger repository (A006, A009, database.md §2).
 * Exposes zero update or delete operations by design.
 */
export const ledgerRepository: LedgerRepository = {
  async insertPairedEntries(
    customerLeg: InsertLedgerEntryInput,
    merchantLeg: InsertLedgerEntryInput,
    session?: ClientSession,
  ): Promise<[LedgerEntryDocument, LedgerEntryDocument]> {
    const docs = await LedgerEntryModel.create(
      [
        {
          merchantId: toObjectId(customerLeg.merchantId),
          transactionGroupId: customerLeg.transactionGroupId,
          accountType: customerLeg.accountType,
          customerPhone: customerLeg.customerPhone,
          type: customerLeg.type,
          reason: customerLeg.reason,
          referenceId: customerLeg.referenceId,
          amountMinor: customerLeg.amountMinor,
          balanceAfterMinor: customerLeg.balanceAfterMinor,
          currency: customerLeg.currency,
        },
        {
          merchantId: toObjectId(merchantLeg.merchantId),
          transactionGroupId: merchantLeg.transactionGroupId,
          accountType: merchantLeg.accountType,
          customerPhone: merchantLeg.customerPhone,
          type: merchantLeg.type,
          reason: merchantLeg.reason,
          referenceId: merchantLeg.referenceId,
          amountMinor: merchantLeg.amountMinor,
          balanceAfterMinor: merchantLeg.balanceAfterMinor,
          currency: merchantLeg.currency,
        },
      ],
      session ? { session, ordered: true } : { ordered: true },
    );

    const first = docs[0];
    const second = docs[1];
    if (!first || !second) {
      throw new Error("Failed to insert paired double-entry ledger records");
    }

    return [first, second];
  },

  async getLatestMerchantLiabilityBalance(
    merchantId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<number> {
    const query = LedgerEntryModel.findOne({
      merchantId: toObjectId(merchantId),
      accountType: "merchant_liability",
    }).sort({ createdAt: -1 });

    if (session) {
      query.session(session);
    }

    const latest = await query.exec();
    return latest ? latest.balanceAfterMinor : 0;
  },

  async findByCustomerPhone(
    merchantId: Types.ObjectId | string,
    customerPhone: string,
    limit = 50,
  ): Promise<LedgerEntryDocument[]> {
    return LedgerEntryModel.find({
      merchantId: toObjectId(merchantId),
      customerPhone,
    })
      .sort({ createdAt: -1 })
      .limit(limit)
      .exec();
  },

  async findByReference(
    merchantId: Types.ObjectId | string,
    referenceId: string,
    type: LedgerEntryType,
  ): Promise<LedgerEntryDocument[]> {
    return LedgerEntryModel.find({
      merchantId: toObjectId(merchantId),
      referenceId,
      type,
    }).exec();
  },

  async aggregateLoyaltyForWiser(
    query: AggregateLoyaltyLedgerForWiserQuery,
    session?: ClientSession,
  ): Promise<WiserLoyaltyLedgerAggregationRecord> {
    const pipeline = buildLoyaltyLedgerWiserPipeline(query);
    const aggregateQuery = LedgerEntryModel.aggregate<LoyaltyLedgerAggregateRow>(pipeline);
    if (session) {
      aggregateQuery.session(session);
    }

    const [row] = await aggregateQuery.exec();
    if (!row) {
      return {
        cashbackEarnMinor: 0,
        cashbackIssuedMinor: 0,
        cashbackRedeemedMinor: 0,
        reconciliationAdjustmentMinor: 0,
      };
    }

    return {
      cashbackEarnMinor: row.cashbackEarnMinor,
      cashbackIssuedMinor: row.cashbackEarnMinor + row.reconciliationAdjustmentMinor,
      cashbackRedeemedMinor: Math.max(0, row.walletRedeemRawMinor),
      reconciliationAdjustmentMinor: row.reconciliationAdjustmentMinor,
    };
  },
};
