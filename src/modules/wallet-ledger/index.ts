import type { ClientSession } from "mongoose";
import {
  ledgerService,
  type AggregateLoyaltyLedgerForWiserInput,
  type WiserLoyaltyLedgerAggregationResult,
} from "./ledger.service.js";
import { createWalletLedgerRouter, type CreateWalletLedgerRouterOptions } from "./reward.routes.js";
import type { WalletBalanceDto, WalletHoldDto } from "./reward.controller.js";
import type { VoucherCheckResult, VoucherRedeemResult } from "./voucher.service.js";
import { WalletHoldSweeper, type WalletHoldSweeperOptions } from "./wallet-hold-sweeper.js";
import {
  walletService,
  type CreditCashbackInput,
  type CreditCashbackResult,
  type RecordAdjustmentInput,
  type RecordAdjustmentResult,
  type SweepExpiredHoldsResult,
} from "./wallet.service.js";

/**
 * Public facade for cross-module transactional operations and read-only analytics
 * aggregations on customer wallets and the append-only double-entry ledger (architecture.md §3.3).
 */
export const walletLedgerFacade = {
  creditCashback(
    input: CreditCashbackInput,
    session: ClientSession,
  ): Promise<CreditCashbackResult> {
    return walletService.creditCashback(input, session);
  },

  recordAdjustment(
    input: RecordAdjustmentInput,
    session: ClientSession,
  ): Promise<RecordAdjustmentResult> {
    return walletService.recordAdjustment(input, session);
  },

  aggregateLoyaltyLedgerForWiser(
    input: AggregateLoyaltyLedgerForWiserInput,
    session?: ClientSession,
  ): Promise<WiserLoyaltyLedgerAggregationResult> {
    return ledgerService.aggregateLoyaltyLedgerForWiser(input, session);
  },
};

export {
  createWalletLedgerRouter,
  WalletHoldSweeper,
  type AggregateLoyaltyLedgerForWiserInput,
  type CreateWalletLedgerRouterOptions,
  type WalletHoldSweeperOptions,
  type VoucherCheckResult,
  type VoucherRedeemResult,
  type WalletBalanceDto,
  type WalletHoldDto,
  type CreditCashbackInput,
  type CreditCashbackResult,
  type RecordAdjustmentInput,
  type RecordAdjustmentResult,
  type SweepExpiredHoldsResult,
  type WiserLoyaltyLedgerAggregationResult,
};
