import type { ClientSession } from "mongoose";
import type { OrderStatus } from "./order.model.js";
import { createOrdersRouter, type CreateOrdersRouterOptions } from "./order.routes.js";
import {
  ORDER_CREATED_OUTBOX_TYPE,
  orderService,
  type OrderCreateResult,
  type OrderLineItemSnapshot,
  type OrderRecordDto,
  type OrderWalletBalanceSnapshot,
  type ReadOrdersByDateRangeInput,
  type UpdateOrderStatusInput,
} from "./order.service.js";

/**
 * Public facade for downstream domain modules (`wiser-analytics` in T006 and
 * `reconciliation` in T007) to read orders and apply reconciliation-approved status
 * transitions without deep imports (architecture.md §3.3).
 */
export const ordersFacade = {
  readOrdersByDateRange(
    input: ReadOrdersByDateRangeInput,
    session?: ClientSession,
  ): Promise<OrderRecordDto[]> {
    return orderService.readOrdersByDateRange(input, session);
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
  type CreateOrdersRouterOptions,
  type OrderCreateResult,
  type OrderLineItemSnapshot,
  type OrderRecordDto,
  type OrderStatus,
  type OrderWalletBalanceSnapshot,
  type ReadOrdersByDateRangeInput,
  type UpdateOrderStatusInput,
};
