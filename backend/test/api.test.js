import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { OrderEventBroker } from "../src/order-events.js";
import { createHttpApiHandler } from "../src/api.js";

const TEST_MENU_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2pYcAAAAASUVORK5CYII=", "base64");

test("malformed percent-encoded cookies are ignored during session authentication", async (t) => {
  const api = await startApi(t);
  const response = await api.fetch("/api/session", { headers: { Cookie: "street_food_session=%E0%A4%A" } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).authenticated, false);
});

test("HTTP event requests contain malformed cookies and session lookup errors", async (t) => {
  const api = await startApi(t);
  const handler = createHttpApiHandler({ repository: api.repository, env: { OTP_SECRET: "test-secret" } });
  for (const [cookie, status] of [["street_food_session=%E0%A4%A", 401], ["street_food_session=valid", 500]]) {
    api.repository.findSession = async () => { throw new Error("private database details"); };
    const response = {
      writeHead(value) { this.status = value; },
      end(body) { this.body = JSON.parse(body); },
    };
    await assert.doesNotReject(handler({ method: "GET", url: "/api/events", headers: { cookie } }, response));
    assert.equal(response.status, status);
    assert.equal(typeof response.body.error, "string");
    assert.doesNotMatch(response.body.error, /private database/);
  }
});

test("HTTP event setup failures close streams whose headers were already sent", async () => {
  const handler = createHttpApiHandler({
    env: { OTP_SECRET: "test-secret" },
    repository: { async findSession() { return { customer: { id: "customer-1" } }; } },
    eventBroker: { subscribe() { throw new Error("broker unavailable"); } },
  });
  const response = {
    headersSent: false,
    ended: false,
    writeHead() {
      assert.equal(this.headersSent, false, "headers must not be sent a second time");
      this.headersSent = true;
    },
    write() {},
    end() { this.ended = true; },
  };
  await assert.doesNotReject(handler({ method: "GET", url: "/api/events", headers: { cookie: "street_food_session=valid" } }, response));
  assert.equal(response.ended, true);
});

class MemoryRepository {
  constructor() {
    this.menu = [
      { id: "tea", name: "Tea", category: "drinks", description: "A warm cup of tea.", pricePaise: 1500, image: null },
      { id: "vada", name: "Garlic Vadapav", category: "vadapav", description: "Classic vada pav.", pricePaise: 2500, image: null },
    ];
    this.menuImages = new Map();
    this.customers = new Map();
    this.challenges = new Map();
    this.sessions = new Map();
    this.orders = new Map();
    this.addresses = new Map();
    this.auditLog = [];
    this.settings = null;
    this.pingCount = 0;
    this.otpRateLimitCalls = [];
  }

  async ping() { this.pingCount += 1; return true; }
  async consumeOtpRequestRateLimit(entry) { this.otpRateLimitCalls.push(entry); return { allowed: true, phoneAllowed: true, ipAllowed: true }; }

  async listMenuItems() { return this.menu; }
  async findMenuItems(ids) { return this.menu.filter((item) => ids.includes(item.id)); }
  async listAllMenuItems() { return this.menu; }
  async createMenuItem(item) { this.menu.push(item); return item; }
  async updateMenuItem(id, updates) {
    const item = this.menu.find((entry) => entry.id === id);
    if (!item) return null;
    Object.assign(item, updates);
    return item;
  }
  async activatePendingMenuItemWithImage(id, updates) {
    const item = this.menu.find((entry) => entry.id === id);
    if (!item || item.pendingImage !== true || item.active !== false) return null;
    Object.assign(item, updates);
    return item;
  }
  async saveMenuImage(id, image) { this.menuImages.set(id, image); return image; }
  async getMenuImage(id) { return this.menuImages.get(id) || null; }
  async archiveMenuItem(id) { return this.updateMenuItem(id, { active: false }); }
  async listAddresses(customerId) { return [...this.addresses.values()].filter((entry) => entry.customerId === customerId); }
  async createAddress(address) { this.addresses.set(address.id, address); return address; }
  async findAddressByCustomer(id, customerId) {
    const address = this.addresses.get(id);
    return address?.customerId === customerId ? address : null;
  }
  async updateAddress(id, customerId, updates) {
    const address = await this.findAddressByCustomer(id, customerId);
    if (!address) return null;
    Object.assign(address, updates);
    return address;
  }
  async deleteAddress(id, customerId) {
    if (!(await this.findAddressByCustomer(id, customerId))) return false;
    return this.addresses.delete(id);
  }
  async getRestaurantSettings() { return this.settings; }
  async updateRestaurantSettings(settings, expectedRevision) {
    if (expectedRevision !== undefined && expectedRevision !== (this.settings?.revision || 0)) return null;
    this.settings = { ...settings, revision: (this.settings?.revision || 0) + 1 };
    return this.settings;
  }
  async listAllOrders() { return [...this.orders.values()]; }
  async recordAudit(entry) { this.auditLog.push(entry); }
  async createOtpChallenge(challenge) { this.challenges.set(challenge.phone, challenge); }
  async deleteOtpChallenge({ phone, purpose, codeHash, createdAt }) {
    const challenge = this.challenges.get(phone);
    if (!challenge
      || challenge.purpose !== purpose
      || challenge.codeHash !== codeHash
      || challenge.createdAt !== createdAt) return false;
    this.challenges.delete(phone);
    return true;
  }
  async releaseOtpAttempt({ phone, purpose, codeHash, createdAt, reservedAttempt }) {
    const challenge = this.challenges.get(phone);
    if (!challenge
      || challenge.purpose !== purpose
      || challenge.codeHash !== codeHash
      || challenge.createdAt !== createdAt
      || challenge.attempts !== reservedAttempt) return false;
    challenge.attempts -= 1;
    return true;
  }
  async getOtpChallenge(phone) { return this.challenges.get(phone) || null; }
  async reserveOtpAttempt({ phone, purpose = "customer", now, maxAttempts }) {
    const challenge = this.challenges.get(phone);
    if (!challenge
      || (challenge.purpose || "customer") !== purpose
      || challenge.expiresAt <= now
      || challenge.attempts >= maxAttempts) return null;
    challenge.attempts += 1;
    return { ...challenge };
  }
  async incrementOtpAttempts(phone) {
    const challenge = this.challenges.get(phone);
    if (challenge) challenge.attempts += 1;
  }
  async consumeOtpChallenge(input, legacyCodeHash, legacyNow, legacyPurpose = "customer") {
    const { phone, codeHash, now, purpose = "customer", maxAttempts = Number.POSITIVE_INFINITY, reservedAttempt = 0, createdAt } = typeof input === "object"
      ? input
      : { phone: input, codeHash: legacyCodeHash, now: legacyNow, purpose: legacyPurpose };
    const challenge = this.challenges.get(phone);
    if (!challenge
      || challenge.codeHash !== codeHash
      || (challenge.purpose || "customer") !== purpose
      || (createdAt !== undefined && challenge.createdAt !== createdAt)
      || challenge.expiresAt <= now
      || challenge.attempts < reservedAttempt
      || challenge.attempts > maxAttempts) return false;
    this.challenges.delete(phone);
    return true;
  }
  async findOrCreateCustomer(phone) {
    if (!this.customers.has(phone)) this.customers.set(phone, { id: `customer-${this.customers.size + 1}`, phone });
    return this.customers.get(phone);
  }
  async createSession(session) { this.sessions.set(session.tokenHash, session); }
  async findSession(tokenHash, now) {
    const session = this.sessions.get(tokenHash);
    if (!session || session.expiresAt <= now) return null;
    const customer = [...this.customers.values()].find((item) => item.id === session.customerId);
    return customer ? { ...session, customer } : null;
  }
  async deleteSession(tokenHash) { this.sessions.delete(tokenHash); }
  async createOrder(order) { this.orders.set(order.id, order); return order; }
  async findOrderByIdempotencyKey(customerId, idempotencyKey) {
    const order = [...this.orders.values()].find((entry) => entry.customerId === customerId && entry.idempotencyKey === idempotencyKey);
    return order ? { order, fingerprint: order.idempotencyFingerprint } : null;
  }
  async createOrderIdempotent(order) {
    const existing = await this.findOrderByIdempotencyKey(order.customerId, order.idempotencyKey);
    if (existing) return { ...existing, created: false };
    this.orders.set(order.id, order);
    return { order, fingerprint: order.idempotencyFingerprint, created: true };
  }
  async listOrdersByCustomer(customerId) {
    return [...this.orders.values()].filter((order) => order.customerId === customerId);
  }
  async findOrderByCustomer(orderId, customerId) {
    const order = this.orders.get(orderId);
    return order?.customerId === customerId ? order : null;
  }
  async updateOrderStatus(orderId, expectedStatus, status, updatedAt) {
    const order = this.orders.get(orderId);
    if (!order || order.orderMode === "print" || order.status !== expectedStatus) return null;
    order.status = status;
    order.updatedAt = updatedAt;
    return order;
  }
  async cancelOrderByAdmin(orderId, cancelledAt) {
    const order = this.orders.get(orderId);
    if (!order || order.orderMode === "print" || !["Order Received", "Preparing", "Out for Delivery"].includes(order.status)) return null;
    order.status = "Cancelled";
    order.cancelledAt = cancelledAt;
    order.updatedAt = cancelledAt;
    return order;
  }
  async deleteOrder(orderId, customerId, expectedStatus) {
    const order = this.orders.get(orderId);
    if (!order || order.customerId !== customerId || order.status !== expectedStatus) return false;
    return this.orders.delete(orderId);
  }
  async cancelOrder(orderId, customerId, expectedStatus, cancelledAt) {
    const order = this.orders.get(orderId);
    if (!order || order.orderMode === "print" || order.customerId !== customerId || order.status !== expectedStatus) return false;
    order.status = "Cancelled";
    order.cancelledAt = cancelledAt;
    order.updatedAt = cancelledAt;
    return true;
  }
}

