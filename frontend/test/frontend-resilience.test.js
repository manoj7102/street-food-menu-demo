import assert from "node:assert/strict";
import test from "node:test";
import { renderComponent, jsonResponse } from "./ui-harness.js";
import { changeQuantity, normalizeCart } from "../src/cart.js";
import { createCheckoutAttemptTracker } from "../src/checkout-idempotency.js";
import { settingsFormPayload } from "../src/admin-settings.js";
import { cacheStrategyFor } from "../public/pwa-cache-policy.js";

const settings = { revision: 7, isOpen: true, customerOrderingEnabled: true, deliveryFee: 10, minimumOrder: 0, taxRateBps: 0, deliveryPincodes: [] };
const customer = { phone: "9876543210", name: "Customer" };
const product = { id: "vada", name: "Vada", category: "vadapav", description: "Fresh", price: 25 };
const session = { authenticated: true, isAdmin: true, customer };

test("checkout continuation waits for the initial menu before consuming the return URL", async (t) => {
  let finishMenu, consumed = false;
  const url = "https://king.example/index.html?continue=checkout&address=home#menu";
  const app = await renderComponent("App.jsx", {
    window: { location: { href: url }, history: { replaceState() { consumed = true; } } },
    localStorage: { getItem: () => '{"vada":1}', setItem() {} },
    fetch: async (path) => path === "/api/menu" ? new Promise((resolve) => { finishMenu = () => resolve(jsonResponse({ items: [product] })); }) : jsonResponse(path === "/api/session" ? session : path === "/api/store" ? { settings } : { addresses: [{ id: "home", fullName: "At Home", isDefault: true }] }),
  });
  t.after(() => app.dispose());
  await app.flush();
  assert.equal(consumed, false, "pending catalogue must preserve checkout continuation");
  finishMenu(); await app.flush();
  assert.equal(consumed, true);
  assert.equal(app.all((node) => node.props["aria-labelledby"] === "checkout-title").length, 1);
});

test("customer logout keeps the authenticated UI after failed server revocation", async (t) => {
  const app = await renderComponent("App.jsx", { fetch: async (path) => jsonResponse(path === "/api/session" ? session : path === "/api/store" ? { settings } : path === "/api/menu" ? { items: [product] } : { error: "Network unavailable" }, path === "/api/auth/logout" ? 503 : 200) });
  t.after(() => app.dispose()); await app.flush();
  await app.all((node) => node.props["aria-label"] === `Log out ${customer.phone}`)[0].props.onClick(); await app.flush();
  assert.equal(app.all((node) => node.props["aria-label"] === `Log out ${customer.phone}`).length, 1);
  assert.match(app.text(), /could not.*log out|log out.*could not|Network unavailable/i);
});

test("order load failure is visible with retry instead of an empty history", async (t) => {
  const app = await renderComponent("App.jsx", { fetch: async (path) => jsonResponse(path === "/api/session" ? session : path === "/api/store" ? { settings } : path === "/api/menu" ? { items: [product] } : { error: "Order service unavailable" }, path === "/api/orders" ? 503 : 200) });
  t.after(() => app.dispose()); await app.flush();
  app.all((node) => node.type === "button" && node.children.includes("Account"))[0].props.onClick(); await app.flush();
  assert.match(app.text(), /Order service unavailable/);
  assert.doesNotMatch(app.text(), /You have not placed an order yet/);
  assert.ok(app.all((node) => node.type === "button" && node.children.some((value) => typeof value === "string" && /retry/i.test(value))).length);
});

test("address page reports session failures even when no customer has loaded", async (t) => {
  const page = await renderComponent("Addresses.jsx", { fetch: async () => jsonResponse({ error: "Account unavailable" }, 503) });
  t.after(() => page.dispose()); await page.flush();
  assert.match(page.text(), /Account unavailable|account could not be loaded/i);
  assert.ok(page.all((node) => node.type === "button" && node.children.some((value) => typeof value === "string" && /retry/i.test(value))).length);
});

