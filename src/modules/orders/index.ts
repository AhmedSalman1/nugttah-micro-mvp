import type { ClientSession } from "mongoose";
import type { OrderStatus } from "./order.model.js";
import { createOrdersRouter, type CreateOrdersRouterOptions } from "./order.routes.js";
import {
  ORDER_CREATED_OUTBOX_TYPE,
  orderService,
  type AggregateOrdersForWiserInput,
  type OrderCreateResult,
  type OrderLineItemSnapshot,
  type OrderRecordDto,
  type OrderWalletBalanceSnapshot,
  type ReadOrdersByDateRangeInput,
  type UpdateOrderStatusInput,
  type WiserOrderBranchAggregationDto,
  type WiserOrderItemStatDto,
  type WiserOrdersAggregationResult,
  type WiserOrderTotalsAggregationDto,
} from "./order.service.js";

/**
 * Public facade for downstream domain modules (`wiser-analytics` in T006/T007 and
 * `reconciliation` in T008) to read orders, run read-only Wiser aggregations, and apply
 * reconciliation-approved status transitions without deep imports (architecture.md §3.3).
 */
export const ordersFacade = {
  readOrdersByDateRange(
    input: ReadOrdersByDateRangeInput,
    session?: ClientSession,
  ): Promise<OrderRecordDto[]> {
    return orderService.readOrdersByDateRange(input, session);
  },

  aggregateOrdersForWiser(
    input: AggregateOrdersForWiserInput,
    session?: ClientSession,
  ): Promise<WiserOrdersAggregationResult> {
    return orderService.aggregateOrdersForWiser(input, session);
  },

  updateOrderStatus(
    input: UpdateOrderStatusInput,
    session?: ClientSession,
  ): Promise<OrderRecordDto> {
    return orderService.updateOrderStatus(input, session);
  },
};

export {
  createOrdersRouter,
  ORDER_CREATED_OUTBOX_TYPE,
  type AggregateOrdersForWiserInput,
  type CreateOrdersRouterOptions,
  type OrderCreateResult,
  type OrderLineItemSnapshot,
  type OrderRecordDto,
  type OrderStatus,
  type OrderWalletBalanceSnapshot,
  type ReadOrdersByDateRangeInput,
  type UpdateOrderStatusInput,
  type WiserOrderBranchAggregationDto,
  type WiserOrderItemStatDto,
  type WiserOrdersAggregationResult,
  type WiserOrderTotalsAggregationDto,
};