function makeOtpProvider() {
  return {
    sent: [],
    async sendCode(phone, code) { this.sent.push({ phone, code }); },
  };
}

async function startApi(t, now = Date.now, options = {}) {
  let api;
  try {
    api = await import("../src/api.js");
  } catch {
    assert.fail("The HTTP API module should exist and export createApiHandler().");
  }
  assert.equal(typeof api.createApiHandler, "function", "The HTTP API should export createApiHandler().");

  const repository = new MemoryRepository();
  const otpProvider = options.otpProvider || makeOtpProvider();
  const dispatch = api.createApiHandler({
    repository,
    otpProvider,
    eventBroker: options.eventBroker,
    env: {
      NODE_ENV: "test",
      OTP_SECRET: "test-only-secret",
      ADMIN_PHONE: "+919601197952",
      ORDER_STATUS_ADMIN_TOKEN: "a-secret-order-status-token-long-enough-for-tests",
      PUBLIC_ORIGIN: "http://localhost",
      ...(options.env || {}),
    },
    now,
    timers: options.timers,
  });
  return {
    repository,
    otpProvider,
    dispatch,
    fetch: async (path, requestOptions = {}) => {
      const defaultOrigin = options.env?.PUBLIC_ORIGIN || options.env?.RENDER_EXTERNAL_URL || "http://localhost";
      const rawHeaders = { Origin: defaultOrigin, ...(requestOptions.headers || {}) };
      const headers = Object.fromEntries(Object.entries(rawHeaders).map(([key, value]) => [key.toLowerCase(), value]));
      const result = await dispatch({
        method: requestOptions.method || "GET",
        url: path,
        headers,
        body: requestOptions.body || "",
        ip: "127.0.0.1",
      });
      return {
        status: result.statusCode,
        headers: { get: (name) => result.headers[name.toLowerCase()] || null },
        json: async () => JSON.parse(result.body),
      };
    },
  };
}

async function requestOtp(api, phone = "9601197952", purpose) {
  return api.fetch("/api/auth/otp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, ...(purpose ? { purpose } : {}) }),
  });
}

async function login(api, phone = "9601197952") {
  await requestOtp(api, phone);
  const code = api.otpProvider.sent.at(-1).code;
  const response = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, code }),
  });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
}

test("GET /api/menu returns the current menu records", async (t) => {
  const api = await startApi(t);
  const response = await api.fetch("/api/menu");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(response.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
  assert.deepEqual(await response.json(), { items: api.repository.menu.map(({ pricePaise, ...item }) => ({ ...item, price: pricePaise / 100, availableForOrder: true })) });
});

test("partial menu edits preserve a concurrent archive and availability change", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  Object.assign(api.repository.menu[0], { active: true, availableForOrder: true });
  api.repository.listAllMenuItems = async () => api.repository.menu.map((item) => ({ ...item }));
  const update = api.repository.updateMenuItem.bind(api.repository);
  api.repository.updateMenuItem = async (id, changes) => {
    Object.assign(api.repository.menu[0], { active: false, availableForOrder: false });
    return update(id, changes);
  };
  const response = await api.fetch("/api/admin/menu/tea", {
    method: "PATCH", headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Masala Tea" }),
  });
  assert.equal(response.status, 200);
  const { item } = await response.json();
  assert.equal(item.name, "Masala Tea");
  assert.equal(item.active, false);
  assert.equal(item.availableForOrder, false);
});

test("menu prices reject fractional paise on create and update while accepting two decimals", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  for (const price of [0.001, 0.004, 1.001, 1.005, "2.999"]) {
    for (const [path, method] of [["/api/admin/menu", "POST"], ["/api/admin/menu/tea", "PATCH"]]) {
      const response = await api.fetch(path, {
        method, headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Masala Tea", category: "drinks", price }),
      });
      assert.equal(response.status, 400, `${method} must reject ${price}`);
    }
  }
  for (const price of [0.01, 1.1, 19.99, "20.10"]) {
    const response = await api.fetch("/api/admin/menu/tea", {
      method: "PATCH", headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ price }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).item.price, Number(price));
  }
});

test("saved addresses reject formatted addresses above the checkout 300-character limit", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  const address = { label: "Home", fullName: "Manoj", line1: "a".repeat(120), line2: "b".repeat(120), city: "c".repeat(44), state: "RJ", postalCode: "332404" };
  const save = (path, method, body) => api.fetch(path, {
    method, headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  // 120 + 120 + 44 + 2 + 6 characters, plus four comma-space separators = 300.
  const accepted = await save("/api/addresses", "POST", address);
  assert.equal(accepted.status, 201);
  const saved = (await accepted.json()).address;
  const rejectedCreate = await save("/api/addresses", "POST", { ...address, city: "c".repeat(45) });
  assert.equal(rejectedCreate.status, 400);
  assert.match((await rejectedCreate.json()).error, /300/);
  const rejectedEdit = await save(`/api/addresses/${saved.id}`, "PATCH", { city: "c".repeat(45) });
  assert.equal(rejectedEdit.status, 400);
  assert.equal(api.repository.addresses.get(saved.id).city.length, 44);
});

test("checkout explains the 30-distinct-item limit for an oversized cart", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  const response = await api.fetch("/api/orders", {
    method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ customerName: "Manoj", deliveryAddress: "Ward 13, Sikar, Rajasthan", items: Array.from({ length: 31 }, (_, index) => ({ id: `item-${index}`, quantity: 1 })) }),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /30/);
});

