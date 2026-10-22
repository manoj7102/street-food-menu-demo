import assert from "node:assert/strict";
import test from "node:test";

import {
  buildCheckoutRequest,
  customerOrderMode,
  displayedOrderStatus,
  printableReceipt,
  refreshAfterOrderModeChange,
} from "../src/customer-ordering-mode.js";

const items = [
  { id: "garlic-vadapav", name: "Garlic Vadapav", price: 25 },
  { id: "tea", name: "Tea", price: 15 },
];

test("customer ordering defaults to delivery and includes the saved address", () => {
  assert.equal(customerOrderMode({}), "delivery");
  assert.deepEqual(buildCheckoutRequest({
    settings: { customerOrderingEnabled: true },
    customerName: "  Manoj  ",
    addressId: "home-address",
    cart: { "garlic-vadapav": 2, tea: 0 },
    menu: items,
  }), {
    orderMode: "delivery",
    customerName: "Manoj",
    addressId: "home-address",
    items: [{ id: "garlic-vadapav", quantity: 2 }],
  });
});

test("disabled customer ordering creates a printable request without delivery details", () => {
  assert.equal(customerOrderMode({ customerOrderingEnabled: false }), "print");
  assert.deepEqual(buildCheckoutRequest({
    settings: { customerOrderingEnabled: false },
    fulfillmentType: "parcel",
    customerName: "Ignored customer",
    addressId: "ignored-address",
    cart: { "garlic-vadapav": 1, tea: 3 },
    menu: items,
  }), {
    orderMode: "print",
    fulfillmentType: "parcel",
    items: [
      { id: "garlic-vadapav", quantity: 1 },
      { id: "tea", quantity: 3 },
    ],
  });
});

test("print checkout rejects a missing or unsupported fulfillment choice", () => {
  const checkout = {
    settings: { customerOrderingEnabled: false },
    cart: { tea: 1 },
    menu: items,
  };

  assert.throws(() => buildCheckoutRequest(checkout), /Choose Parcel or Dine-in/);
  assert.throws(() => buildCheckoutRequest({ ...checkout, fulfillmentType: "pickup" }), /Choose Parcel or Dine-in/);
});

test("printable receipt uses the server-saved order snapshot", () => {
  const receipt = printableReceipt({
    orderNumber: "KV-1024",
    createdAt: "2026-10-22T12:00:00.000Z",
    items: [
      { id: "garlic-vadapav", name: "Garlic Vadapav", quantity: 2, lineTotalPaise: 5000 },
      { id: "tea", name: "Tea", quantity: 1, lineTotalPaise: 1500 },
    ],
    subtotalPaise: 6500,
    taxPaise: 0,
    deliveryFeePaise: 0,
    totalPaise: 6500,
    paymentMethod: "Print order",
    fulfillmentType: "dine-in",
  });

  assert.equal(receipt.orderNumber, "KV-1024");
  assert.equal(receipt.totalPaise, 6500);
  assert.equal(receipt.paymentMethod, "Print order");
  assert.equal(receipt.fulfillmentType, "dine-in");
  assert.equal(receipt.fulfillmentLabel, "Dine-in / Eat here");
  assert.deepEqual(receipt.items.map(({ name, quantity, lineTotalPaise }) => ({ name, quantity, lineTotalPaise })), [
    { name: "Garlic Vadapav", quantity: 2, lineTotalPaise: 5000 },
    { name: "Tea", quantity: 1, lineTotalPaise: 1500 },
  ]);
});

test("printed orders are presented as saved receipts instead of delivery jobs", () => {
  assert.equal(displayedOrderStatus({ orderMode: "print", status: "Order Received" }), "Saved for print");
  assert.equal(displayedOrderStatus({ orderMode: "delivery", status: "Preparing" }), "Preparing");
});

test("a checkout mode mismatch refreshes the admin-controlled setting", async () => {
  let refreshes = 0;
  const message = await refreshAfterOrderModeChange({
    code: "ORDER_MODE_CHANGED",
    error: "Customer ordering is disabled. Save and print this order instead.",
  }, {
    reloadStoreSettings: async () => { refreshes += 1; },
  });

  assert.equal(refreshes, 1);
  assert.equal(message, "Ordering options changed. Review your order, then continue again.");
  assert.equal(await refreshAfterOrderModeChange({ code: "OTHER" }, {
    reloadStoreSettings: async () => { refreshes += 1; },
  }), null);
  assert.equal(refreshes, 1);
});
