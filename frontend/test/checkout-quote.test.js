import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  calculateCheckoutQuote,
  refreshAfterQuoteChange,
  withExpectedTotal,
} from "../src/checkout-quote.js";

test("displayed checkout totals use the same integer-paise rounding as the server", () => {
  const quote = calculateCheckoutQuote(33.33, { deliveryFee: 12.34, taxRateBps: 500 });

  assert.deepEqual(quote, {
    subtotalPaise: 3333,
    deliveryFeePaise: 1234,
    taxPaise: 167,
    totalPaise: 4734,
  });
  assert.deepEqual(withExpectedTotal({ items: [{ id: "tea", quantity: 1 }] }, quote), {
    items: [{ id: "tea", quantity: 1 }],
    expectedTotalPaise: 4734,
  });
});

test("print orders do not include a delivery fee", () => {
  assert.deepEqual(calculateCheckoutQuote(100, {
    customerOrderingEnabled: false,
    deliveryFee: 25,
    taxRateBps: 500,
  }), {
    subtotalPaise: 10000,
    deliveryFeePaise: 0,
    taxPaise: 500,
    totalPaise: 10500,
  });
});

test("quote-change handling refreshes menu and store settings and gives a clear retry message", async () => {
  const calls = [];
  const message = await refreshAfterQuoteChange({
    code: "QUOTE_CHANGED",
    quote: { subtotalPaise: 3333, deliveryFeePaise: 1234, taxPaise: 167, totalPaise: 4734 },
  }, {
    reloadMenu: async () => { calls.push("menu"); },
    reloadStoreSettings: async () => { calls.push("settings"); },
  });

  assert.deepEqual(calls.sort(), ["menu", "settings"]);
  assert.equal(message, "Prices or delivery charges changed. Your bag now totals ₹47.34. Review it and place the order again.");
});

test("ordinary checkout errors do not trigger a quote refresh", async () => {
  let calls = 0;
  const message = await refreshAfterQuoteChange({ error: "Store closed" }, {
    reloadMenu: async () => { calls += 1; },
    reloadStoreSettings: async () => { calls += 1; },
  });

  assert.equal(message, null);
  assert.equal(calls, 0);
});

test("the checkout UI sends its displayed quote and refreshes stale quote data", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");

  assert.match(source, /withExpectedTotal\(/);
  assert.match(source, /refreshAfterQuoteChange\(/);
  assert.match(source, /reloadMenu:\s*reloadCheckoutMenu/);
  assert.match(source, /reloadStoreSettings:\s*reloadCheckoutSettings/);
});