test("checkout idempotency tolerates a throwing browser storage getter", () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new DOMException("Blocked", "SecurityError"); } });
  try {
    let key = 0;
    const tracker = createCheckoutAttemptTracker({ generateKey: () => `key-${++key}` });
    assert.equal(tracker.keyFor({ items: [{ id: "vada", quantity: 1 }] }), "key-1");
    assert.equal(tracker.keyFor({ items: [{ id: "vada", quantity: 1 }] }), "key-1");
    tracker.clear("key-1");
    assert.equal(tracker.keyFor({ items: [{ id: "vada", quantity: 1 }] }), "key-2");
  } finally { if (prior) Object.defineProperty(globalThis, "localStorage", prior); else delete globalThis.localStorage; }
});

test("cart refuses a 31st distinct product while allowing existing quantities and removals", () => {
  const cart = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`p${i}`, 1]));
  assert.deepEqual(changeQuantity(cart, "extra", 1), cart);
  assert.equal(changeQuantity(cart, "p0", 1).p0, 2);
  assert.equal(Object.keys(changeQuantity(cart, "p0", -1)).length, 29);
  const menu = Array.from({ length: 31 }, (_, i) => ({ id: `p${i}` }));
  assert.equal(Object.keys(normalizeCart({ ...cart, p30: 1 }, menu)).length, 30);
});

test("admin settings payload includes its server revision", () => {
  assert.equal(settingsFormPayload(settings).revision, 7);
});

test("offline API caching permits only versioned public menu images", () => {
  const policy = (path) => cacheStrategyFor(new URL(path, "https://king.example"), "https://king.example");
  assert.equal(policy("/api/menu-images/product-id?v=abc123"), "cache-first");
  for (const path of ["/api/menu-images/product-id", "/api/menu-images/product-id?v=", "/api/orders?v=abc", "/api/session", "/api/admin/menu-images/product-id?v=abc"]) assert.equal(policy(path), "network-only", path);
});

test("customer polling refreshes menu and store configuration without overlapping", async (t) => {
  let tick, requests = 0, storeRequests = 0, release;
  let liveSettings = { ...settings, isOpen: false };
  let pending = false;
  const app = await renderComponent("App.jsx", {
    window: { setInterval(callback, delay) { if (delay === 30_000) tick = callback; return 1; } },
    localStorage: { getItem: (key) => key === "street-food-menu-cart" ? '{"vada":1}' : null, setItem() {} },
    fetch: async (path) => {
      if (path === "/api/menu") { requests++; if (pending) await new Promise((resolve) => { release = resolve; }); return jsonResponse({ items: [product] }); }
      if (path === "/api/store") { storeRequests++; return jsonResponse({ settings: liveSettings }); }
      return jsonResponse(path === "/api/session" ? session : { addresses: [] });
    },
  });
  t.after(() => app.dispose()); await app.flush();
  assert.match(app.text(), /closed/i);
  liveSettings = { ...settings, isOpen: true, customerOrderingEnabled: false, deliveryFee: 25, minimumOrder: 90 };
  pending = true;
  tick(); tick(); await app.flush();
  assert.equal(requests, 2);
  assert.equal(storeRequests, 2, "the same refresh cycle must fetch public store settings");
  release(); await app.flush();
  assert.doesNotMatch(app.text(), /Store closed/i);
  assert.match(app.text(), /print/i);
});

test("admin SSE events and reconnect preserve an unsaved settings draft", async (t) => {
  let stream, settingsReads = 0, orderReads = 0;
  class EventSource {
    constructor() { stream = this; this.listeners = {}; }
    addEventListener(type, fn) { this.listeners[type] = fn; }
    close() {}
  }
  const app = await renderComponent("Admin.jsx", { EventSource, fetch: async (path) => {
    if (path === "/api/admin/settings") { settingsReads++; return jsonResponse({ settings }); }
    if (path === "/api/admin/orders") { orderReads++; return jsonResponse({ orders: [] }); }
    return jsonResponse(path === "/api/session" ? session : { items: [] });
  } });
  t.after(() => app.dispose()); await app.flush();
  app.all((node) => node.type === "button" && node.children.includes("Delivery settings"))[0].props.onClick(); app.render();
  const feeInput = () => app.all((node) => node.type === "input" && node.props.max === "5000")[0];
  feeInput().props.onChange({ target: { value: "37" } }); app.render();
  stream.onopen(); stream.listeners["order.created"]({ data: JSON.stringify({ type: "order.created", order: { orderNumber: "KV1" } }) }); await app.flush();
  assert.equal(feeInput().props.value, "37", "order events cannot overwrite edited settings");
  assert.equal(settingsReads, 1);
  assert.ok(orderReads >= 2);
  assert.match(app.text(), /unsaved/i);
});