test("only the allowlisted customer can manage products, and unavailable products stay public", async (t) => {
  const api = await startApi(t);
  const guest = await api.fetch("/api/admin/menu");
  assert.equal(guest.status, 401);

  const adminCookie = await login(api);
  const created = await api.fetch("/api/admin/menu", {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Paneer Roll", category: "snacks", description: "Paneer with chutney.", price: 60 }),
  });
  assert.equal(created.status, 201);
  const { item } = await created.json();
  assert.equal(item.id, "paneer-roll");
  assert.equal(item.price, 60);
  assert.equal(item.availableForOrder, false);
  assert.equal(item.pendingImage, true);

  const uploaded = await api.fetch("/api/admin/menu/paneer-roll/image", {
    method: "PUT",
    headers: { Cookie: adminCookie, "Content-Type": "image/png" },
    body: TEST_MENU_PNG,
  });
  assert.equal(uploaded.status, 200);
  assert.equal((await uploaded.json()).item.availableForOrder, true);

  const unavailable = await api.fetch("/api/admin/menu/paneer-roll", {
    method: "PATCH",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ price: 75, availableForOrder: false }),
  });
  assert.equal(unavailable.status, 200);
  assert.equal((await unavailable.json()).item.price, 75);

  const publicMenu = await api.fetch("/api/menu");
  const listedItem = (await publicMenu.json()).items.find((entry) => entry.id === "paneer-roll");
  assert.equal(listedItem.availableForOrder, false);
  assert.equal(listedItem.price, 75);

  const archived = await api.fetch("/api/admin/menu/paneer-roll", { method: "DELETE", headers: { Cookie: adminCookie } });
  assert.equal(archived.status, 200);
  const publicAfterArchive = await api.fetch("/api/menu");
  assert.equal((await publicAfterArchive.json()).items.some((entry) => entry.id === "paneer-roll"), false);

  const nonAdminCookie = await login(api, "9601197953");
  const denied = await api.fetch("/api/admin/menu", { headers: { Cookie: nonAdminCookie } });
  assert.equal(denied.status, 403);
});

test("disabled menu items cannot be ordered even if they are still visible", async (t) => {
  const api = await startApi(t);
  const adminCookie = await login(api);
  const created = await api.fetch("/api/admin/menu", {
    method: "POST",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Paneer Roll", category: "snacks", description: "Paneer roll.", price: 60 }),
  });
  assert.equal(created.status, 201);
  const uploaded = await api.fetch("/api/admin/menu/paneer-roll/image", {
    method: "PUT",
    headers: { Cookie: adminCookie, "Content-Type": "image/png" },
    body: TEST_MENU_PNG,
  });
  assert.equal(uploaded.status, 200);
  await api.fetch("/api/admin/menu/paneer-roll", {
    method: "PATCH",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ availableForOrder: false }),
  });
  const customerCookie = await login(api, "9601197953");
  const response = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ customerName: "Customer", deliveryAddress: "Ward 13, Sikar, Rajasthan", items: [{ id: "paneer-roll", quantity: 1 }] }),
  });
  assert.equal(response.status, 409);
});

test("saved addresses belong to one customer and orders use an address snapshot", async (t) => {
  const api = await startApi(t);
  const ownerCookie = await login(api, "9601197952");
  const otherCookie = await login(api, "9601197953");

  const created = await api.fetch("/api/addresses", {
    method: "POST",
    headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ label: "Home", fullName: "Manoj", line1: "Ward 13", line2: "Near market", city: "Sikar", state: "Rajasthan", postalCode: "332404", isDefault: true }),
  });
  assert.equal(created.status, 201);
  const { address } = await created.json();
  assert.equal(address.isDefault, true);

  const privateRead = await api.fetch("/api/addresses", { headers: { Cookie: otherCookie } });
  assert.deepEqual((await privateRead.json()).addresses, []);
  const foreignUpdate = await api.fetch(`/api/addresses/${address.id}`, {
    method: "PATCH",
    headers: { Cookie: otherCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ city: "Jaipur" }),
  });
  assert.equal(foreignUpdate.status, 404);

  const orderResponse = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: ownerCookie },
    body: JSON.stringify({ customerName: "Manoj", addressId: address.id, items: [{ id: "tea", quantity: 1 }] }),
  });
  assert.equal(orderResponse.status, 201);
  const order = (await orderResponse.json()).order;
  assert.equal(order.deliveryAddress, "Ward 13, Near market, Sikar, Rajasthan, 332404");
  assert.equal(order.addressId, address.id);
});

test("admin can manage store settings and see orders, but ordinary sessions cannot", async (t) => {
  const api = await startApi(t);
  const adminCookie = await login(api);
  const customerCookie = await login(api, "9601197953");

  const updated = await api.fetch("/api/admin/settings", {
    method: "PATCH",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ revision: 0, isOpen: false, customerOrderingEnabled: false, deliveryFee: 25, minimumOrder: 100, taxRateBps: 500, deliveryPincodes: ["332404", "302001"] }),
  });
  assert.equal(updated.status, 200);
  assert.deepEqual((await updated.json()).settings, {
    revision: 1,
    isOpen: false, customerOrderingEnabled: false, deliveryFee: 25, minimumOrder: 100, taxRateBps: 500, deliveryPincodes: ["332404", "302001"],
  });

  const publicSettings = await api.fetch("/api/store");
  assert.deepEqual((await publicSettings.json()).settings, {
    revision: 1,
    isOpen: false, customerOrderingEnabled: false, deliveryFee: 25, minimumOrder: 100, taxRateBps: 500, deliveryPincodes: ["332404", "302001"],
    updatedAt: api.repository.settings.updatedAt,
  });
  assert.equal((await api.fetch("/api/admin/orders", { headers: { Cookie: customerCookie } })).status, 403);
  assert.equal((await api.fetch("/api/admin/orders", { headers: { Cookie: adminCookie } })).status, 200);

  const reopened = await api.fetch("/api/admin/settings", {
    method: "PATCH", headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ revision: 1, isOpen: true, customerOrderingEnabled: true, minimumOrder: 0, deliveryFee: 0, taxRateBps: 0, deliveryPincodes: [] }),
  });
  assert.equal(reopened.status, 200);
  const newOrder = await api.fetch("/api/orders", {
    method: "POST", headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ customerName: "Manoj", deliveryAddress: "Ward 13, Sikar, Rajasthan", items: [{ id: "tea", quantity: 1 }] }),
  });
  const { order } = await newOrder.json();
  const advanced = await api.fetch(`/api/admin/orders/${order.id}/status`, {
    method: "PATCH", headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "Preparing" }),
  });
  assert.equal(advanced.status, 200);
  assert.equal((await advanced.json()).order.status, "Preparing");
});

test("settings responses expose revision zero and PATCH requires an integer revision", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  for (const path of ["/api/store", "/api/admin/settings"]) {
    const response = await api.fetch(path, { headers: { Cookie: cookie } });
    assert.equal((await response.json()).settings.revision, 0);
  }
  for (const revision of [undefined, null, "0", 0.5, -1]) {
    const response = await api.fetch("/api/admin/settings", {
      method: "PATCH", headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ isOpen: false, revision }),
    });
    assert.equal(response.status, 400);
  }
  assert.equal(api.repository.settings, null);
});

test("concurrent settings edits reject the stale revision and return fresh settings", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  const responses = await Promise.all([false, true].map((isOpen) => api.fetch("/api/admin/settings", {
    method: "PATCH", headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ isOpen, revision: 0 }),
  })));
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  const winner = await responses.find((response) => response.status === 200).json();
  const conflict = await responses.find((response) => response.status === 409).json();
  assert.equal(winner.settings.revision, 1);
  assert.equal(conflict.code, "SETTINGS_CHANGED");
  assert.equal(conflict.settings.revision, 1);
  assert.equal(conflict.settings.isOpen, winner.settings.isOpen);
  assert.equal(api.repository.auditLog.length, 1);

  const stale = await api.fetch("/api/admin/settings", {
    method: "PATCH", headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ deliveryFee: 99, revision: 0 }),
  });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).settings.deliveryFee, 0);
});

