import { Types } from "mongoose";
import { describe, expect, it, vi } from "vitest";
import type { LedgerEntryDocument } from "../../../src/modules/wallet-ledger/ledger-entry.model.js";
import {
  ledgerRepository,
  type InsertLedgerEntryInput,
  type LedgerRepository,
} from "../../../src/modules/wallet-ledger/ledger.repository.js";
import { createLedgerService } from "../../../src/modules/wallet-ledger/ledger.service.js";

function createMockLedgerRepo(initialLiabilityBalance = 0) {
  let liabilityBalance = initialLiabilityBalance;
  const insertedPairs: Array<[InsertLedgerEntryInput, InsertLedgerEntryInput]> = [];

  const repo: LedgerRepository = {
    insertPairedEntries: vi.fn(
      (
        customerLeg: InsertLedgerEntryInput,
        merchantLeg: InsertLedgerEntryInput,
      ): Promise<[LedgerEntryDocument, LedgerEntryDocument]> => {
        insertedPairs.push([customerLeg, merchantLeg]);
        liabilityBalance = merchantLeg.balanceAfterMinor;
        return Promise.resolve([
          {
            ...customerLeg,
            _id: new Types.ObjectId(),
            createdAt: new Date(),
          } as LedgerEntryDocument,
          {
            ...merchantLeg,
            _id: new Types.ObjectId(),
            createdAt: new Date(),
          } as LedgerEntryDocument,
        ]);
      },
    ),
    getLatestMerchantLiabilityBalance: vi.fn(() => Promise.resolve(liabilityBalance)),
    findByCustomerPhone: vi.fn(() => Promise.resolve([])),
    findByReference: vi.fn(() => Promise.resolve([])),
    aggregateLoyaltyForWiser: vi.fn(() =>
      Promise.resolve({
        cashbackEarnMinor: 0,
        cashbackIssuedMinor: 0,
        cashbackRedeemedMinor: 0,
        reconciliationAdjustmentMinor: 0,
      }),
    ),
  };

  return { repo, insertedPairs };
}

describe("wallet-ledger LedgerService double-entry invariants", () => {
  const merchantId = new Types.ObjectId();

  it("records balanced cashback_earn legs summing to zero", async () => {
    const { repo, insertedPairs } = createMockLedgerRepo(0);
    const service = createLedgerService(repo);

    const result = await service.recordCashbackCredit({
      merchantId,
      customerPhone: "+966501234567",
      reason: "Order cashback",
      referenceId: "order-1",
      amountMinor: 500,
      customerBalanceAfterMinor: 500,
      currency: "SAR",
    });

    expect(insertedPairs).toHaveLength(1);
    const [customerLeg, merchantLeg] = insertedPairs[0]!;
    expect(customerLeg.transactionGroupId).toBe(result.transactionGroupId);
    expect(merchantLeg.transactionGroupId).toBe(result.transactionGroupId);
    expect(customerLeg.accountType).toBe("customer_wallet");
    expect(merchantLeg.accountType).toBe("merchant_liability");
    expect(customerLeg.customerPhone).toBe("+966501234567");
    expect(merchantLeg.customerPhone).toBeNull();
    expect(customerLeg.amountMinor).toBe(500);
    expect(merchantLeg.amountMinor).toBe(-500);
    expect(customerLeg.amountMinor + merchantLeg.amountMinor).toBe(0);
    expect(customerLeg.balanceAfterMinor).toBe(500);
    expect(merchantLeg.balanceAfterMinor).toBe(-500);
  });

  it("records balanced wallet_redeem debit legs and updates merchant liability running balance", async () => {
    const { repo, insertedPairs } = createMockLedgerRepo(-1000);
    const service = createLedgerService(repo);

    await service.recordWalletRedeemDebit({
      merchantId,
      customerPhone: "+966501234567",
      reason: "Hold confirmed",
      referenceId: "hold-1",
      amountMinor: 400,
      customerBalanceAfterMinor: 600,
      currency: "SAR",
    });

    const [customerLeg, merchantLeg] = insertedPairs[0]!;
    expect(customerLeg.type).toBe("wallet_redeem");
    expect(customerLeg.amountMinor).toBe(-400);
    expect(merchantLeg.amountMinor).toBe(400);
    expect(customerLeg.amountMinor + merchantLeg.amountMinor).toBe(0);
    expect(customerLeg.balanceAfterMinor).toBe(600);
    expect(merchantLeg.balanceAfterMinor).toBe(-600);
  });

  it("supports signed reconciliation_adjustment and rejects zero or non-integer amounts", async () => {
    const { repo, insertedPairs } = createMockLedgerRepo(-600);
    const service = createLedgerService(repo);

    await service.recordReconciliationAdjustment({
      merchantId,
      customerPhone: "+96555123456",
      reason: "Voided order reversal",
      referenceId: "report-1",
      customerAmountMinor: -250,
      customerBalanceAfterMinor: 350,
      currency: "KWD",
    });

    const [customerLeg, merchantLeg] = insertedPairs[0]!;
    expect(customerLeg.type).toBe("reconciliation_adjustment");
    expect(customerLeg.amountMinor + merchantLeg.amountMinor).toBe(0);
    expect(merchantLeg.balanceAfterMinor).toBe(-350);

    await expect(
      service.recordReconciliationAdjustment({
        merchantId,
        customerPhone: "+96555123456",
        reason: "Zero adjustment",
        referenceId: "report-2",
        customerAmountMinor: 0,
        customerBalanceAfterMinor: 350,
        currency: "KWD",
      }),
    ).rejects.toThrow(/non-zero safe integer/);

    await expect(
      service.recordCashbackCredit({
        merchantId,
        customerPhone: "+96555123456",
        reason: "Invalid float",
        referenceId: "order-2",
        amountMinor: 12.5,
        customerBalanceAfterMinor: 350,
        currency: "KWD",
      }),
    ).rejects.toThrow(/positive safe integer/);
  });

  it("exposes strictly append-only methods on ledgerRepository (no update or delete)", () => {
    const keys = Object.keys(ledgerRepository);
    expect(keys.some((key) => /update|delete|remove|replace/i.test(key))).toBe(false);
  });
});
