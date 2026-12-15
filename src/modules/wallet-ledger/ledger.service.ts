import { randomUUID } from "node:crypto";
import type { ClientSession, Types } from "mongoose";
import type { SupportedCurrency } from "../../platform/money/minor-units.js";
import type { LedgerEntryDocument, LedgerEntryType } from "./ledger-entry.model.js";
import {
  ledgerRepository as defaultLedgerRepository,
  type AggregateLoyaltyLedgerForWiserQuery,
  type InsertLedgerEntryInput,
  type LedgerRepository,
  type WiserLoyaltyLedgerAggregationRecord,
} from "./ledger.repository.js";

export interface RecordPairedLedgerInput {
  merchantId: Types.ObjectId | string;
  customerPhone: string;
  type: LedgerEntryType;
  reason: string;
  referenceId: string;
  /** Signed amount on the customer_wallet leg (+ for credit, - for debit). */
  customerAmountMinor: number;
  customerBalanceAfterMinor: number;
  currency: SupportedCurrency;
}

export interface PairedLedgerResult {
  transactionGroupId: string;
  customerEntry: LedgerEntryDocument;
  merchantEntry: LedgerEntryDocument;
}

export type AggregateLoyaltyLedgerForWiserInput = AggregateLoyaltyLedgerForWiserQuery;
export type WiserLoyaltyLedgerAggregationResult = WiserLoyaltyLedgerAggregationRecord;

export interface LedgerService {
  recordCashbackCredit(
    input: Omit<RecordPairedLedgerInput, "type" | "customerAmountMinor"> & {
      amountMinor: number;
    },
    session?: ClientSession,
  ): Promise<PairedLedgerResult>;
  recordWalletRedeemDebit(
    input: Omit<RecordPairedLedgerInput, "type" | "customerAmountMinor"> & {
      amountMinor: number;
    },
    session?: ClientSession,
  ): Promise<PairedLedgerResult>;
  recordReconciliationAdjustment(
    input: Omit<RecordPairedLedgerInput, "type">,
    session?: ClientSession,
  ): Promise<PairedLedgerResult>;
  aggregateLoyaltyLedgerForWiser(
    input: AggregateLoyaltyLedgerForWiserInput,
    session?: ClientSession,
  ): Promise<WiserLoyaltyLedgerAggregationResult>;
}

export function createLedgerService(
  repo: LedgerRepository = defaultLedgerRepository,
): LedgerService {
  async function recordPairedMovement(
    input: RecordPairedLedgerInput,
    session?: ClientSession,
  ): Promise<PairedLedgerResult> {
    if (!Number.isSafeInteger(input.customerAmountMinor) || input.customerAmountMinor === 0) {
      throw new Error("Ledger movement customerAmountMinor must be a non-zero safe integer");
    }
    if (!Number.isSafeInteger(input.customerBalanceAfterMinor)) {
      throw new Error("Ledger movement customerBalanceAfterMinor must be a safe integer");
    }

    const merchantAmountMinor = -input.customerAmountMinor;

    // Double-entry invariant: paired legs must always sum to exactly 0 (A006, database.md §2)
    if (input.customerAmountMinor + merchantAmountMinor !== 0) {
      throw new Error("Double-entry ledger invariant violated: paired legs do not sum to zero");
    }

    // Note: Under MongoDB snapshot isolation, concurrent transactions for different customers of
    // the same merchant do not conflict on ledger_entries inserts. merchant_liability.balanceAfterMinor
    // is therefore recorded as a best-effort point-in-time snapshot (avoiding hot-document write
    // contention on a single merchant record), while authoritative merchant liability is always
    // derived from summing amountMinor across merchant_liability entries.
    const previousLiabilityBalance = await repo.getLatestMerchantLiabilityBalance(
      input.merchantId,
      session,
    );
    const merchantBalanceAfterMinor = previousLiabilityBalance + merchantAmountMinor;
    const transactionGroupId = randomUUID();

    const customerLeg: InsertLedgerEntryInput = {
      merchantId: input.merchantId,
      transactionGroupId,
      accountType: "customer_wallet",
      customerPhone: input.customerPhone,
      type: input.type,
      reason: input.reason,
      referenceId: input.referenceId,
      amountMinor: input.customerAmountMinor,
      balanceAfterMinor: input.customerBalanceAfterMinor,
      currency: input.currency,
    };

    const merchantLeg: InsertLedgerEntryInput = {
      merchantId: input.merchantId,
      transactionGroupId,
      accountType: "merchant_liability",
      customerPhone: null,
      type: input.type,
      reason: input.reason,
      referenceId: input.referenceId,
      amountMinor: merchantAmountMinor,
      balanceAfterMinor: merchantBalanceAfterMinor,
      currency: input.currency,
    };

    const [customerEntry, merchantEntry] = await repo.insertPairedEntries(
      customerLeg,
      merchantLeg,
      session,
    );

    return {
      transactionGroupId,
      customerEntry,
      merchantEntry,
    };
  }

  return {
    async recordCashbackCredit(input, session): Promise<PairedLedgerResult> {
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw new Error("Cashback credit amountMinor must be a positive safe integer");
      }
      return recordPairedMovement(
        {
          merchantId: input.merchantId,
          customerPhone: input.customerPhone,
          type: "cashback_earn",
          reason: input.reason,
          referenceId: input.referenceId,
          customerAmountMinor: input.amountMinor,
          customerBalanceAfterMinor: input.customerBalanceAfterMinor,
          currency: input.currency,
        },
        session,
      );
    },

    async recordWalletRedeemDebit(input, session): Promise<PairedLedgerResult> {
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw new Error("Wallet redeem debit amountMinor must be a positive safe integer");
      }
      return recordPairedMovement(
        {
          merchantId: input.merchantId,
          customerPhone: input.customerPhone,
          type: "wallet_redeem",
          reason: input.reason,
          referenceId: input.referenceId,
          customerAmountMinor: -input.amountMinor,
          customerBalanceAfterMinor: input.customerBalanceAfterMinor,
          currency: input.currency,
        },
        session,
      );
    },

    async recordReconciliationAdjustment(input, session): Promise<PairedLedgerResult> {
      return recordPairedMovement(
        {
          merchantId: input.merchantId,
          customerPhone: input.customerPhone,
          type: "reconciliation_adjustment",
          reason: input.reason,
          referenceId: input.referenceId,
          customerAmountMinor: input.customerAmountMinor,
          customerBalanceAfterMinor: input.customerBalanceAfterMinor,
          currency: input.currency,
        },
        session,
      );
    },

    async aggregateLoyaltyLedgerForWiser(
      input: AggregateLoyaltyLedgerForWiserInput,
      session?: ClientSession,
    ): Promise<WiserLoyaltyLedgerAggregationResult> {
      return repo.aggregateLoyaltyForWiser(
        {
          merchantId: input.merchantId,
          startUtc: input.startUtc,
          endUtc: input.endUtc,
        },
        session,
      );
    },
  };
}

export const ledgerService: LedgerService = createLedgerService();