test("store settings default customer ordering to enabled and reject a non-boolean toggle", async (t) => {
  const api = await startApi(t);
  const defaults = await api.fetch("/api/store");
  assert.equal(defaults.status, 200);
  assert.equal((await defaults.json()).settings.customerOrderingEnabled, true);

  const adminCookie = await login(api);
  const invalid = await api.fetch("/api/admin/settings", {
    method: "PATCH",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ revision: 0, customerOrderingEnabled: "false" }),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: "Customer ordering must be enabled or disabled." });
});

test("print mode saves a server-priced order without delivery details and never charges delivery", async (t) => {
  const api = await startApi(t);
  const customerCookie = await login(api, "9601197953");
  api.repository.settings = {
    isOpen: true,
    customerOrderingEnabled: false,
    deliveryFee: 25,
    minimumOrder: 20,
    taxRateBps: 500,
    deliveryPincodes: ["332404"],
  };

  const response = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ orderMode: "print", fulfillmentType: "dine-in", expectedTotalPaise: 3150, items: [{ id: "tea", quantity: 2 }] }),
  });
  assert.equal(response.status, 201);
  const { order } = await response.json();
  assert.equal(order.orderMode, "print");
  assert.equal(order.fulfillmentType, "dine-in");
  assert.equal(order.paymentMethod, "Print order");
  assert.equal(order.customerName, "");
  assert.equal(order.deliveryAddress, "");
  assert.equal(order.subtotalPaise, 3000);
  assert.equal(order.deliveryFeePaise, 0);
  assert.equal(order.taxPaise, 150);
  assert.equal(order.totalPaise, 3150);
  assert.equal(order.items[0].unitPricePaise, 1500);
  assert.equal(order.items[0].lineTotalPaise, 3000);
  assert.equal(api.repository.orders.get(order.id).fulfillmentType, "dine-in");

  const history = await api.fetch("/api/orders", { headers: { Cookie: customerCookie } });
  const customerOrder = (await history.json()).orders[0];
  assert.equal(customerOrder.id, order.id);
  assert.equal(customerOrder.fulfillmentType, "dine-in");
  const adminCookie = await login(api);
  const adminHistory = await api.fetch("/api/admin/orders", { headers: { Cookie: adminCookie } });
  const adminOrder = (await adminHistory.json()).orders[0];
  assert.equal(adminOrder.id, order.id);
  assert.equal(adminOrder.fulfillmentType, "dine-in");
});

test("print mode requires Parcel or Dine-in fulfillment", async (t) => {
  const api = await startApi(t);
  const customerCookie = await login(api, "9601197953");
  api.repository.settings = { customerOrderingEnabled: false };
  const submit = (fulfillmentType) => api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({
      orderMode: "print",
      ...(fulfillmentType === undefined ? {} : { fulfillmentType }),
      items: [{ id: "tea", quantity: 1 }],
    }),
  });

  for (const fulfillmentType of [undefined, "pickup", "Parcel", null]) {
    const response = await submit(fulfillmentType);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Choose Parcel or Dine-in / Eat here for this print order." });
  }

  const parcelResponse = await submit("parcel");
  assert.equal(parcelResponse.status, 201);
  assert.equal((await parcelResponse.json()).order.fulfillmentType, "parcel");
});

test("print checkout idempotency treats fulfillment as order data", async (t) => {
  const api = await startApi(t);
  const customerCookie = await login(api, "9601197953");
  api.repository.settings = { customerOrderingEnabled: false };
  const request = {
    idempotencyKey: "018f3b15-7ca4-7c20-b1e0-17a92a35c905",
    orderMode: "print",
    fulfillmentType: "parcel",
    items: [{ id: "tea", quantity: 1 }],
  };

  const first = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  assert.equal(first.status, 201);

  const changed = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ ...request, fulfillmentType: "dine-in" }),
  });
  assert.equal(changed.status, 409);
  assert.deepEqual(await changed.json(), { error: "This checkout key was already used for a different order." });
});

test("order mode must match the administrator customer-ordering setting", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api, "9601197953");
  const printWhileEnabled = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ orderMode: "print", fulfillmentType: "parcel", items: [{ id: "tea", quantity: 1 }] }),
  });
  assert.equal(printWhileEnabled.status, 409);
  assert.deepEqual(await printWhileEnabled.json(), {
    error: "Printing is available only while customer ordering is disabled.",
    code: "ORDER_MODE_CHANGED",
  });

  api.repository.settings = { customerOrderingEnabled: false };
  const deliveryWhileDisabled = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ customerName: "Manoj", deliveryAddress: "Ward 13, Sikar, Rajasthan", items: [{ id: "tea", quantity: 1 }] }),
  });
  assert.equal(deliveryWhileDisabled.status, 409);
  assert.deepEqual(await deliveryWhileDisabled.json(), {
    error: "Customer ordering is disabled. Save and print this order instead.",
    code: "ORDER_MODE_CHANGED",
  });

  const invalid = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ orderMode: "card", items: [{ id: "tea", quantity: 1 }] }),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: "Order mode must be delivery or print." });
});

