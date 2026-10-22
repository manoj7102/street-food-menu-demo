import assert from "node:assert/strict";
import { test } from "node:test";
import { createCheckoutAttemptTracker, withCheckoutIdempotency } from "../src/checkout-idempotency.js";

function createStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

function createGenerator() {
  let sequence = 0;
  return () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
}

const originalCheckout = {
  customerName: "Manoj Kumar Bajiya",
  addressId: "home-address",
  items: [
    { id: "tea", quantity: 2 },
    { id: "vada", quantity: 1 },
  ],
};

test("an unchanged checkout reuses its idempotency key across retries and reloads", () => {
  const storage = createStorage();
  const generateKey = createGenerator();
  const firstPage = createCheckoutAttemptTracker({ storage, generateKey });

  const firstKey = firstPage.keyFor(originalCheckout);
  const retryKey = firstPage.keyFor({
    ...originalCheckout,
    items: [...originalCheckout.items].reverse(),
  });
  const reloadedPage = createCheckoutAttemptTracker({ storage, generateKey });

  assert.equal(retryKey, firstKey);
  assert.equal(reloadedPage.keyFor(originalCheckout), firstKey);
});

test("a delivery checkout created before fulfillment choices keeps its retry key", () => {
  const storage = createStorage();
  const legacyKey = "00000000-0000-4000-8000-000000000099";
  storage.setItem("street-food-menu-checkout-attempt", JSON.stringify({
    version: 1,
    key: legacyKey,
    fingerprint: "a4b259749f4861cc",
  }));
  const tracker = createCheckoutAttemptTracker({ storage, generateKey: createGenerator() });

  assert.equal(tracker.keyFor(originalCheckout), legacyKey);
});

test("an order request includes the checkout attempt key", () => {
  const tracker = createCheckoutAttemptTracker({ storage: createStorage(), generateKey: createGenerator() });
  const request = withCheckoutIdempotency(originalCheckout, tracker);

  assert.deepEqual(request, {
    ...originalCheckout,
    idempotencyKey: "00000000-0000-4000-8000-000000000001",
  });
});

test("material checkout changes rotate the idempotency key", () => {
  const tracker = createCheckoutAttemptTracker({ storage: createStorage(), generateKey: createGenerator() });
  const originalKey = tracker.keyFor(originalCheckout);
  const cartChangedKey = tracker.keyFor({
    ...originalCheckout,
    items: [{ id: "vada", quantity: 2 }],
  });
  const addressChangedKey = tracker.keyFor({
    ...originalCheckout,
    addressId: "work-address",
    items: [{ id: "vada", quantity: 2 }],
  });
  const nameChangedKey = tracker.keyFor({
    ...originalCheckout,
    customerName: "Manoj Bajiya",
    addressId: "work-address",
    items: [{ id: "vada", quantity: 2 }],
  });

  assert.notEqual(cartChangedKey, originalKey);
  assert.notEqual(addressChangedKey, cartChangedKey);
  assert.notEqual(nameChangedKey, addressChangedKey);
});

test("switching between delivery and print orders rotates the idempotency key", () => {
  const tracker = createCheckoutAttemptTracker({ storage: createStorage(), generateKey: createGenerator() });
  const deliveryKey = tracker.keyFor({ ...originalCheckout, orderMode: "delivery" });
  const printKey = tracker.keyFor({ ...originalCheckout, orderMode: "print" });

  assert.notEqual(printKey, deliveryKey);
  assert.equal(tracker.keyFor({ ...originalCheckout, orderMode: "print", items: [...originalCheckout.items].reverse() }), printKey);
});

test("changing a print order's fulfillment choice rotates the idempotency key", () => {
  const tracker = createCheckoutAttemptTracker({ storage: createStorage(), generateKey: createGenerator() });
  const parcelKey = tracker.keyFor({ ...originalCheckout, orderMode: "print", fulfillmentType: "parcel" });
  const dineInKey = tracker.keyFor({ ...originalCheckout, orderMode: "print", fulfillmentType: "dine-in" });

  assert.notEqual(dineInKey, parcelKey);
  assert.equal(tracker.keyFor({ ...originalCheckout, orderMode: "print", fulfillmentType: "dine-in" }), dineInKey);
});

test("a successful order clears only the matching attempt", () => {
  const storage = createStorage();
  const tracker = createCheckoutAttemptTracker({ storage, generateKey: createGenerator() });
  const completedKey = tracker.keyFor(originalCheckout);

  tracker.clear(completedKey);
  const nextKey = tracker.keyFor(originalCheckout);
  assert.notEqual(nextKey, completedKey);

  tracker.clear(completedKey);
  assert.equal(tracker.keyFor(originalCheckout), nextKey);
});

test("the tracker still reuses a key when browser storage is unavailable", () => {
  const unavailableStorage = {
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
    removeItem() { throw new Error("blocked"); },
  };
  const tracker = createCheckoutAttemptTracker({ storage: unavailableStorage, generateKey: createGenerator() });

  assert.equal(tracker.keyFor(originalCheckout), tracker.keyFor(originalCheckout));
});