test("settings CAS conflict reloads latest revision and asks the administrator to review", async (t) => {
  let reads = 0;
  const app = await renderComponent("Admin.jsx", { fetch: async (path, options = {}) => {
    if (path === "/api/admin/settings" && options.method === "PATCH") return jsonResponse({ code: "SETTINGS_CHANGED", error: "Settings changed" }, 409);
    if (path === "/api/admin/settings") return jsonResponse({ settings: { ...settings, revision: ++reads === 1 ? 7 : 8, deliveryFee: reads === 1 ? 10 : 42 } });
    return jsonResponse(path === "/api/session" ? session : path === "/api/admin/menu" ? { items: [] } : { orders: [] });
  } });
  t.after(() => app.dispose()); await app.flush();
  app.all((node) => node.type === "button" && node.children.includes("Delivery settings"))[0].props.onClick(); app.render();
  const form = app.all((node) => node.type === "form" && node.props.className?.includes("admin-settings"))[0];
  await form.props.onSubmit({ preventDefault() {} }); await app.flush();
  assert.equal(app.all((node) => node.type === "input" && node.props.max === "5000")[0].props.value, 42);
  assert.match(app.text(), /review/i);
});

test("OTP resend exposes a cooldown and respects server rate limits", async (t) => {
  let now = 0, clockTick, sends = 0;
  class Clock extends Date { static now() { return now; } }
  const app = await renderComponent("Login.jsx", { Date: Clock,
    window: { setInterval(callback) { clockTick = callback; return 1; } },
    fetch: async (path) => path === "/api/session" ? jsonResponse({ authenticated: false }) : (++sends === 1 ? jsonResponse({ message: "Sent" }) : jsonResponse({ error: "Too many code requests", retryAfterSeconds: 900 }, 429, { "Retry-After": "900" })),
  });
  t.after(() => app.dispose()); await app.flush();
  app.all((node) => node.props.id === "phone-number")[0].props.onChange({ target: { value: customer.phone } }); app.render();
  await app.all((node) => node.type === "form")[0].props.onSubmit({ preventDefault() {} }); await app.flush();
  const resend = () => app.all((node) => node.type === "button" && node.children.some((value) => typeof value === "string" && /resend/i.test(value)))[0];
  assert.ok(resend(), "verification form needs a resend action");
  assert.equal(resend().props.disabled, true);
  now = 61_000; clockTick(); await app.flush();
  assert.equal(resend().props.disabled, false);
  await resend().props.onClick(); await app.flush();
  assert.equal(sends, 2);
  assert.equal(resend().props.disabled, true);
  now = 122_000; clockTick(); await app.flush();
  assert.equal(resend().props.disabled, true, "429 blocks resend for the full server cooldown");
  assert.match(app.text(), /Too many code requests/);
});

test("native back closes checkout and returns false when no overlay remains", async (t) => {
  const app = await renderComponent("App.jsx", {
    window: { location: { href: "https://king.example/?continue=checkout" } },
    localStorage: { getItem: (key) => key === "street-food-menu-cart" ? '{"vada":1}' : null, setItem() {} },
    fetch: async (path) => jsonResponse(path === "/api/session" ? session : path === "/api/store" ? { settings } : path === "/api/menu" ? { items: [product] } : { addresses: [{ id: "home", fullName: "Home" }] }),
  });
  t.after(() => app.dispose()); await app.flush();
  assert.equal(typeof app.window.__kingVadapavHandleBack, "function", "Android must have a page overlay handler");
  assert.equal(app.window.__kingVadapavHandleBack(), true);
  // Repeated native events before React renders must not consume browser back.
  assert.equal(app.window.__kingVadapavHandleBack(), false);
  await app.flush();
  assert.equal(app.all((node) => node.props["aria-labelledby"] === "checkout-title").length, 0);
  assert.equal(app.window.__kingVadapavHandleBack(), false);
});

