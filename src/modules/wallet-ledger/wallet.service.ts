import type { ClientSession, Types } from "mongoose";
import { withTransactionRetry } from "../../platform/database/transaction.helper.js";
import { AppError } from "../../platform/errors/app-error.js";
import { logger } from "../../platform/logging/logger.js";
import type { SupportedCurrency } from "../../platform/money/minor-units.js";
import { outboxRepository as defaultOutboxRepository } from "../../platform/outbox/outbox.repository.js";
import { ledgerService as defaultLedgerService, type LedgerService } from "./ledger.service.js";
import type { WalletHoldDocument, WalletHoldReleaseReason } from "./wallet-hold.model.js";
import {
  walletHoldRepository as defaultWalletHoldRepository,
  type WalletHoldRepository,
} from "./wallet-hold.repository.js";
import {
  walletRepository as defaultWalletRepository,
  type WalletRepository,
} from "./wallet.repository.js";

export const HOLD_EXPIRY_MS = 15 * 60 * 1000;

export interface WalletBalanceResult {
  customerPhone: string;
  currency: SupportedCurrency;
  currentBalanceMinor: number;
  heldBalanceMinor: number;
  availableBalanceMinor: number;
}

export interface PlaceHoldInput {
  merchantId: string;
  currency: SupportedCurrency;
  customerPhone: string;
  idempotencyKey: string;
  orderTotalMinor: number;
  amountMinor: number;
  now?: Date;
}

export interface WalletHoldResult {
  holdId: string;
  status: "held" | "completed" | "released";
  customerPhone: string;
  currency: SupportedCurrency;
  orderTotalMinor: number;
  amountMinor: number;
  remainingDueMinor: number;
  expiresAt: Date;
  completedAt: Date | null;
  releasedAt: Date | null;
  releaseReason: WalletHoldReleaseReason | null;
  currentBalanceMinor: number;
  heldBalanceMinor: number;
  availableBalanceMinor: number;
}

export interface CreditCashbackInput {
  merchantId: Types.ObjectId | string;
  customerPhone: string;
  currency: SupportedCurrency;
  amountMinor: number;
  referenceId: string;
  reason?: string;
}

export interface CreditCashbackResult {
  walletId: string;
  customerPhone: string;
  currency: SupportedCurrency;
  amountMinor: number;
  currentBalanceMinor: number;
  heldBalanceMinor: number;
  availableBalanceMinor: number;
  transactionGroupId: string;
}

export interface RecordAdjustmentInput {
  merchantId: Types.ObjectId | string;
  customerPhone: string;
  currency: SupportedCurrency;
  /** Signed minor units (+ credit, - debit). Must be non-zero. */
  amountMinor: number;
  referenceId: string;
  reason: string;
}

export interface RecordAdjustmentResult {
  walletId: string;
  customerPhone: string;
  currency: SupportedCurrency;
  amountMinor: number;
  currentBalanceMinor: number;
  heldBalanceMinor: number;
  availableBalanceMinor: number;
  transactionGroupId: string;
}

export interface SweepExpiredHoldsResult {
  scannedCount: number;
  releasedCount: number;
  skippedCount: number;
}

export interface WalletServiceDeps {
  walletRepo?: WalletRepository;
  holdRepo?: WalletHoldRepository;
  ledgerSvc?: LedgerService;
  outboxRepo?: Pick<typeof defaultOutboxRepository, "enqueue">;
}

export interface WalletService {
  getWalletBalance(
    merchantId: string,
    currency: SupportedCurrency,
    customerPhone: string,
  ): Promise<WalletBalanceResult>;
  placeHold(input: PlaceHoldInput): Promise<WalletHoldResult>;
  confirmHold(merchantId: string, holdId: string, now?: Date): Promise<WalletHoldResult>;
  releaseHold(
    merchantId: Types.ObjectId | string,
    holdId: Types.ObjectId | string,
    releaseReason?: WalletHoldReleaseReason,
    now?: Date,
  ): Promise<WalletHoldResult>;
  creditCashback(input: CreditCashbackInput, session: ClientSession): Promise<CreditCashbackResult>;
  recordAdjustment(
    input: RecordAdjustmentInput,
    session: ClientSession,
  ): Promise<RecordAdjustmentResult>;
  sweepExpiredHolds(now?: Date, batchSize?: number): Promise<SweepExpiredHoldsResult>;
}

function isDuplicateKeyError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const candidate = err as { code?: unknown };
  return candidate.code === 11000;
}