test("a saved print order cannot enter the delivery workflow or be cancelled", async (t) => {
  const api = await startApi(t);
  const customerCookie = await login(api, "9601197953");
  api.repository.settings = { customerOrderingEnabled: false };
  const created = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ orderMode: "print", fulfillmentType: "parcel", items: [{ id: "tea", quantity: 1 }] }),
  });
  assert.equal(created.status, 201);
  const { order } = await created.json();
  const adminCookie = await login(api);

  const advanced = await api.fetch(`/api/admin/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "Preparing" }),
  });
  assert.equal(advanced.status, 409);

  const adminCancelled = await api.fetch(`/api/admin/orders/${order.id}`, {
    method: "DELETE",
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminCancelled.status, 409);

  const customerCancelled = await api.fetch(`/api/orders/${order.id}`, {
    method: "DELETE",
    headers: { Cookie: customerCookie },
  });
  assert.equal(customerCancelled.status, 409);
  assert.deepEqual(await customerCancelled.json(), { error: "Saved print orders cannot be cancelled." });
  assert.equal(api.repository.orders.get(order.id).status, "Order Received");
});

test("checkout applies store delivery rules and server-calculated fees", async (t) => {
  const api = await startApi(t);
  const adminCookie = await login(api);
  const customerCookie = await login(api, "9601197953");
  await api.fetch("/api/admin/settings", {
    method: "PATCH",
    headers: { Cookie: adminCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ revision: 0, deliveryFee: 25, minimumOrder: 20, taxRateBps: 500, deliveryPincodes: ["332404"] }),
  });
  const addressResponse = await api.fetch("/api/addresses", {
    method: "POST",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ label: "Home", fullName: "Manoj", line1: "Ward 13", line2: "", city: "Sikar", state: "Rajasthan", postalCode: "332404", isDefault: true }),
  });
  const { address } = await addressResponse.json();
  const placed = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ addressId: address.id, items: [{ id: "tea", quantity: 2 }] }),
  });
  assert.equal(placed.status, 201);
  const order = (await placed.json()).order;
  assert.equal(order.subtotalPaise, 3000);
  assert.equal(order.deliveryFeePaise, 2500);
  assert.equal(order.taxPaise, 150);
  assert.equal(order.totalPaise, 5650);
  assert.equal(order.paymentMethod, "Cash on delivery");

  const blockedAddress = await api.fetch(`/api/addresses/${address.id}`, {
    method: "PATCH",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ postalCode: "302001" }),
  });
  assert.equal(blockedAddress.status, 200);
  const blockedOrder = await api.fetch("/api/orders", {
    method: "POST",
    headers: { Cookie: customerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ addressId: address.id, items: [{ id: "tea", quantity: 2 }] }),
  });
  assert.equal(blockedOrder.status, 400);
});

test("OTP requests reject invalid Indian mobile numbers", async (t) => {
  const api = await startApi(t);
  const response = await requestOtp(api, "12345");
  assert.equal(response.status, 400);
  assert.equal(api.otpProvider.sent.length, 0);
});

test("API endpoints reject JSON values that are not request objects", async (t) => {
  const api = await startApi(t);
  const response = await api.fetch("/api/auth/otp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "null",
  });
  assert.equal(response.status, 400);
});

test("state-changing requests reject a different browser origin", async (t) => {
  const api = await startApi(t);
  const response = await api.fetch("/api/auth/otp", {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952" }),
  });
  assert.equal(response.status, 403);
  assert.equal(api.otpProvider.sent.length, 0);
});

test("OTP request is rate limited and the challenge is not returned to the caller", async (t) => {
  const api = await startApi(t);
  const first = await requestOtp(api);
  const firstBody = await first.json();
  assert.equal(first.status, 200);
  assert.equal("code" in firstBody, false);
  assert.equal(api.otpProvider.sent.length, 1);

  await requestOtp(api);
  await requestOtp(api);
  const limited = await requestOtp(api);
  assert.equal(limited.status, 429);
});

test("remote OTP providers approve the submitted code before creating a session", async (t) => {
  const sent = [];
  const checked = [];
  const otpProvider = {
    isConfigured: true,
    async sendCode(phone) { sent.push(phone); },
    async verifyCode(phone, code) {
      checked.push({ phone, code });
      return code === "246810";
    },
  };
  const api = await startApi(t, Date.now, { otpProvider });

  assert.equal((await requestOtp(api)).status, 200);
  assert.deepEqual(sent, ["+919601197952"]);

  const rejected = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: "000000" }),
  });
  assert.equal(rejected.status, 400);

  const approved = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: "246810" }),
  });
  assert.equal(approved.status, 200);
  assert.deepEqual(checked, [
    { phone: "+919601197952", code: "000000" },
    { phone: "+919601197952", code: "246810" },
  ]);
  assert.match(approved.headers.get("set-cookie"), /^street_food_session=/);
});

test("temporary remote OTP verification failures do not consume a local attempt", async (t) => {
  const otpProvider = {
    isConfigured: true,
    async sendCode() {},
    async verifyCode() { throw new Error("temporary provider failure"); },
  };
  const api = await startApi(t, Date.now, { otpProvider });
  await requestOtp(api);
  const challengeBefore = { ...api.repository.challenges.get("+919601197952") };

  const response = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: "123456" }),
  });

  assert.equal(response.status, 503);
  assert.deepEqual(api.repository.challenges.get("+919601197952"), challengeBefore);
});

test("an older failed verification cannot renumber a newer approved reservation", async (t) => {
  let verifyCalls = 0;
  let rejectOlderVerification;
  let approveNewerVerification;
  let markOlderStarted;
  let markNewerStarted;
  const olderStarted = new Promise((resolve) => { markOlderStarted = resolve; });
  const newerStarted = new Promise((resolve) => { markNewerStarted = resolve; });
  const otpProvider = {
    isConfigured: true,
    async sendCode() {},
    async verifyCode() {
      verifyCalls += 1;
      if (verifyCalls === 1) {
        markOlderStarted();
        return new Promise((resolve, reject) => { rejectOlderVerification = reject; });
      }
      markNewerStarted();
      return new Promise((resolve) => { approveNewerVerification = resolve; });
    },
  };
  const api = await startApi(t, Date.now, { otpProvider });
  await requestOtp(api);

  const olderRequest = api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: "111111" }),
  });
  await olderStarted;
  assert.equal(api.repository.challenges.get("+919601197952").attempts, 1);

  const newerRequest = api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: "222222" }),
  });
  await newerStarted;
  assert.equal(api.repository.challenges.get("+919601197952").attempts, 2);

  rejectOlderVerification(new Error("older provider request timed out"));
  const olderResponse = await olderRequest;
  const attemptsAfterOlderFailure = api.repository.challenges.get("+919601197952").attempts;
  approveNewerVerification(true);
  const newerResponse = await newerRequest;

  assert.equal(olderResponse.status, 503);
  assert.equal(attemptsAfterOlderFailure, 2);
  assert.equal(newerResponse.status, 200);
  assert.equal(api.repository.challenges.has("+919601197952"), false);
  assert.equal(api.repository.sessions.size, 1);
});

test("an expired remote verification clears its local challenge and requests a new code", async (t) => {
  const otpProvider = {
    isConfigured: true,
    async sendCode() {},
    async verifyCode() { return "expired"; },
  };
  const api = await startApi(t, Date.now, { otpProvider });
  await requestOtp(api);

  const response = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: "123456" }),
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "That code has expired. Request a new one." });
  assert.equal(api.repository.challenges.has("+919601197952"), false);
  assert.equal(api.repository.sessions.size, 0);
});

test("an older failed OTP send cannot delete a newer successful challenge", async (t) => {
  let sendCount = 0;
  let rejectOlderSend;
  let markOlderSendStarted;
  const olderSendStarted = new Promise((resolve) => { markOlderSendStarted = resolve; });
  const otpProvider = {
    isConfigured: true,
    async sendCode() {
      sendCount += 1;
      if (sendCount === 1) {
        markOlderSendStarted();
        return new Promise((resolve, reject) => { rejectOlderSend = reject; });
      }
    },
    async verifyCode() { return true; },
  };
  let clock = 1_000;
  const api = await startApi(t, () => {
    clock += 1;
    return clock;
  }, { otpProvider });

  const olderRequest = requestOtp(api);
  await olderSendStarted;
  const olderChallenge = { ...api.repository.challenges.get("+919601197952") };

  const newerResponse = await requestOtp(api);
  assert.equal(newerResponse.status, 200);
  const newerChallenge = { ...api.repository.challenges.get("+919601197952") };
  assert.notEqual(newerChallenge.codeHash, olderChallenge.codeHash);

  rejectOlderSend(new Error("older Twilio send failed"));
  assert.equal((await olderRequest).status, 503);
  assert.deepEqual(api.repository.challenges.get("+919601197952"), newerChallenge);
});

test("OTP challenges expire and can be consumed only once", async (t) => {
  let clock = 1000;
  const api = await startApi(t, () => clock);
  await requestOtp(api);
  const expiredCode = api.otpProvider.sent.at(-1).code;
  clock += 10 * 60 * 1000 + 1;
  const expired = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: expiredCode }),
  });
  assert.equal(expired.status, 400);

  await requestOtp(api);
  const code = api.otpProvider.sent.at(-1).code;
  const verify = () => api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code }),
  });
  assert.equal((await verify()).status, 200);
  assert.equal((await verify()).status, 400);
});

test("the local fixed-code provider only works in explicit development mode", async (t) => {
  const apiModule = await import("../src/api.js");
  for (const env of [
    { NODE_ENV: "production", OTP_SECRET: "test-secret", PUBLIC_ORIGIN: "https://menu.example" },
    { NODE_ENV: "test", OTP_SECRET: "test-secret", PUBLIC_ORIGIN: "http://localhost" },
    { OTP_SECRET: "test-secret" },
  ]) {
    const repository = new MemoryRepository();
    const testProvider = Object.assign(makeOtpProvider(), { exposesTestCode: true, createCode: () => "123456" });
    const dispatch = apiModule.createApiHandler({ repository, otpProvider: testProvider, env });
    const response = await dispatch({
      method: "POST",
      url: "/api/auth/otp",
      headers: { origin: env.PUBLIC_ORIGIN || "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ phone: "9601197952" }),
      ip: "127.0.0.1",
    });
    assert.equal(response.statusCode, 503);
    assert.equal(testProvider.sent.length, 0);
  }
});

test("the local fixed-code provider works only in explicit development mode", async (t) => {
  const apiModule = await import("../src/api.js");
  const repository = new MemoryRepository();
  const testProvider = Object.assign(makeOtpProvider(), { exposesTestCode: true, createCode: () => "123456" });
  const dispatch = apiModule.createApiHandler({
    repository,
    otpProvider: testProvider,
    env: { NODE_ENV: "development", OTP_SECRET: "test-secret", PUBLIC_ORIGIN: "http://localhost" },
  });
  const response = await dispatch({
    method: "POST",
    url: "/api/auth/otp",
    headers: { origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify({ phone: "9601197952" }),
    ip: "127.0.0.1",
  });
  assert.equal(response.statusCode, 200);
  assert.equal((await JSON.parse(response.body)).testCode, "123456");
  assert.equal(testProvider.sent.length, 1);
});

test("wrong OTPs are limited and a verified OTP creates a session", async (t) => {
  const api = await startApi(t);
  await requestOtp(api);
  const verify = (phone, code) => api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, code }),
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await verify("9601197952", "000000")).status, 400);
  }
  assert.equal((await verify("9601197952", api.otpProvider.sent[0].code)).status, 400);

  const sessionCookie = await login(api, "9601197953");
  const session = await api.fetch("/api/session", { headers: { Cookie: sessionCookie } });
  assert.equal(session.status, 200);
  assert.deepEqual(await session.json(), { authenticated: true, customer: { phone: "+919601197953", name: "" }, isAdmin: false });
});

test("phone login stays signed in for 30 days and the cookie uses the same lifetime", async (t) => {
  let currentTime = 1_800_000_000_000;
  const api = await startApi(t, () => currentTime);
  await requestOtp(api, "9601197953");
  const code = api.otpProvider.sent.at(-1).code;
  const response = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197953", code }),
  });

  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie"), /Max-Age=2592000/);
  const cookie = response.headers.get("set-cookie").split(";")[0];
  const savedSession = [...api.repository.sessions.values()][0];
  assert.equal(savedSession.expiresAt - savedSession.createdAt, 30 * 24 * 60 * 60 * 1000);

  currentTime = savedSession.expiresAt - 1;
  assert.equal((await api.fetch("/api/session", { headers: { Cookie: cookie } })).status, 200);
  currentTime = savedSession.expiresAt;
  assert.deepEqual(
    await (await api.fetch("/api/session", { headers: { Cookie: cookie } })).json(),
    { authenticated: false, customer: null, isAdmin: false },
  );
});

test("parallel OTP guesses atomically stop at the maximum attempt count", async (t) => {
  const api = await startApi(t);
  await requestOtp(api);
  const staleChallenge = { ...api.repository.challenges.get("+919601197952") };
  let waitingReads = 0;
  let releaseReads;
  const allReadsStarted = new Promise((resolve) => { releaseReads = resolve; });
  api.repository.getOtpChallenge = async () => {
    waitingReads += 1;
    if (waitingReads === 20) releaseReads();
    await allReadsStarted;
    return { ...staleChallenge };
  };

  const guesses = await Promise.all(Array.from({ length: 20 }, () => api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: "000000" }),
  })));

  assert.equal(guesses.every(({ status }) => status === 400), true);
  assert.equal(api.repository.challenges.get("+919601197952").attempts, 5);
  const correctAfterLimit = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: api.otpProvider.sent[0].code }),
  });
  assert.equal(correctAfterLimit.status, 400);
  assert.equal(correctAfterLimit.headers.get("set-cookie"), null);
});

test("admin OTP login is restricted to the configured administrator phone", async (t) => {
  const api = await startApi(t);

  const deniedRequest = await requestOtp(api, "9601197953", "admin");
  assert.equal(deniedRequest.status, 403);
  assert.equal(api.otpProvider.sent.length, 0);
  assert.equal(api.repository.challenges.has("+919601197953"), false);

  const customerRequest = await requestOtp(api, "9601197953");
  assert.equal(customerRequest.status, 200, "ordinary customer login should remain available");
  const customerCode = api.otpProvider.sent.at(-1).code;
  const deniedVerify = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197953", code: customerCode, purpose: "admin" }),
  });
  assert.equal(deniedVerify.status, 403);
  assert.equal(deniedVerify.headers.get("set-cookie"), null);

  const adminRequest = await requestOtp(api, "9601197952", "admin");
  assert.equal(adminRequest.status, 200);
  const adminCode = api.otpProvider.sent.at(-1).code;
  const adminVerify = await api.fetch("/api/auth/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: "9601197952", code: adminCode, purpose: "admin" }),
  });
  assert.equal(adminVerify.status, 200);
  const session = await api.fetch("/api/session", {
    headers: { Cookie: adminVerify.headers.get("set-cookie").split(";")[0] },
  });
  assert.equal((await session.json()).isAdmin, true);
});

test("checkout requires a session and stores server-priced orders", async (t) => {
  const api = await startApi(t);
  const orderBody = { customerName: "Manoj", deliveryAddress: "Ward 13, Sikar, Rajasthan", items: [{ id: "tea", quantity: 2, price: 1 }] };
  const guestResponse = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(orderBody),
  });
  assert.equal(guestResponse.status, 401);

  const cookie = await login(api);
  const orderResponse = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(orderBody),
  });
  assert.equal(orderResponse.status, 201);
  const order = await orderResponse.json();
  assert.equal(order.order.totalPaise, 3000);
  assert.equal(order.order.items[0].unitPricePaise, 1500);
  assert.equal(order.order.status, "Order Received");

  const history = await api.fetch("/api/orders", { headers: { Cookie: cookie } });
  assert.equal(history.status, 200);
  assert.equal((await history.json()).orders.length, 1);
});

test("checkout idempotency returns the original order for an identical customer request", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  const request = {
    idempotencyKey: "018f3b15-7ca4-7c20-b1e0-17a92a35c901",
    customerName: "Manoj",
    deliveryAddress: "Ward 13, Sikar, Rajasthan",
    items: [{ id: "tea", quantity: 2 }],
  };

  const first = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(request),
  });
  assert.equal(first.status, 201);
  const firstOrder = (await first.json()).order;

  const replay = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ ...request, items: [{ quantity: 2, id: "tea" }] }),
  });
  assert.equal(replay.status, 200);
  const replayOrder = (await replay.json()).order;
  assert.equal(replayOrder.id, firstOrder.id);
  assert.equal(api.repository.orders.size, 1);
});

test("delivery checkout keeps the deployed idempotency fingerprint format", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  const response = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      idempotencyKey: "018f3b15-7ca4-7c20-b1e0-17a92a35c909",
      customerName: "Manoj Kumar Bajiya",
      deliveryAddress: "Ward 13, Sikar, Rajasthan",
      items: [{ id: "tea", quantity: 2 }, { id: "vada", quantity: 1 }],
    }),
  });

  assert.equal(response.status, 201);
  const order = (await response.json()).order;
  assert.equal(
    api.repository.orders.get(order.id).idempotencyFingerprint,
    "4418a16dc4517edc8b76db516af035bbf09e2a2c45aff8af3d5f811544630327",
  );
});

test("checkout idempotency normalizes customer-name whitespace like the browser tracker", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  const request = {
    idempotencyKey: "018f3b15-7ca4-7c20-b1e0-17a92a35c904",
    customerName: "Manoj   Kumar",
    deliveryAddress: "Ward 13, Sikar, Rajasthan",
    items: [{ id: "tea", quantity: 1 }],
  };

  const first = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(request),
  });
  assert.equal(first.status, 201);

  const replay = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ ...request, customerName: "  Manoj Kumar  " }),
  });
  assert.equal(replay.status, 200);
  assert.equal(api.repository.orders.size, 1);
});

test("checkout idempotency rejects reusing a customer key for changed order data", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  const idempotencyKey = "018f3b15-7ca4-7c20-b1e0-17a92a35c902";
  const base = {
    idempotencyKey,
    customerName: "Manoj",
    deliveryAddress: "Ward 13, Sikar, Rajasthan",
    items: [{ id: "tea", quantity: 1 }],
  };
  assert.equal((await api.fetch("/api/orders", {
    method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(base),
  })).status, 201);

  const changed = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ ...base, items: [{ id: "tea", quantity: 2 }] }),
  });
  assert.equal(changed.status, 409);
  assert.deepEqual(await changed.json(), { error: "This checkout key was already used for a different order." });
  assert.equal(api.repository.orders.size, 1);
});

test("checkout idempotency keys are scoped to the signed-in customer", async (t) => {
  const api = await startApi(t);
  const firstCookie = await login(api, "9601197952");
  const secondCookie = await login(api, "9601197953");
  const body = {
    idempotencyKey: "018f3b15-7ca4-7c20-b1e0-17a92a35c903",
    customerName: "Customer",
    deliveryAddress: "Ward 13, Sikar, Rajasthan",
    items: [{ id: "tea", quantity: 1 }],
  };

  const first = await api.fetch("/api/orders", {
    method: "POST", headers: { "Content-Type": "application/json", Cookie: firstCookie }, body: JSON.stringify(body),
  });
  const second = await api.fetch("/api/orders", {
    method: "POST", headers: { "Content-Type": "application/json", Cookie: secondCookie }, body: JSON.stringify(body),
  });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(api.repository.orders.size, 2);
});

test("checkout rejects a stale displayed total with a fresh quote and creates no order", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  api.repository.settings = {
    isOpen: true,
    deliveryFee: 25,
    minimumOrder: 0,
    taxRateBps: 500,
    deliveryPincodes: [],
  };
  const request = {
    idempotencyKey: "018f3b15-7ca4-7c20-b1e0-17a92a35c904",
    expectedTotalPaise: 100,
    customerName: "Manoj",
    deliveryAddress: "Ward 13, Sikar, Rajasthan",
    items: [{ id: "tea", quantity: 1 }],
  };

  const stale = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(request),
  });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), {
    error: "Menu prices or delivery charges changed. Review the new total and place your order again.",
    code: "QUOTE_CHANGED",
    quote: { subtotalPaise: 1500, deliveryFeePaise: 2500, taxPaise: 75, totalPaise: 4075 },
  });
  assert.equal(api.repository.orders.size, 0);

  const accepted = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ ...request, expectedTotalPaise: 4075 }),
  });
  assert.equal(accepted.status, 201);
  assert.equal(api.repository.orders.size, 1);
});

test("checkout validates a supplied expected total as non-negative integer paise", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  const response = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      expectedTotalPaise: 14.5,
      customerName: "Manoj",
      deliveryAddress: "Ward 13, Sikar, Rajasthan",
      items: [{ id: "tea", quantity: 1 }],
    }),
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Expected order total must be sent in whole paise." });
  assert.equal(api.repository.orders.size, 0);
});

test("orders validate delivery details and a customer cannot read another customer's orders", async (t) => {
  const api = await startApi(t);
  const firstCookie = await login(api, "9601197952");
  const invalid = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: firstCookie },
    body: JSON.stringify({ customerName: "M", deliveryAddress: "", items: [] }),
  });
  assert.equal(invalid.status, 400);

  const secondCookie = await login(api, "9601197953");
  const response = await api.fetch("/api/orders", { headers: { Cookie: secondCookie } });
  assert.deepEqual(await response.json(), { orders: [] });
});

test("logout removes the session and clears the cookie", async (t) => {
  const api = await startApi(t);
  const cookie = await login(api);
  const response = await api.fetch("/api/auth/logout", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: "{}",
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  const session = await api.fetch("/api/session", { headers: { Cookie: cookie } });
  assert.deepEqual(await session.json(), { authenticated: false, customer: null, isAdmin: false });
});

test("order status can advance through the authenticated admin API", async (t) => {
  const api = await startApi(t);
  const adminToken = "a-secret-order-status-token-long-enough-for-tests";
  const customerCookie = await login(api, "9601197953");
  const orderResponse = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: customerCookie },
    body: JSON.stringify({ customerName: "Manoj", deliveryAddress: "Ward 13, Sikar, Rajasthan", items: [{ id: "tea", quantity: 1 }] }),
  });
  const { order } = await orderResponse.json();

  const denied = await api.fetch(`/api/admin/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token" },
    body: JSON.stringify({ status: "Preparing" }),
  });
  assert.equal(denied.status, 401);

  const tokenDenied = await api.fetch(`/api/admin/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "Preparing" }),
  });
  assert.equal(tokenDenied.status, 401);
  assert.equal(api.repository.orders.get(order.id).status, "Order Received");

  const nonAdminDenied = await api.fetch(`/api/admin/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: customerCookie, Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: "Preparing" }),
  });
  assert.equal(nonAdminDenied.status, 403);
  assert.equal(api.repository.orders.get(order.id).status, "Order Received");

  const adminCookie = await login(api);
  const skipped = await api.fetch(`/api/admin/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({ status: "Out for Delivery" }),
  });
  assert.equal(skipped.status, 409);

  for (const status of ["Preparing", "Out for Delivery", "Delivered"]) {
    const response = await api.fetch(`/api/admin/orders/${order.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({ status }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).order.status, status);
  }
  const cannotCancel = await api.fetch(`/api/orders/${order.id}`, {
    method: "DELETE",
    headers: { Cookie: customerCookie },
  });
  assert.equal(cannotCancel.status, 409);
});

