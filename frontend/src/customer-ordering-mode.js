export function customerOrderMode(settings = {}) {
  return settings.customerOrderingEnabled === false ? "print" : "delivery";
}

const PRINT_FULFILLMENT_LABELS = Object.freeze({
  parcel: "Parcel",
  "dine-in": "Dine-in / Eat here",
});

export function printFulfillmentLabel(value) {
  return PRINT_FULFILLMENT_LABELS[value] || "";
}

export function buildCheckoutRequest({ settings, fulfillmentType, customerName, addressId, cart = {}, menu = [] } = {}) {
  const orderMode = customerOrderMode(settings);
  const items = menu
    .filter((item) => Number.isInteger(cart[item.id]) && cart[item.id] > 0)
    .map((item) => ({ id: item.id, quantity: cart[item.id] }));

  if (orderMode === "print") {
    if (!printFulfillmentLabel(fulfillmentType)) {
      throw new TypeError("Choose Parcel or Dine-in / Eat here before saving this order.");
    }
    return { orderMode, fulfillmentType, items };
  }
  return {
    orderMode,
    customerName: String(customerName || "").trim(),
    addressId: String(addressId || ""),
    items,
  };
}

export function printableReceipt(order = {}) {
  const fulfillmentType = String(order.fulfillmentType || "");
  return {
    orderNumber: String(order.orderNumber || ""),
    createdAt: order.createdAt || new Date().toISOString(),
    items: Array.isArray(order.items)
      ? order.items.map((item) => ({
        id: String(item.id || ""),
        name: String(item.name || "Item"),
        quantity: Number(item.quantity) || 0,
        lineTotalPaise: Number(item.lineTotalPaise) || 0,
      }))
      : [],
    subtotalPaise: Number(order.subtotalPaise) || 0,
    taxPaise: Number(order.taxPaise) || 0,
    deliveryFeePaise: Number(order.deliveryFeePaise) || 0,
    totalPaise: Number(order.totalPaise) || 0,
    paymentMethod: String(order.paymentMethod || "Print order"),
    fulfillmentType,
    fulfillmentLabel: printFulfillmentLabel(fulfillmentType) || "Not specified",
  };
}

export function displayedOrderStatus(order = {}) {
  return order.orderMode === "print" ? "Saved for print" : String(order.status || "");
}

export async function refreshAfterOrderModeChange(result, { reloadStoreSettings } = {}) {
  if (result?.code !== "ORDER_MODE_CHANGED") return null;
  await reloadStoreSettings();
  return "Ordering options changed. Review your order, then continue again.";
}
