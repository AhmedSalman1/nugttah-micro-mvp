import { type ClientSession, Types } from "mongoose";
import { describe, expect, it, vi } from "vitest";
import type { OrderDocument } from "../../../src/modules/orders/order.model.js";
import type {
  CreateOrderRecordInput,
  OrderRepository,
} from "../../../src/modules/orders/order.repository.js";
import {
  ORDER_CREATED_OUTBOX_TYPE,
  createOrderService,
  type OrderCreateInput,
} from "../../../src/modules/orders/order.service.js";
import type { CreditCashbackInput } from "../../../src/modules/wallet-ledger/index.js";
import { AppError } from "../../../src/platform/errors/app-error.js";
import type { BranchDocument } from "../../../src/platform/tenant/branch.model.js";

function makeBaseInput(overrides: Partial<OrderCreateInput> = {}): OrderCreateInput {
  return {
    merchantId: new Types.ObjectId().toString(),
    currency: "SAR",
    cashbackRateBps: 1000, // 10%
    externalOrderId: "POS-ORD-100",
    externalBranchId: "BR-01",
    customerPhone: "+966501234567",
    items: [
      {
        externalItemId: "ITEM-1",
        name: { en: "Latte", ar: "لاتيه" },
        unitPriceMinor: 2500,
        quantity: 4,
        lineTotalMinor: 10000,
      },
    ],
    grossTotalMinor: 10000,
    discountMinor: 0,
    walletRedeemedMinor: 3000,
    netPaidMinor: 7000,
    completedAt: new Date("2026-12-14T18:30:00.000Z"),
    ...overrides,
  };
}

function makeMockDeps() {
  const branchId = new Types.ObjectId();
  const orderId = new Types.ObjectId();
  const fakeSession = {} as ClientSession;

  const createOrderMock = vi.fn((input: CreateOrderRecordInput) =>
    Promise.resolve({
      _id: orderId,
      merchantId: new Types.ObjectId(input.merchantId.toString()),
      branchId: new Types.ObjectId(input.branchId.toString()),
      externalOrderId: input.externalOrderId,
      customerPhone: input.customerPhone,
      items: input.items,
      grossTotalMinor: input.grossTotalMinor,
      discountMinor: input.discountMinor,
      walletRedeemedMinor: input.walletRedeemedMinor,
      netPaidMinor: input.netPaidMinor,
      cashbackEarnedMinor: input.cashbackEarnedMinor,
      currency: input.currency,
      status: input.status ?? "closed",
      completedAt: input.completedAt,
      createdAt: new Date("2026-12-14T18:30:01.000Z"),
    } as unknown as OrderDocument),
  );

  const orderRepo: OrderRepository = {
    createOrder: createOrderMock,
    findByExternalOrderId: vi.fn(() => Promise.resolve(null)),
    findByDateRange: vi.fn(() => Promise.resolve([])),
    aggregateForWiser: vi.fn(() =>
      Promise.resolve({
        branches: [],
        merchantTotals: {
          orderCount: 0,
          grossSalesMinor: 0,
          netPaidMinor: 0,
          cashbackEarnedMinor: 0,
          walletRedeemedMinor: 0,
          uniqueCustomersCount: 0,
          repeatCustomersCount: 0,
          itemStats: [],
        },
      }),
    ),
    updateStatusByExternalOrderId: vi.fn(() => Promise.resolve(null)),
  };

  const findActiveBranchMock = vi.fn((): Promise<BranchDocument | null> =>
    Promise.resolve({
      _id: branchId,
      externalBranchId: "BR-01",
      isActive: true,
    } as unknown as BranchDocument),
  );

  const tenantRepo = {
    findActiveBranchByExternalId: findActiveBranchMock,
  };

  const creditCashbackMock = vi.fn((input: CreditCashbackInput) =>
    Promise.resolve({
      walletId: new Types.ObjectId().toString(),
      customerPhone: input.customerPhone,
      currency: input.currency,
      amountMinor: input.amountMinor,
      currentBalanceMinor: input.amountMinor,
      heldBalanceMinor: 0,
      availableBalanceMinor: input.amountMinor,
      transactionGroupId: "tx-group-1",
    }),
  );

  const walletLedger = {
    creditCashback: creditCashbackMock,
  };

  const enqueueMock = vi.fn(() => Promise.resolve({} as never));
  const outboxRepo = {
    enqueue: enqueueMock,
  };

  const runTransactionSpy = vi.fn();
  const runTransaction = <T>(work: (session: ClientSession) => Promise<T>): Promise<T> => {
    runTransactionSpy();
    return work(fakeSession);
  };

  return {
    branchId,
    orderId,
    fakeSession,
    orderRepo,
    tenantRepo,
    walletLedger,
    outboxRepo,
    runTransaction,
    spies: {
      createOrderMock,
      findActiveBranchMock,
      creditCashbackMock,
      enqueueMock,
      runTransactionSpy,
    },
  };
}

