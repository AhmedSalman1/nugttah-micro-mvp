import type { ClientSession, Types } from "mongoose";
import { withTransactionRetry } from "../../platform/database/transaction.helper.js";
import { AppError } from "../../platform/errors/app-error.js";
import { updateCorrelationContext } from "../../platform/logging/logger.js";
import {
  calculateCashbackMinor,
  type SupportedCurrency,
} from "../../platform/money/minor-units.js";
import { outboxRepository as defaultOutboxRepository } from "../../platform/outbox/outbox.repository.js";
import { tenantRepository as defaultTenantRepository } from "../../platform/tenant/tenant.repository.js";
import {
  walletLedgerFacade as defaultWalletLedgerFacade,
  type CreditCashbackInput,
  type CreditCashbackResult,
} from "../wallet-ledger/index.js";
import type { OrderDocument, OrderItemSnapshot, OrderStatus } from "./order.model.js";
import {
  orderRepository as defaultOrderRepository,
  type AggregateOrdersForWiserQuery,
  type OrderRepository,
  type WiserOrderBranchAggregationRecord,
  type WiserOrderItemStatRecord,
  type WiserOrdersAggregationRecord,
  type WiserOrderTotalsAggregationRecord,
} from "./order.repository.js";

export const ORDER_CREATED_OUTBOX_TYPE = "order.created" as const;

export type OrderLineItemSnapshot = OrderItemSnapshot;

export interface OrderWalletBalanceSnapshot {
  currentBalanceMinor: number;
  heldBalanceMinor: number;
  availableBalanceMinor: number;
}

export interface OrderCreateInput {
  merchantId: string;
  currency: SupportedCurrency;
  cashbackRateBps: number;
  externalOrderId: string;
  externalBranchId: string;
  customerPhone: string | null;
  items: OrderLineItemSnapshot[];
  grossTotalMinor: number;
  discountMinor: number;
  walletRedeemedMinor: number;
  netPaidMinor: number;
  completedAt?: Date;
}

export interface OrderCreateResult {
  orderId: string;
  branchId: string;
  externalOrderId: string;
  externalBranchId: string;
  customerPhone: string | null;
  currency: SupportedCurrency;
  grossTotalMinor: number;
  discountMinor: number;
  walletRedeemedMinor: number;
  netPaidMinor: number;
  cashbackEarnedMinor: number;
  walletBalance: OrderWalletBalanceSnapshot | null;
  status: OrderStatus;
  completedAt: Date;
}

export interface OrderRecordDto {
  orderId: string;
  merchantId: string;
  branchId: string;
  externalOrderId: string;
  customerPhone: string | null;
  items: OrderLineItemSnapshot[];
  grossTotalMinor: number;
  discountMinor: number;
  walletRedeemedMinor: number;
  netPaidMinor: number;
  cashbackEarnedMinor: number;
  currency: SupportedCurrency;
  status: OrderStatus;
  completedAt: Date;
  createdAt: Date;
}

export interface ReadOrdersByDateRangeInput {
  merchantId: Types.ObjectId | string;
  startUtc: Date;
  endUtc: Date;
  branchId?: Types.ObjectId | string;
}

export interface UpdateOrderStatusInput {
  merchantId: Types.ObjectId | string;
  externalOrderId: string;
  status: "voided" | "refunded";
}

export interface OrderServiceDeps {
  orderRepo?: OrderRepository;
  tenantRepo?: Pick<typeof defaultTenantRepository, "findActiveBranchByExternalId">;
  walletLedger?: {
    creditCashback(
      input: CreditCashbackInput,
      session: ClientSession,
    ): Promise<CreditCashbackResult>;
  };
  outboxRepo?: Pick<typeof defaultOutboxRepository, "enqueue">;
  runTransaction?: typeof withTransactionRetry;
}

export type AggregateOrdersForWiserInput = AggregateOrdersForWiserQuery;
export type WiserOrderItemStatDto = WiserOrderItemStatRecord;
export type WiserOrderBranchAggregationDto = WiserOrderBranchAggregationRecord;
export type WiserOrderTotalsAggregationDto = WiserOrderTotalsAggregationRecord;
export type WiserOrdersAggregationResult = WiserOrdersAggregationRecord;