test("a customer can cancel their own order only before it starts preparing", async (t) => {
  const api = await startApi(t);
  const ownerCookie = await login(api, "9601197952");
  const otherCookie = await login(api, "9601197953");
  const created = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: ownerCookie },
    body: JSON.stringify({ customerName: "Manoj", deliveryAddress: "Ward 13, Sikar, Rajasthan", items: [{ id: "tea", quantity: 1 }] }),
  });
  const { order } = await created.json();

  const otherRead = await api.fetch(`/api/orders/${order.id}`, { headers: { Cookie: otherCookie } });
  assert.equal(otherRead.status, 404);
  const ownerRead = await api.fetch(`/api/orders/${order.id}`, { headers: { Cookie: ownerCookie } });
  assert.equal(ownerRead.status, 200);
  assert.equal((await ownerRead.json()).order.id, order.id);

  const otherDelete = await api.fetch(`/api/orders/${order.id}`, {
    method: "DELETE",
    headers: { Cookie: otherCookie },
  });
  assert.equal(otherDelete.status, 404);

  const ownerDelete = await api.fetch(`/api/orders/${order.id}`, {
    method: "DELETE",
    headers: { Cookie: ownerCookie },
  });
  assert.equal(ownerDelete.status, 204);
  const remaining = await api.fetch("/api/orders", { headers: { Cookie: ownerCookie } });
  const orders = (await remaining.json()).orders;
  assert.equal(orders.length, 1);
  assert.equal(orders[0].status, "Cancelled");
});