test("address load failure preserves checkout continuation until retry succeeds", async (t) => {
  let failAddresses = true, consumed = false;
  const app = await renderComponent("App.jsx", {
    window: { location: { href: "https://king.example/?continue=checkout&address=home" }, history: { replaceState() { consumed = true; } } },
    localStorage: { getItem: (key) => key === "street-food-menu-cart" ? '{"vada":1}' : null, setItem() {} },
    fetch: async (path) => path === "/api/addresses" ? jsonResponse(failAddresses ? { error: "Address service unavailable" } : { addresses: [{ id: "home", fullName: "Home" }] }, failAddresses ? 503 : 200) : jsonResponse(path === "/api/session" ? session : path === "/api/store" ? { settings } : { items: [product] }),
  });
  t.after(() => app.dispose()); await app.flush();
  assert.match(app.text(), /Address service unavailable/);
  assert.equal(consumed, false);
  failAddresses = false;
  await app.all((node) => node.type === "button" && node.children.includes("Retry addresses"))[0].props.onClick(); await app.flush();
  assert.equal(consumed, true);
  assert.equal(app.all((node) => node.props["aria-labelledby"] === "checkout-title").length, 1);
});

test("adding a 31st product displays the cart limit toast", async (t) => {
  const products = Array.from({ length: 31 }, (_, i) => ({ ...product, id: `p${i}`, name: `Product ${i}` }));
  const cart = Object.fromEntries(products.slice(0, 30).map((entry) => [entry.id, 1]));
  const app = await renderComponent("App.jsx", {
    localStorage: { getItem: (key) => key === "street-food-menu-cart" ? JSON.stringify(cart) : null, setItem() {} },
    fetch: async (path) => jsonResponse(path === "/api/session" ? session : path === "/api/store" ? { settings } : { items: products }),
  });
  t.after(() => app.dispose()); await app.flush();
  const card = app.all((node) => node.props.item?.id === "p30")[0];
  card.props.onChange("p30", 1); await app.flush();
  assert.match(app.text(), /30 different products/);
  assert.equal(app.all((node) => node.props.item?.id === "p30")[0].props.quantity, 0);
});

test("native back closes the receipt before checkout when both overlays are visible", async (t) => {
  const order = { id: "o1", orderNumber: "KV1", orderMode: "print", fulfillmentType: "parcel", status: "Saved", items: [], totalPaise: 2500, createdAt: "2026-10-23T00:00:00Z" };
  const app = await renderComponent("App.jsx", {
    window: { location: { href: "https://king.example/?continue=checkout" } },
    localStorage: { getItem: (key) => key === "street-food-menu-cart" ? '{"vada":1}' : null, setItem() {} },
    fetch: async (path) => jsonResponse(path === "/api/session" ? session : path === "/api/store" ? { settings } : path === "/api/menu" ? { items: [product] } : path === "/api/orders" ? { orders: [order] } : { addresses: [{ id: "home", fullName: "Home" }] }),
  });
  t.after(() => app.dispose()); await app.flush();
  // Programmatic account actions exercise the overlay stack without allowing
  // background pointer interaction in a browser.
  app.all((node) => node.type === "button" && node.children.includes("Account"))[0].props.onClick(); await app.flush();
  app.all((node) => node.type === "button" && node.props.className === "saved-order__print")[0].props.onClick(); await app.flush();
  assert.equal(app.all((node) => node.props["aria-labelledby"] === "receipt-title")[0].props["aria-modal"], "true");
  assert.equal(app.window.__kingVadapavHandleBack(), true); await app.flush();
  assert.equal(app.all((node) => node.props["aria-labelledby"] === "receipt-title").length, 0);
  assert.equal(app.all((node) => node.props["aria-labelledby"] === "checkout-title").length, 1);
  assert.equal(app.window.__kingVadapavHandleBack(), true); await app.flush();
  assert.equal(app.window.__kingVadapavHandleBack(), false);
});

test("receipt shows a visible error when native printing is unsupported", async (t) => {
  const order = { id: "o1", orderNumber: "KV1", orderMode: "print", fulfillmentType: "parcel", status: "Saved", items: [], totalPaise: 2500, createdAt: "2026-10-23T00:00:00Z" };
  const app = await renderComponent("App.jsx", {
    window: { print() { throw new Error("Printing is unavailable on this device."); } },
    fetch: async (path) => jsonResponse(path === "/api/session" ? session : path === "/api/store" ? { settings } : path === "/api/menu" ? { items: [product] } : path === "/api/orders" ? { orders: [order] } : { addresses: [] }),
  });
  t.after(() => app.dispose()); await app.flush();
  app.all((node) => node.type === "button" && node.children.includes("Account"))[0].props.onClick(); await app.flush();
  app.all((node) => node.type === "button" && node.props.className === "saved-order__print")[0].props.onClick(); await app.flush();
  app.all((node) => node.type === "button" && node.props.className === "button button--green" && node.children.includes("Print receipt"))[0].props.onClick(); await app.flush();
  assert.match(app.text(), /Printing is unavailable on this device/);
  assert.ok(app.all((node) => node.props.role === "alert").length);
  assert.equal(app.all((node) => node.props["aria-labelledby"] === "receipt-title").length, 1, "receipt remains available after print failure");
});