export interface OrderService {
  createOrder(input: OrderCreateInput): Promise<OrderCreateResult>;
  readOrdersByDateRange(
    input: ReadOrdersByDateRangeInput,
    session?: ClientSession,
  ): Promise<OrderRecordDto[]>;
  aggregateOrdersForWiser(
    input: AggregateOrdersForWiserInput,
    session?: ClientSession,
  ): Promise<WiserOrdersAggregationResult>;
  updateOrderStatus(
    input: UpdateOrderStatusInput,
    session?: ClientSession,
  ): Promise<OrderRecordDto>;
}

function isDuplicateKeyError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const candidate = err as { code?: unknown };
  return candidate.code === 11000;
}

function toOrderRecordDto(doc: OrderDocument): OrderRecordDto {
  return {
    orderId: doc._id.toString(),
    merchantId: doc.merchantId.toString(),
    branchId: doc.branchId.toString(),
    externalOrderId: doc.externalOrderId,
    customerPhone: doc.customerPhone,
    items: doc.items.map((item) => ({
      externalItemId: item.externalItemId,
      name: { en: item.name.en, ar: item.name.ar },
      unitPriceMinor: item.unitPriceMinor,
      quantity: item.quantity,
      lineTotalMinor: item.lineTotalMinor,
    })),
    grossTotalMinor: doc.grossTotalMinor,
    discountMinor: doc.discountMinor,
    walletRedeemedMinor: doc.walletRedeemedMinor,
    netPaidMinor: doc.netPaidMinor,
    cashbackEarnedMinor: doc.cashbackEarnedMinor,
    currency: doc.currency,
    status: doc.status,
    completedAt: doc.completedAt,
    createdAt: doc.createdAt,
  };
}

function assertValidMonetaryInvariants(input: OrderCreateInput): void {
  const fields = [
    input.grossTotalMinor,
    input.discountMinor,
    input.walletRedeemedMinor,
    input.netPaidMinor,
  ];
  if (fields.some((val) => !Number.isSafeInteger(val) || val < 0)) {
    throw AppError.badRequest({
      en: "Order monetary amounts must be non-negative integers in minor units",
      ar: "يجب أن تكون المبالغ المالية للطلب أرقاماً صحيحة غير سالبة بالوحدات الفرعية",
    });
  }

  if (input.discountMinor + input.walletRedeemedMinor > input.grossTotalMinor) {
    throw AppError.badRequest({
      en: "Sum of discount and walletRedeemed cannot exceed grossTotal",
      ar: "لا يمكن أن يتجاوز مجموع الخصم والرصيد المستبدل من المحفظة إجمالي الطلب",
    });
  }

  const expectedNetPaid = input.grossTotalMinor - input.discountMinor - input.walletRedeemedMinor;
  if (input.netPaidMinor !== expectedNetPaid) {
    throw AppError.badRequest({
      en: "netPaid does not match grossTotal - discount - walletRedeemed",
      ar: "صافي المبلغ المدفوع لا يطابق الإجمالي مطروحاً منه الخصم والرصيد المستبدل من المحفظة",
    });
  }
}

