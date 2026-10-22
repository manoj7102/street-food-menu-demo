import { printFulfillmentLabel } from "./customer-ordering-mode.js";

export const ORDER_STATUSES = ["Order Received", "Preparing", "Out for Delivery", "Delivered"];

export function nextOrderStatus(status, orderMode = "delivery") {
  if (orderMode === "print") return null;
  const index = ORDER_STATUSES.indexOf(status);
  return index >= 0 && index < ORDER_STATUSES.length - 1 ? ORDER_STATUSES[index + 1] : null;
}

export function canAdminCancelOrder(status, orderMode = "delivery") {
  if (orderMode === "print") return false;
  return ["Order Received", "Preparing", "Out for Delivery"].includes(status);
}

export function adminOrderStatusLabel(order = {}) {
  return order.orderMode === "print" ? "Saved for print" : String(order.status || "");
}

export function adminOrderCustomerLabel(order = {}) {
  if (order.orderMode !== "print") return String(order.customerName || "");
  const fulfillment = printFulfillmentLabel(order.fulfillmentType) || "Fulfillment not specified";
  return `Printed order · ${fulfillment}`;
}

export function countNewDeliveryOrders(orders = []) {
  if (!Array.isArray(orders)) return 0;
  return orders.filter((order) => order?.orderMode !== "print" && order?.status === "Order Received").length;
}