test("retrying a failed session waits for that customer's address request", async (t) => {
  let sessionFails = true, consumed = false, finishAddresses;
  const app = await renderComponent("App.jsx", {
    window: { location: { href: "https://king.example/?continue=checkout&address=home" }, history: { replaceState() { consumed = true; } } },
    localStorage: { getItem: (key) => key === "street-food-menu-cart" ? '{"vada":1}' : null, setItem() {} },
    fetch: async (path) => path === "/api/session" ? jsonResponse(sessionFails ? { error: "Session unavailable" } : session, sessionFails ? 503 : 200) : path === "/api/addresses" ? new Promise((resolve) => { finishAddresses = () => resolve(jsonResponse({ addresses: [{ id: "home", fullName: "Home" }] })); }) : jsonResponse(path === "/api/store" ? { settings } : { items: [product] }),
  });
  t.after(() => app.dispose()); await app.flush();
  sessionFails = false;
  await app.all((node) => node.type === "button" && node.children.includes("Retry sign-in check"))[0].props.onClick(); await app.flush();
  assert.equal(consumed, false);
  finishAddresses(); await app.flush();
  assert.equal(consumed, true);
});

test("address retry preserves the typed editor draft after a failed save with add=1", async (t) => {
  const page = await renderComponent("Addresses.jsx", {
    window: { location: { search: "?add=1&return=checkout" } },
    fetch: async (path, options = {}) => options.method === "POST"
      ? jsonResponse({ error: "Address save unavailable" }, 503)
      : jsonResponse(path === "/api/session" ? session : { addresses: [] }),
  });
  t.after(() => page.dispose()); await page.flush();
  const streetInput = () => page.all((node) => node.type === "input" && node.props.autoComplete === "street-address")[0];
  streetInput().props.onChange({ target: { value: "12 Snack Lane" } }); page.render();
  await page.all((node) => node.type === "form")[0].props.onSubmit({ preventDefault() {}, currentTarget: { reportValidity: () => true } }); await page.flush();
  assert.match(page.text(), /Address save unavailable/);
  assert.equal(streetInput().props.value, "12 Snack Lane");
  page.all((node) => node.type === "button" && node.children.includes("Retry loading addresses"))[0].props.onClick(); await page.flush();
  assert.equal(streetInput().props.value, "12 Snack Lane", "account retry must preserve unsaved address fields");
});