test("an authenticated admin can cancel an active order but cannot cancel a delivered order", async (t) => {
  const api = await startApi(t);
  const customerCookie = await login(api, "9601197953");
  const adminCookie = await login(api);
  const createOrder = async () => {
    const response = await api.fetch("/api/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: customerCookie },
      body: JSON.stringify({ customerName: "Manoj", deliveryAddress: "Ward 13, Sikar, Rajasthan", items: [{ id: "tea", quantity: 1 }] }),
    });
    return (await response.json()).order;
  };

  const active = await createOrder();
  const prepared = await api.fetch(`/api/admin/orders/${active.id}/status`, {
    method: "PATCH", headers: { "Content-Type": "application/json", Cookie: adminCookie }, body: JSON.stringify({ status: "Preparing" }),
  });
  assert.equal(prepared.status, 200);
  const cancelled = await api.fetch(`/api/admin/orders/${active.id}`, { method: "DELETE", headers: { Cookie: adminCookie } });
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).order.status, "Cancelled");

  const delivered = await createOrder();
  for (const status of ["Preparing", "Out for Delivery", "Delivered"]) {
    await api.fetch(`/api/admin/orders/${delivered.id}/status`, {
      method: "PATCH", headers: { "Content-Type": "application/json", Cookie: adminCookie }, body: JSON.stringify({ status }),
    });
  }
  const rejected = await api.fetch(`/api/admin/orders/${delivered.id}`, { method: "DELETE", headers: { Cookie: adminCookie } });
  assert.equal(rejected.status, 409);
});