describe("order.service", () => {
  it("computes cashback strictly on netPaidMinor (100 SAR gross - 30 SAR wallet = 70 SAR net @ 10% -> 700 halalas)", async () => {
    const deps = makeMockDeps();
    const svc = createOrderService(deps);

    const result = await svc.createOrder(makeBaseInput());

    expect(result.netPaidMinor).toBe(7000);
    expect(result.cashbackEarnedMinor).toBe(700);
    expect(result.walletBalance).toEqual({
      currentBalanceMinor: 700,
      heldBalanceMinor: 0,
      availableBalanceMinor: 700,
    });
    expect(deps.spies.creditCashbackMock).toHaveBeenCalledWith(
      expect.objectContaining({
        amountMinor: 700,
        currency: "SAR",
        customerPhone: "+966501234567",
        referenceId: deps.orderId.toString(),
      }),
      deps.fakeSession,
    );
    expect(deps.spies.enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: ORDER_CREATED_OUTBOX_TYPE,
        payload: expect.objectContaining({
          orderId: deps.orderId.toString(),
          netPaidMinor: 7000,
          cashbackEarnedMinor: 700,
        }) as Record<string, unknown>,
      }),
      deps.fakeSession,
    );
  });

  it("handles KWD (3 decimals) and AED (2 decimals) with floor rounding on fractional minor units", async () => {
    const deps = makeMockDeps();
    const svc = createOrderService(deps);

    // 10.500 KWD = 10500 fils @ 5% (500 bps) = 525 fils
    const kwd = await svc.createOrder(
      makeBaseInput({
        currency: "KWD",
        cashbackRateBps: 500,
        grossTotalMinor: 10500,
        walletRedeemedMinor: 0,
        netPaidMinor: 10500,
      }),
    );
    expect(kwd.cashbackEarnedMinor).toBe(525);

    // 3.33 AED = 333 fils @ 5% (500 bps) = 16.65 -> floor to 16 fils
    const aed = await svc.createOrder(
      makeBaseInput({
        currency: "AED",
        cashbackRateBps: 500,
        grossTotalMinor: 333,
        walletRedeemedMinor: 0,
        netPaidMinor: 333,
      }),
    );
    expect(aed.cashbackEarnedMinor).toBe(16);
  });

  it("skips walletLedgerFacade.creditCashback for anonymous orders while persisting order and outbox job", async () => {
    const deps = makeMockDeps();
    const svc = createOrderService(deps);

    const result = await svc.createOrder(makeBaseInput({ customerPhone: null }));

    expect(result.customerPhone).toBeNull();
    expect(result.cashbackEarnedMinor).toBe(0);
    expect(result.walletBalance).toBeNull();
    expect(deps.spies.creditCashbackMock).not.toHaveBeenCalled();
    expect(deps.spies.createOrderMock).toHaveBeenCalledTimes(1);
    expect(deps.spies.enqueueMock).toHaveBeenCalledTimes(1);
  });

  it("skips walletLedgerFacade.creditCashback when netPaidMinor === 0 or cashbackRateBps === 0", async () => {
    const deps = makeMockDeps();
    const svc = createOrderService(deps);

    const zeroNet = await svc.createOrder(
      makeBaseInput({
        grossTotalMinor: 5000,
        walletRedeemedMinor: 5000,
        netPaidMinor: 0,
      }),
    );
    expect(zeroNet.cashbackEarnedMinor).toBe(0);
    expect(zeroNet.walletBalance).toBeNull();

    const zeroRate = await svc.createOrder(makeBaseInput({ cashbackRateBps: 0 }));
    expect(zeroRate.cashbackEarnedMinor).toBe(0);
    expect(zeroRate.walletBalance).toBeNull();

    expect(deps.spies.creditCashbackMock).not.toHaveBeenCalled();
  });

  it("throws 404 Not Found when externalBranchId is unknown or inactive", async () => {
    const deps = makeMockDeps();
    deps.spies.findActiveBranchMock.mockResolvedValueOnce(null);
    const svc = createOrderService(deps);

    await expect(svc.createOrder(makeBaseInput())).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(deps.spies.runTransactionSpy).not.toHaveBeenCalled();
  });

  it("maps MongoDB E11000 duplicate key error on order creation to 409 Conflict", async () => {
    const deps = makeMockDeps();
    const dupErr = Object.assign(new Error("E11000 duplicate key error"), { code: 11000 });
    deps.spies.createOrderMock.mockRejectedValueOnce(dupErr);
    const svc = createOrderService(deps);

    await expect(svc.createOrder(makeBaseInput())).rejects.toSatisfy(
      (err: unknown) => err instanceof AppError && err.statusCode === 409,
    );
    expect(deps.spies.creditCashbackMock).not.toHaveBeenCalled();
    expect(deps.spies.enqueueMock).not.toHaveBeenCalled();
  });

  it("does not misclassify E11000 from walletLedger.creditCashback as a duplicate order 409", async () => {
    const deps = makeMockDeps();
    const walletDupErr = Object.assign(new Error("E11000 wallet duplicate"), { code: 11000 });
    deps.spies.creditCashbackMock.mockRejectedValueOnce(walletDupErr);
    const svc = createOrderService(deps);

    await expect(svc.createOrder(makeBaseInput())).rejects.toBe(walletDupErr);
  });
});