function assertIdempotentHoldMatches(existing: WalletHoldDocument, input: PlaceHoldInput): void {
  if (
    existing.customerPhone !== input.customerPhone ||
    existing.orderTotalMinor !== input.orderTotalMinor ||
    existing.amountMinor !== input.amountMinor
  ) {
    throw AppError.conflict({
      en: "Idempotency-Key was already used with different hold parameters",
      ar: "تم استخدام مفتاح عدم التكرار مسبقاً بمعاملات حجز مختلفة",
    });
  }
}

function toHoldResult(
  hold: WalletHoldDocument,
  currentBalanceMinor: number,
  heldBalanceMinor: number,
): WalletHoldResult {
  return {
    holdId: hold._id.toString(),
    status: hold.status,
    customerPhone: hold.customerPhone,
    currency: hold.currency,
    orderTotalMinor: hold.orderTotalMinor,
    amountMinor: hold.amountMinor,
    remainingDueMinor: hold.remainingDueMinor,
    expiresAt: hold.expiresAt,
    completedAt: hold.completedAt,
    releasedAt: hold.releasedAt,
    releaseReason: hold.releaseReason,
    currentBalanceMinor,
    heldBalanceMinor,
    availableBalanceMinor: currentBalanceMinor - heldBalanceMinor,
  };
}

