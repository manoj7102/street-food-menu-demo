import assert from "node:assert/strict";
import test from "node:test";
import * as adminOrders from "../src/admin-orders.js";

const { adminOrderStatusLabel, canAdminCancelOrder, countNewDeliveryOrders, nextOrderStatus } = adminOrders;

test("admin only advances orders that are in the delivery workflow", () => {
  assert.equal(nextOrderStatus("Order Received"), "Preparing");
  assert.equal(nextOrderStatus("Preparing"), "Out for Delivery");
  assert.equal(nextOrderStatus("Out for Delivery"), "Delivered");
  assert.equal(nextOrderStatus("Delivered"), null);
  assert.equal(nextOrderStatus("Cancelled"), null);
  assert.equal(nextOrderStatus("unknown"), null);
  assert.equal(nextOrderStatus("Order Received", "print"), null);
});

test("admin can cancel only active, undelivered orders", () => {
  assert.equal(canAdminCancelOrder("Order Received"), true);
  assert.equal(canAdminCancelOrder("Preparing"), true);
  assert.equal(canAdminCancelOrder("Out for Delivery"), true);
  assert.equal(canAdminCancelOrder("Delivered"), false);
  assert.equal(canAdminCancelOrder("Cancelled"), false);
  assert.equal(canAdminCancelOrder("Order Received", "print"), false);
});

test("print orders have a clear saved status instead of a delivery status", () => {
  assert.equal(adminOrderStatusLabel({ orderMode: "print", status: "Order Received" }), "Saved for print");
  assert.equal(adminOrderStatusLabel({ orderMode: "delivery", status: "Preparing" }), "Preparing");
  assert.equal(adminOrderStatusLabel({ status: "Delivered" }), "Delivered");
});

test("admin order cards identify how each saved print order is fulfilled", () => {
  assert.equal(adminOrders.adminOrderCustomerLabel({ orderMode: "print", fulfillmentType: "parcel" }), "Printed order · Parcel");
  assert.equal(adminOrders.adminOrderCustomerLabel({ orderMode: "print", fulfillmentType: "dine-in" }), "Printed order · Dine-in / Eat here");
  assert.equal(adminOrders.adminOrderCustomerLabel({ orderMode: "print" }), "Printed order · Fulfillment not specified");
  assert.equal(adminOrders.adminOrderCustomerLabel({ orderMode: "delivery", customerName: "Manoj" }), "Manoj");
});

test("admin new-order count excludes saved print records", () => {
  const orders = [
    { orderMode: "delivery", status: "Order Received" },
    { status: "Order Received" },
    { orderMode: "print", status: "Order Received" },
    { orderMode: "delivery", status: "Preparing" },
  ];

  assert.equal(countNewDeliveryOrders(orders), 2);
  assert.equal(countNewDeliveryOrders(), 0);
  assert.equal(countNewDeliveryOrders(null), 0);
});
