import assert from "node:assert/strict";
import { test } from "node:test";
import { renderComponent, jsonResponse } from "./ui-harness.js";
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

test("the checkout UI sends its displayed quote and refreshes stale quote data", async (t) => {
  let menuReads = 0, settingsReads = 0, submitted;
  const app = await renderComponent("App.jsx", {
    crypto: { randomUUID: () => "quote-attempt" },
    window: { location: { href: "https://king.example/?continue=checkout" } },
    localStorage: { getItem: (key) => key === "street-food-menu-cart" ? '{"vada":1}' : null, setItem() {} },
    fetch: async (path, options = {}) => {
      if (path === "/api/orders" && options.method === "POST") {
        submitted = JSON.parse(options.body);
        return jsonResponse({ code: "QUOTE_CHANGED", quote: { totalPaise: 3500 } }, 409);
      }
      if (path === "/api/menu") return jsonResponse({ items: [{ id: "vada", category: "vadapav", name: "Vada", description: "Fresh", price: ++menuReads === 1 ? 25 : 35 }] });
      if (path === "/api/store") { settingsReads++; return jsonResponse({ settings: { isOpen: true, customerOrderingEnabled: false, deliveryFee: 0, taxRateBps: 0 } }); }
      return jsonResponse(path === "/api/session" ? { authenticated: true, customer: { phone: "9876543210" } } : { addresses: [] });
    },
  });
  t.after(() => app.dispose()); await app.flush();
  app.all((node) => node.type === "input" && node.props.value === "parcel")[0].props.onChange({ target: { value: "parcel" } }); app.render();
  await app.all((node) => node.type === "form")[0].props.onSubmit({ preventDefault() {}, currentTarget: { reportValidity: () => true } }); await app.flush();
  assert.equal(submitted.expectedTotalPaise, 2500);
  assert.equal(menuReads, 2);
  assert.equal(settingsReads, 2);
  assert.match(app.text(), /Your bag now totals ₹35/);
  assert.equal(app.all((node) => node.props["aria-labelledby"] === "receipt-title").length, 0);
});