export function createOrderService(deps: OrderServiceDeps = {}): OrderService {
  const orderRepo = deps.orderRepo ?? defaultOrderRepository;
  const tenantRepo = deps.tenantRepo ?? defaultTenantRepository;
  const walletLedger = deps.walletLedger ?? defaultWalletLedgerFacade;
  const outboxRepo = deps.outboxRepo ?? defaultOutboxRepository;
  const runTransaction = deps.runTransaction ?? withTransactionRetry;

  return {
    async createOrder(input: OrderCreateInput): Promise<OrderCreateResult> {
      assertValidMonetaryInvariants(input);

      const branch = await tenantRepo.findActiveBranchByExternalId(
        input.merchantId,
        input.externalBranchId,
      );
      if (!branch) {
        throw AppError.notFound({
          en: "Branch not found or inactive for this merchant",
          ar: "الفرع غير موجود أو غير نشط لهذا التاجر",
        });
      }

      const branchId = branch._id.toString();
      updateCorrelationContext({ branchId });

      const completedAt = input.completedAt ?? new Date();
      const cashbackEarnedMinor =
        input.customerPhone !== null
          ? calculateCashbackMinor(input.netPaidMinor, input.cashbackRateBps)
          : 0;

      return runTransaction(async (session) => {
        let order: OrderDocument;
        try {
          order = await orderRepo.createOrder(
            {
              merchantId: input.merchantId,
              branchId: branch._id,
              externalOrderId: input.externalOrderId,
              customerPhone: input.customerPhone,
              items: input.items,
              grossTotalMinor: input.grossTotalMinor,
              discountMinor: input.discountMinor,
              walletRedeemedMinor: input.walletRedeemedMinor,
              netPaidMinor: input.netPaidMinor,
              cashbackEarnedMinor,
              currency: input.currency,
              status: "closed",
              completedAt,
            },
            session,
          );
        } catch (err: unknown) {
          if (isDuplicateKeyError(err)) {
            throw AppError.conflict({
              en: "Order with this externalOrderId has already been recorded",
              ar: "تم تسجيل طلب مسبقاً بنفس رقم الطلب الخارجي",
            });
          }
          throw err;
        }

        let walletBalance: OrderWalletBalanceSnapshot | null = null;

        if (input.customerPhone !== null && cashbackEarnedMinor > 0) {
          const creditResult = await walletLedger.creditCashback(
            {
              merchantId: input.merchantId,
              customerPhone: input.customerPhone,
              currency: input.currency,
              amountMinor: cashbackEarnedMinor,
              referenceId: order._id.toString(),
              reason: "POS order cashback earn",
            },
            session,
          );

          walletBalance = {
            currentBalanceMinor: creditResult.currentBalanceMinor,
            heldBalanceMinor: creditResult.heldBalanceMinor,
            availableBalanceMinor: creditResult.availableBalanceMinor,
          };
        }

        await outboxRepo.enqueue(
          {
            merchantId: input.merchantId,
            type: ORDER_CREATED_OUTBOX_TYPE,
            payload: {
              orderId: order._id.toString(),
              externalOrderId: order.externalOrderId,
              branchId,
              customerPhone: order.customerPhone,
              grossTotalMinor: order.grossTotalMinor,
              netPaidMinor: order.netPaidMinor,
              cashbackEarnedMinor: order.cashbackEarnedMinor,
              currency: order.currency,
              completedAt: order.completedAt.toISOString(),
            },
            correlationContext: {
              branchId,
            },
          },
          session,
        );

        return {
          orderId: order._id.toString(),
          branchId,
          externalOrderId: order.externalOrderId,
          externalBranchId: input.externalBranchId,
          customerPhone: order.customerPhone,
          currency: order.currency,
          grossTotalMinor: order.grossTotalMinor,
          discountMinor: order.discountMinor,
          walletRedeemedMinor: order.walletRedeemedMinor,
          netPaidMinor: order.netPaidMinor,
          cashbackEarnedMinor: order.cashbackEarnedMinor,
          walletBalance,
          status: order.status,
          completedAt: order.completedAt,
        };
      });
    },

    async readOrdersByDateRange(
      input: ReadOrdersByDateRangeInput,
      session?: ClientSession,
    ): Promise<OrderRecordDto[]> {
      const docs = await orderRepo.findByDateRange(
        {
          merchantId: input.merchantId,
          startUtc: input.startUtc,
          endUtc: input.endUtc,
          branchId: input.branchId,
        },
        session,
      );

      return docs.map(toOrderRecordDto);
    },

    async aggregateOrdersForWiser(
      input: AggregateOrdersForWiserInput,
      session?: ClientSession,
    ): Promise<WiserOrdersAggregationResult> {
      return orderRepo.aggregateForWiser(
        {
          merchantId: input.merchantId,
          startUtc: input.startUtc,
          endUtc: input.endUtc,
          branchId: input.branchId,
        },
        session,
      );
    },

    async updateOrderStatus(
      input: UpdateOrderStatusInput,
      session?: ClientSession,
    ): Promise<OrderRecordDto> {
      const updated = await orderRepo.updateStatusByExternalOrderId(
        input.merchantId,
        input.externalOrderId,
        "closed",
        input.status,
        session,
      );

      if (!updated) {
        const existing = await orderRepo.findByExternalOrderId(
          input.merchantId,
          input.externalOrderId,
          session,
        );
        if (!existing) {
          throw AppError.notFound({
            en: "Order not found for this merchant",
            ar: "الطلب غير موجود لهذا التاجر",
          });
        }
        throw AppError.conflict({
          en: `Order cannot transition from status "${existing.status}" to "${input.status}"`,
          ar: `لا يمكن تغيير حالة الطلب من "${existing.status}" إلى "${input.status}"`,
        });
      }

      return toOrderRecordDto(updated);
    },
  };
}

export const orderService: OrderService = createOrderService();