export function createWalletService(deps: WalletServiceDeps = {}): WalletService {
  const walletRepo = deps.walletRepo ?? defaultWalletRepository;
  const holdRepo = deps.holdRepo ?? defaultWalletHoldRepository;
  const ledgerSvc = deps.ledgerSvc ?? defaultLedgerService;
  const outboxRepo = deps.outboxRepo ?? defaultOutboxRepository;

  async function releaseHoldWithTransitionStatus(
    merchantId: Types.ObjectId | string,
    holdId: Types.ObjectId | string,
    releaseReason: WalletHoldReleaseReason = "cancelled",
    now: Date = new Date(),
  ): Promise<{ result: WalletHoldResult; transitioned: boolean }> {
    return withTransactionRetry(async (session) => {
      const transitioned = await holdRepo.transitionToReleased(
        holdId,
        merchantId,
        now,
        releaseReason,
        session,
      );

      if (!transitioned) {
        const existing = await holdRepo.findByIdForMerchant(holdId, merchantId, session);
        if (!existing) {
          throw AppError.notFound({
            en: "Wallet hold not found",
            ar: "حجز المحفظة غير موجود",
          });
        }

        if (existing.status === "released") {
          const wallet = await walletRepo.findByPhone(merchantId, existing.customerPhone, session);
          return {
            result: toHoldResult(
              existing,
              wallet?.currentBalanceMinor ?? 0,
              wallet?.heldBalanceMinor ?? 0,
            ),
            transitioned: false,
          };
        }

        throw AppError.conflict({
          en: "Wallet hold has already been completed and cannot be released",
          ar: "تم تأكيد حجز المحفظة مسبقاً ولا يمكن إلغاؤه",
        });
      }

      const updatedWallet = await walletRepo.releaseHoldAmount(
        merchantId,
        transitioned.customerPhone,
        transitioned.amountMinor,
        session,
      );

      if (!updatedWallet) {
        throw new Error("Wallet invariant violation: unable to release held balance");
      }

      return {
        result: toHoldResult(
          transitioned,
          updatedWallet.currentBalanceMinor,
          updatedWallet.heldBalanceMinor,
        ),
        transitioned: true,
      };
    });
  }

  const service: WalletService = {
    async getWalletBalance(
      merchantId: string,
      currency: SupportedCurrency,
      customerPhone: string,
    ): Promise<WalletBalanceResult> {
      const wallet = await walletRepo.findByPhone(merchantId, customerPhone);
      if (!wallet) {
        return {
          customerPhone,
          currency,
          currentBalanceMinor: 0,
          heldBalanceMinor: 0,
          availableBalanceMinor: 0,
        };
      }

      return {
        customerPhone: wallet.customerPhone,
        currency: wallet.currency,
        currentBalanceMinor: wallet.currentBalanceMinor,
        heldBalanceMinor: wallet.heldBalanceMinor,
        availableBalanceMinor: wallet.currentBalanceMinor - wallet.heldBalanceMinor,
      };
    },

    async placeHold(input: PlaceHoldInput): Promise<WalletHoldResult> {
      if (!Number.isSafeInteger(input.orderTotalMinor) || input.orderTotalMinor <= 0) {
        throw AppError.badRequest({
          en: "Order total must be greater than zero",
          ar: "يجب أن يكون إجمالي الطلب أكبر من صفر",
        });
      }
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw AppError.badRequest({
          en: "Hold amount must be greater than zero",
          ar: "يجب أن يكون مبلغ الحجز أكبر من صفر",
        });
      }
      if (input.amountMinor > input.orderTotalMinor) {
        throw AppError.badRequest({
          en: "Hold amount cannot exceed order total",
          ar: "لا يمكن أن يتجاوز مبلغ الحجز إجمالي الطلب",
        });
      }

      const now = input.now ?? new Date();

      try {
        return await withTransactionRetry(async (session) => {
          const existingHold = await holdRepo.findByIdempotencyKey(
            input.merchantId,
            input.idempotencyKey,
            session,
          );

          if (existingHold) {
            assertIdempotentHoldMatches(existingHold, input);
            const wallet = await walletRepo.findByPhone(
              input.merchantId,
              existingHold.customerPhone,
              session,
            );
            return toHoldResult(
              existingHold,
              wallet?.currentBalanceMinor ?? 0,
              wallet?.heldBalanceMinor ?? 0,
            );
          }

          const reservedWallet = await walletRepo.reserveHoldAtomically(
            input.merchantId,
            input.customerPhone,
            input.amountMinor,
            session,
          );

          if (!reservedWallet) {
            throw AppError.badRequest({
              en: "Insufficient available wallet balance",
              ar: "الرصيد المتاح في المحفظة غير كافٍ",
            });
          }

          const expiresAt = new Date(now.getTime() + HOLD_EXPIRY_MS);
          const remainingDueMinor = input.orderTotalMinor - input.amountMinor;

          const hold = await holdRepo.createHold(
            {
              merchantId: input.merchantId,
              customerPhone: input.customerPhone,
              idempotencyKey: input.idempotencyKey,
              orderTotalMinor: input.orderTotalMinor,
              amountMinor: input.amountMinor,
              remainingDueMinor,
              currency: input.currency,
              expiresAt,
            },
            session,
          );

          return toHoldResult(
            hold,
            reservedWallet.currentBalanceMinor,
            reservedWallet.heldBalanceMinor,
          );
        });
      } catch (err: unknown) {
        // Handle concurrent identical Idempotency-Key race hitting unique index E11000
        if (isDuplicateKeyError(err)) {
          const existingHold = await holdRepo.findByIdempotencyKey(
            input.merchantId,
            input.idempotencyKey,
          );
          if (existingHold) {
            assertIdempotentHoldMatches(existingHold, input);
            const wallet = await walletRepo.findByPhone(
              input.merchantId,
              existingHold.customerPhone,
            );
            return toHoldResult(
              existingHold,
              wallet?.currentBalanceMinor ?? 0,
              wallet?.heldBalanceMinor ?? 0,
            );
          }
        }
        throw err;
      }
    },

    async confirmHold(
      merchantId: string,
      holdId: string,
      now: Date = new Date(),
    ): Promise<WalletHoldResult> {
      return withTransactionRetry(async (session) => {
        const transitioned = await holdRepo.transitionToCompleted(holdId, merchantId, now, session);

        if (!transitioned) {
          const existing = await holdRepo.findByIdForMerchant(holdId, merchantId, session);
          if (!existing) {
            throw AppError.notFound({
              en: "Wallet hold not found",
              ar: "حجز المحفظة غير موجود",
            });
          }

          if (existing.status === "completed") {
            const wallet = await walletRepo.findByPhone(
              merchantId,
              existing.customerPhone,
              session,
            );
            return toHoldResult(
              existing,
              wallet?.currentBalanceMinor ?? 0,
              wallet?.heldBalanceMinor ?? 0,
            );
          }

          throw AppError.conflict({
            en: "Wallet hold is expired or already released",
            ar: "حجز المحفظة منتهي الصلاحية أو تم إلغاؤه مسبقاً",
          });
        }

        const updatedWallet = await walletRepo.confirmHoldDebit(
          merchantId,
          transitioned.customerPhone,
          transitioned.amountMinor,
          session,
        );

        if (!updatedWallet) {
          throw new Error("Wallet invariant violation: unable to debit confirmed hold balance");
        }

        const ledgerResult = await ledgerSvc.recordWalletRedeemDebit(
          {
            merchantId,
            customerPhone: transitioned.customerPhone,
            reason: "POS wallet hold confirmed",
            referenceId: transitioned._id.toString(),
            amountMinor: transitioned.amountMinor,
            customerBalanceAfterMinor: updatedWallet.currentBalanceMinor,
            currency: transitioned.currency,
          },
          session,
        );

        await outboxRepo.enqueue(
          {
            merchantId,
            type: "wallet.hold.completed",
            payload: {
              holdId: transitioned._id.toString(),
              customerPhone: transitioned.customerPhone,
              amountMinor: transitioned.amountMinor,
              currency: transitioned.currency,
              transactionGroupId: ledgerResult.transactionGroupId,
              completedAt: now.toISOString(),
            },
          },
          session,
        );

        return toHoldResult(
          transitioned,
          updatedWallet.currentBalanceMinor,
          updatedWallet.heldBalanceMinor,
        );
      });
    },

    async releaseHold(
      merchantId: Types.ObjectId | string,
      holdId: Types.ObjectId | string,
      releaseReason: WalletHoldReleaseReason = "cancelled",
      now: Date = new Date(),
    ): Promise<WalletHoldResult> {
      const { result } = await releaseHoldWithTransitionStatus(
        merchantId,
        holdId,
        releaseReason,
        now,
      );
      return result;
    },

    async creditCashback(
      input: CreditCashbackInput,
      session: ClientSession,
    ): Promise<CreditCashbackResult> {
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
        throw AppError.badRequest({
          en: "Cashback credit amount must be a positive integer",
          ar: "يجب أن يكون مبلغ الاسترداد النقدي رقماً صحيحاً موجباً",
        });
      }

      const wallet = await walletRepo.creditOrAdjustBalance(
        input.merchantId,
        input.customerPhone,
        input.currency,
        input.amountMinor,
        session,
      );

      const ledgerResult = await ledgerSvc.recordCashbackCredit(
        {
          merchantId: input.merchantId,
          customerPhone: input.customerPhone,
          reason: input.reason ?? "POS order cashback earned",
          referenceId: input.referenceId,
          amountMinor: input.amountMinor,
          customerBalanceAfterMinor: wallet.currentBalanceMinor,
          currency: input.currency,
        },
        session,
      );

      return {
        walletId: wallet._id.toString(),
        customerPhone: wallet.customerPhone,
        currency: wallet.currency,
        amountMinor: input.amountMinor,
        currentBalanceMinor: wallet.currentBalanceMinor,
        heldBalanceMinor: wallet.heldBalanceMinor,
        availableBalanceMinor: wallet.currentBalanceMinor - wallet.heldBalanceMinor,
        transactionGroupId: ledgerResult.transactionGroupId,
      };
    },

    async recordAdjustment(
      input: RecordAdjustmentInput,
      session: ClientSession,
    ): Promise<RecordAdjustmentResult> {
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor === 0) {
        throw AppError.badRequest({
          en: "Reconciliation adjustment amount must be a non-zero integer",
          ar: "يجب أن يكون مبلغ تسوية المطابقة رقماً صحيحاً غير صفري",
        });
      }

      const wallet = await walletRepo.creditOrAdjustBalance(
        input.merchantId,
        input.customerPhone,
        input.currency,
        input.amountMinor,
        session,
      );

      const ledgerResult = await ledgerSvc.recordReconciliationAdjustment(
        {
          merchantId: input.merchantId,
          customerPhone: input.customerPhone,
          reason: input.reason,
          referenceId: input.referenceId,
          customerAmountMinor: input.amountMinor,
          customerBalanceAfterMinor: wallet.currentBalanceMinor,
          currency: input.currency,
        },
        session,
      );

      return {
        walletId: wallet._id.toString(),
        customerPhone: wallet.customerPhone,
        currency: wallet.currency,
        amountMinor: input.amountMinor,
        currentBalanceMinor: wallet.currentBalanceMinor,
        heldBalanceMinor: wallet.heldBalanceMinor,
        availableBalanceMinor: wallet.currentBalanceMinor - wallet.heldBalanceMinor,
        transactionGroupId: ledgerResult.transactionGroupId,
      };
    },

    async sweepExpiredHolds(
      now: Date = new Date(),
      batchSize = 100,
    ): Promise<SweepExpiredHoldsResult> {
      const expiredHolds = await holdRepo.findExpiredHeldBatch(now, batchSize);
      let releasedCount = 0;
      let skippedCount = 0;

      for (const hold of expiredHolds) {
        try {
          const { result, transitioned } = await releaseHoldWithTransitionStatus(
            hold.merchantId,
            hold._id,
            "expired",
            now,
          );
          if (transitioned && result.status === "released" && result.releaseReason === "expired") {
            releasedCount += 1;
          } else {
            skippedCount += 1;
          }
        } catch (err: unknown) {
          if (err instanceof AppError && (err.statusCode === 409 || err.statusCode === 404)) {
            skippedCount += 1;
            continue;
          }
          logger.error(
            { err, holdId: hold._id.toString(), merchantId: hold.merchantId.toString() },
            "Failed to sweep expired wallet hold",
          );
          skippedCount += 1;
        }
      }

      return {
        scannedCount: expiredHolds.length,
        releasedCount,
        skippedCount,
      };
    },
  };

  return service;
}

export const walletService: WalletService = createWalletService();