test("health checks the database connection before reporting ready", async (t) => {
  const api = await startApi(t);
  const healthy = await api.fetch("/api/health");
  assert.equal(healthy.status, 200);
  assert.deepEqual(await healthy.json(), { ok: true, database: "connected" });
  assert.equal(api.repository.pingCount, 1);

  api.repository.ping = async () => { throw new Error("database unavailable"); };
  const unavailable = await api.fetch("/api/health");
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { ok: false, database: "unavailable" });
});

test("OTP throttling uses the shared repository limiter", async (t) => {
  const api = await startApi(t);
  const response = await requestOtp(api, "9601197953");
  assert.equal(response.status, 200);
  assert.equal(api.repository.otpRateLimitCalls.length, 1);
  assert.equal(api.repository.otpRateLimitCalls[0].phone, "+919601197953");
  assert.equal(api.repository.otpRateLimitCalls[0].phoneLimit, 3);

  api.repository.consumeOtpRequestRateLimit = async () => ({ allowed: false, phoneAllowed: false, ipAllowed: true });
  const limited = await requestOtp(api, "9601197954");
  assert.equal(limited.status, 429);
});

test("forwarded client IPs are trusted only in explicit production proxy mode", async (t) => {
  const request = (api, phone, headers = {}, socket = { remoteAddress: "10.0.0.9" }) => api.dispatch({
    method: "POST",
    url: "/api/auth/otp",
    headers: { origin: "http://localhost", "content-type": "application/json", ...headers },
    body: JSON.stringify({ phone }),
    socket,
  });

  const local = await startApi(t, Date.now, { env: { NODE_ENV: "development", TRUST_PROXY: "true" } });
  await request(local, "9601197953", { "x-forwarded-for": "198.51.100.10" });
  assert.equal(local.repository.otpRateLimitCalls.at(-1).ip, "10.0.0.9", "local clients must not spoof their rate-limit identity");

  const productionWithoutTrust = await startApi(t, Date.now, { env: { NODE_ENV: "production" } });
  await request(productionWithoutTrust, "9601197954", { "x-forwarded-for": "198.51.100.11" });
  assert.equal(productionWithoutTrust.repository.otpRateLimitCalls.at(-1).ip, "10.0.0.9");

  const trustedProduction = await startApi(t, Date.now, { env: { NODE_ENV: "production", TRUST_PROXY: "true" } });
  await request(trustedProduction, "9601197955", { "x-forwarded-for": "192.0.2.250, 198.51.100.12" });
  assert.equal(trustedProduction.repository.otpRateLimitCalls.at(-1).ip, "198.51.100.12", "use the address appended by the single trusted proxy, not a spoofed leftmost value");
});

test("production mutations require the exact configured Origin, including admin routes", async (t) => {
  const api = await startApi(t, Date.now, { env: { NODE_ENV: "production", PUBLIC_ORIGIN: undefined, RENDER_EXTERNAL_URL: "https://street-food-menu-app.onrender.com" } });
  const adminCookie = await login(api);
  const result = await api.dispatch({
    method: "POST",
    url: "/api/admin/menu",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "Origin Test", category: "snacks", description: "", price: 20 }),
    ip: "127.0.0.1",
  });
  assert.equal(result.statusCode, 403);
  assert.deepEqual(JSON.parse(result.body), { error: "This request did not come from the menu site." });
});

test("order lifecycle changes publish private real-time events", async (t) => {
  const events = [];
  const api = await startApi(t, Date.now, { eventBroker: { publish: (event) => events.push(event) } });
  const customerCookie = await login(api, "9601197953");
  const created = await api.fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: customerCookie },
    body: JSON.stringify({ customerName: "Customer", deliveryAddress: "Ward 13, Sikar, Rajasthan", items: [{ id: "tea", quantity: 1 }] }),
  });
  const { order } = await created.json();
  assert.equal(events.at(-1).type, "order.created");
  assert.equal(events.at(-1).customerId, order.customerId);
  assert.equal(events.at(-1).order.id, order.id);

  const adminCookie = await login(api);
  await api.fetch(`/api/admin/orders/${order.id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({ status: "Preparing" }),
  });
  assert.equal(events.at(-1).type, "order.status_updated");
  assert.equal(events.at(-1).order.status, "Preparing");
});

test("authenticated customers can open a private server-sent event stream", async (t) => {
  const eventBroker = new OrderEventBroker();
  const api = await startApi(t, Date.now, { eventBroker });
  assert.equal(typeof api.dispatch.openEventStream, "function");

  const makeResponse = () => Object.assign(new EventEmitter(), {
    statusCode: 0,
    headers: {},
    body: "",
    ended: false,
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    write(chunk) { this.body += String(chunk); return true; },
    end(chunk = "") { this.body += String(chunk); this.ended = true; },
  });

  const denied = makeResponse();
  await api.dispatch.openEventStream({ headers: {} }, denied);
  assert.equal(denied.statusCode, 401);
  assert.equal(denied.ended, true);

  const customerCookie = await login(api, "9601197953");
  const stream = makeResponse();
  await api.dispatch.openEventStream({ headers: { cookie: customerCookie } }, stream);
  assert.equal(stream.statusCode, 200);
  assert.equal(stream.headers["content-type"], "text/event-stream; charset=utf-8");
  assert.match(stream.body, /event: ready/);

  eventBroker.publish({ type: "order.status_updated", customerId: "customer-1", order: { id: "order-1", status: "Preparing" } });
  assert.match(stream.body, /event: order\.status_updated/);
  assert.match(stream.body, /"status":"Preparing"/);

  stream.emit("close");
  const closedBody = stream.body;
  eventBroker.publish({ type: "order.status_updated", customerId: "customer-1", order: { id: "order-1", status: "Delivered" } });
  assert.equal(stream.body, closedBody);
});

test("server-sent event streams revalidate their session and close after logout", async (t) => {
  const scheduled = [];
  const timers = {
    setInterval(callback, delay) {
      const timer = { callback, delay, cleared: false, unref() {} };
      scheduled.push(timer);
      return timer;
    },
    clearInterval(timer) { timer.cleared = true; },
  };
  const eventBroker = new OrderEventBroker();
  const api = await startApi(t, Date.now, { eventBroker, timers });
  const cookie = await login(api, "9601197953");
  const stream = Object.assign(new EventEmitter(), {
    statusCode: 0,
    headers: {},
    body: "",
    ended: false,
    writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
    write(chunk) { this.body += String(chunk); return true; },
    end(chunk = "") { this.body += String(chunk); this.ended = true; },
  });

  await api.dispatch.openEventStream({ headers: { cookie } }, stream);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].delay, 25_000);

  await api.fetch("/api/auth/logout", {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  await scheduled[0].callback();

  assert.equal(stream.ended, true);
  assert.equal(scheduled[0].cleared, true);
  assert.match(stream.body, /event: session\.expired/);
  const bodyAfterExpiry = stream.body;
  eventBroker.publish({ type: "order.status_updated", customerId: "customer-1", order: { id: "order-1" } });
  assert.equal(stream.body, bodyAfterExpiry);
});