for (const [ending, boundary] of [["logout", "response"], ["session expiry", "response"], ["orders 401", "response"], ["logout", "json"], ["session expiry", "json"], ["logout", "order refresh"], ["session expiry", "order refresh"]]) {
  test(`delayed print checkout at ${boundary} cannot restore private UI after ${ending}`, async (t) => {
    let stream, finishPost, orderReads = 0;
    const storage = new Map([["street-food-menu-cart", '{"vada":1}']]);
    class EventSource {
      constructor() { stream = this; this.listeners = {}; }
      addEventListener(type, handler) { this.listeners[type] = handler; }
      close() {}
    }
    const app = await renderComponent("App.jsx", {
      EventSource, crypto: { randomUUID: () => "pending-attempt-key" },
      window: { location: { href: "https://king.example/?continue=checkout", assign() {} } },
      localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
      fetch: async (path, options = {}) => {
        const result = { order: { id: "private-order", orderNumber: "PRIVATE-KV1", orderMode: "print", fulfillmentType: "parcel", items: [], totalPaise: 2500 } };
        if (path === "/api/orders" && options.method === "POST") {
          if (boundary === "response") return new Promise((resolve) => { finishPost = () => resolve(jsonResponse(result)); });
          if (boundary === "json") return { ...jsonResponse(result), json: () => new Promise((resolve) => { finishPost = () => resolve(result); }) };
          return jsonResponse(result);
        }
        if (path === "/api/orders") {
          orderReads++;
          if (boundary === "order refresh" && orderReads === 1) return new Promise((resolve) => { finishPost = () => resolve(jsonResponse({ orders: [result.order] })); });
          return jsonResponse({ error: "Session expired", orders: [] }, ending === "orders 401" ? 401 : 200);
        }
        return jsonResponse(path === "/api/session" ? session : path === "/api/store" ? { settings: { ...settings, customerOrderingEnabled: false } } : path === "/api/menu" ? { items: [product] } : { addresses: [] });
      },
    });
    t.after(() => app.dispose()); await app.flush();
    app.all((node) => node.type === "input" && node.props.value === "parcel")[0].props.onChange({ target: { value: "parcel" } }); app.render();
    const submitting = app.all((node) => node.type === "form")[0].props.onSubmit({ preventDefault() {}, currentTarget: { reportValidity: () => true } });
    if (boundary !== "response") await app.flush();
    assert.equal(typeof finishPost, "function");
    app.window.__kingVadapavHandleBack();
    if (ending === "logout") await app.all((node) => node.props["aria-label"] === `Log out ${customer.phone}`)[0].props.onClick();
    else if (ending === "session expiry") stream.listeners["session.expired"]({ data: JSON.stringify({ type: "session.expired" }) });
    else {
      app.all((node) => node.type === "button" && node.children.includes("Account"))[0].props.onClick();
      await app.flush();
    }
    // Release before React renders logout/expiry so invalidation must be synchronous.
    finishPost(); await submitting; await app.flush();
    assert.equal(app.all((node) => node.props["aria-labelledby"] === "receipt-title").length, 0);
    assert.equal(app.all((node) => node.props["aria-label"] === `Log out ${customer.phone}`).length, 0);
    assert.doesNotMatch(app.text(), /PRIVATE-KV1|receipt is ready/);
    assert.equal(JSON.parse(storage.get("street-food-menu-cart")).vada, 1, "stale checkout must retain the cart");
    assert.equal(JSON.parse(storage.get("street-food-menu-checkout-attempt")).key, "pending-attempt-key", "stale checkout must retain retry protection");
    assert.equal(orderReads, ending === "orders 401" || boundary === "order refresh" ? 1 : 0, "stale success must not reload private orders");
  });
}

test("session account changes use the exposed phone to invalidate an older checkout", async (t) => {
  let sessionReads = 0, finishPost;
  const nextCustomer = { phone: "9123456789", name: "New account" };
  const app = await renderComponent("App.jsx", {
    crypto: { randomUUID: () => "old-customer-attempt" },
    window: { location: { href: "https://king.example/?continue=checkout" } },
    localStorage: { getItem: (key) => key === "street-food-menu-cart" ? '{"vada":1}' : null, setItem() {} },
    fetch: async (path, options = {}) => {
      if (path === "/api/session") {
        if (++sessionReads === 1) return jsonResponse({ error: "Check again" }, 503);
        return jsonResponse({ authenticated: true, customer: sessionReads === 2 ? customer : nextCustomer });
      }
      if (path === "/api/orders" && options.method === "POST") return new Promise((resolve) => { finishPost = () => resolve(jsonResponse({ order: { orderNumber: "OLD-ACCOUNT-ORDER", orderMode: "print", items: [] } })); });
      return jsonResponse(path === "/api/store" ? { settings: { ...settings, customerOrderingEnabled: false } } : path === "/api/menu" ? { items: [product] } : { addresses: [], orders: [] });
    },
  });
  t.after(() => app.dispose()); await app.flush();
  const recheckSession = app.all((node) => node.type === "button" && node.children.includes("Retry sign-in check"))[0].props.onClick;
  await recheckSession(); await app.flush();
  app.all((node) => node.type === "input" && node.props.value === "parcel")[0].props.onChange({ target: { value: "parcel" } }); app.render();
  const submitting = app.all((node) => node.type === "form")[0].props.onSubmit({ preventDefault() {}, currentTarget: { reportValidity: () => true } });
  await recheckSession(); await app.flush();
  finishPost(); await submitting; await app.flush();
  assert.equal(app.all((node) => node.props["aria-label"] === `Log out ${nextCustomer.phone}`).length, 1);
  assert.doesNotMatch(app.text(), /OLD-ACCOUNT-ORDER/);
  assert.equal(app.all((node) => node.props["aria-labelledby"] === "receipt-title").length, 0);
});
