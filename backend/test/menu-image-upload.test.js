import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createApiHandler, createHttpApiHandler } from "../src/api.js";

const SOURCE_JPEG_URL = new URL("../../frontend/public/assets/menu/garlic-vadapav.jpg", import.meta.url);
const SOURCE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2pYcAAAAASUVORK5CYII=", "base64");
const SOURCE_WEBP = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89", "base64");
const ADMIN_PHONE = "+919601197952";
const PUBLIC_ORIGIN = "http://localhost";

class ImageRepository {
  constructor() {
    this.menu = [{
      id: "tea",
      name: "Tea",
      category: "drinks",
      description: "A warm cup of tea.",
      pricePaise: 1500,
      image: null,
      active: true,
      availableForOrder: true,
    }];
    this.images = new Map();
    this.latestImageVersions = new Map();
    this.customers = new Map();
    this.challenges = new Map();
    this.sessions = new Map();
    this.auditLog = [];
  }

  async listAllMenuItems() { return this.menu.map((item) => ({ ...item })); }
  async listMenuItems() { return this.menu.map((item) => ({ ...item })); }
  async createMenuItem(item) { this.menu.push(item); return item; }
  async updateMenuItem(id, updates) {
    const item = this.menu.find((entry) => entry.id === id);
    if (!item) return null;
    Object.assign(item, updates);
    return item;
  }
  async saveMenuImage(id, image) {
    this.images.set(`${id}:${image.etag}`, image);
    this.latestImageVersions.set(id, image.etag);
    await this.afterImageSaved?.(id, image);
    return image;
  }
  async getMenuImage(id, etag = null) {
    const version = etag || this.latestImageVersions.get(id);
    return version ? this.images.get(`${id}:${version}`) || null : null;
  }
  async activatePendingMenuItemWithImage(id, updates) {
    const item = this.menu.find((entry) => entry.id === id);
    if (!item || item.pendingImage !== true || item.active !== false) return null;
    Object.assign(item, updates);
    return item;
  }
  async recordAudit(entry) { this.auditLog.push(entry); }
  async consumeOtpRequestRateLimit() { return { allowed: true, phoneAllowed: true, ipAllowed: true }; }
  async createOtpChallenge(challenge) { this.challenges.set(challenge.phone, challenge); }
  async reserveOtpAttempt({ phone, purpose, now, maxAttempts }) {
    const challenge = this.challenges.get(phone);
    if (!challenge || challenge.purpose !== purpose || challenge.expiresAt <= now || challenge.attempts >= maxAttempts) return null;
    challenge.attempts += 1;
    return { ...challenge };
  }
  async consumeOtpChallenge({ phone, codeHash, purpose, createdAt, now, reservedAttempt, maxAttempts }) {
    const challenge = this.challenges.get(phone);
    if (!challenge || challenge.codeHash !== codeHash || challenge.purpose !== purpose
      || challenge.createdAt !== createdAt || challenge.expiresAt <= now
      || challenge.attempts < reservedAttempt || challenge.attempts > maxAttempts) return false;
    this.challenges.delete(phone);
    return true;
  }
  async findOrCreateCustomer(phone) {
    if (!this.customers.has(phone)) this.customers.set(phone, { id: phone, phone, name: "" });
    return this.customers.get(phone);
  }
  async createSession(session) { this.sessions.set(session.tokenHash, session); }
  async findSession(tokenHash, now) {
    const session = this.sessions.get(tokenHash);
    if (!session || session.expiresAt <= now) return null;
    return { ...session, customer: this.customers.get(session.customerId) };
  }
}

function createOtpProvider() {
  return {
    sent: [],
    isConfigured: true,
    createCode: () => "123456",
    async sendCode(phone, code) { this.sent.push({ phone, code }); },
  };
}

function apiOptions(repository, otpProvider) {
  return {
    repository,
    otpProvider,
    env: {
      NODE_ENV: "test",
      OTP_SECRET: "test-only-secret",
      ADMIN_PHONE,
      PUBLIC_ORIGIN,
    },
    now: () => 10_000,
  };
}

async function signIn(dispatch, repository, otpProvider, phone = ADMIN_PHONE, purpose = "customer") {
  const nationalPhone = phone.slice(-10);
  const otp = await dispatchRequest(dispatch, "/api/auth/otp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone: nationalPhone, purpose }),
  });
  assert.equal(otp.status, 200);
  assert.equal(otpProvider.sent.at(-1).code, "123456");

  const verified = await dispatchRequest(dispatch, "/api/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone: nationalPhone, code: "123456", purpose }),
  });
  assert.equal(verified.status, 200);
  assert.equal(repository.sessions.size, 1);
  return verified.headers["set-cookie"].split(";")[0];
}

async function dispatchRequest(dispatch, path, options = {}) {
  const output = await dispatch({
    method: options.method || "GET",
    url: path,
    headers: { origin: PUBLIC_ORIGIN, ...(options.headers || {}) },
    body: options.body || "",
    ip: "127.0.0.1",
  });
  return {
    status: output.statusCode,
    headers: output.headers,
    body: output.body,
    json: () => JSON.parse(Buffer.isBuffer(output.body) ? output.body.toString("utf8") : output.body),
  };
}

test("an administrator can upload a real menu image and the public image URL serves the validated bytes", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const adminCookie = await signIn(dispatch, repository, otpProvider);
  const source = await readFile(SOURCE_JPEG_URL);

  const uploaded = await dispatchRequest(dispatch, "/api/admin/menu/tea/image", {
    method: "PUT",
    headers: { cookie: adminCookie, "content-type": "image/jpeg" },
    body: source,
  });

  assert.equal(uploaded.status, 200);
  const { item } = uploaded.json();
  assert.match(item.image, /^\/api\/menu-images\/tea\?v=[a-f0-9]{64}$/);
  const version = new URL(item.image, PUBLIC_ORIGIN).searchParams.get("v");
  const savedImage = await repository.getMenuImage("tea", version);
  assert.equal(savedImage.contentType, "image/jpeg");
  assert.deepEqual(savedImage.data, source);

  const publicImage = await dispatchRequest(dispatch, item.image);
  assert.equal(publicImage.status, 200);
  assert.equal(publicImage.headers["content-type"], "image/jpeg");
  assert.equal(publicImage.headers["x-content-type-options"], "nosniff");
  assert.equal(publicImage.headers["cache-control"], "public, max-age=31536000, immutable");
  assert.equal(publicImage.headers.etag, `"${savedImage.etag}"`);
  assert.deepEqual(publicImage.body, savedImage.data);
  const unversioned = await dispatchRequest(dispatch, "/api/menu-images/tea");
  assert.equal(unversioned.headers["cache-control"], "no-cache");
  assert.equal(repository.auditLog.at(-1).action, "menu.image_updated");
  assert.equal(repository.auditLog.at(-1).targetId, "tea");
  assert.equal("data" in repository.auditLog.at(-1).after, false, "audit records must not copy image bytes");
});

test("versioned menu image URLs keep serving their original bytes after a replacement", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const adminCookie = await signIn(dispatch, repository, otpProvider);
  const jpeg = await readFile(SOURCE_JPEG_URL);

  const first = await dispatchRequest(dispatch, "/api/admin/menu/tea/image", {
    method: "PUT",
    headers: { cookie: adminCookie, "content-type": "image/jpeg" },
    body: jpeg,
  });
  const firstUrl = first.json().item.image;
  const second = await dispatchRequest(dispatch, "/api/admin/menu/tea/image", {
    method: "PUT",
    headers: { cookie: adminCookie, "content-type": "image/png" },
    body: SOURCE_PNG,
  });
  const secondUrl = second.json().item.image;
  assert.notEqual(firstUrl, secondUrl);

  const original = await dispatchRequest(dispatch, firstUrl);
  assert.equal(original.status, 200);
  assert.equal(original.headers["content-type"], "image/jpeg");
  assert.deepEqual(original.body, jpeg);
  const replacement = await dispatchRequest(dispatch, secondUrl);
  assert.equal(replacement.headers["content-type"], "image/png");
  assert.deepEqual(replacement.body, SOURCE_PNG);
});

test("a new menu item stays hidden until its required image has been uploaded", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const adminCookie = await signIn(dispatch, repository, otpProvider);
  const source = await readFile(SOURCE_JPEG_URL);

  const created = await dispatchRequest(dispatch, "/api/admin/menu", {
    method: "POST",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "New Vadapav", category: "vadapav", description: "Freshly made.", price: 35 }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.json().item.active, false);
  assert.equal(created.json().item.availableForOrder, false);
  assert.equal(created.json().item.pendingImage, true);
  assert.equal((await dispatchRequest(dispatch, "/api/menu")).json().items.some((item) => item.id === "new-vadapav"), false);

  const prematureRestore = await dispatchRequest(dispatch, "/api/admin/menu/new-vadapav", {
    method: "PATCH",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ active: true }),
  });
  assert.equal(prematureRestore.status, 409);

  const uploaded = await dispatchRequest(dispatch, "/api/admin/menu/new-vadapav/image", {
    method: "PUT",
    headers: { cookie: adminCookie, "content-type": "image/jpeg" },
    body: source,
  });
  assert.equal(uploaded.status, 200);
  assert.equal(uploaded.json().item.active, true);
  assert.equal(uploaded.json().item.availableForOrder, true);
  assert.equal(uploaded.json().item.pendingImage, false);
  assert.equal((await dispatchRequest(dispatch, "/api/menu")).json().items.some((item) => item.id === "new-vadapav"), true);
});

test("a stale image upload cannot reactivate a draft whose state changed during the upload", async () => {
  const repository = new ImageRepository();
  repository.menu[0].active = false;
  repository.menu[0].availableForOrder = false;
  repository.menu[0].pendingImage = true;
  repository.afterImageSaved = () => { repository.menu[0].pendingImage = false; };
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const adminCookie = await signIn(dispatch, repository, otpProvider);
  const source = await readFile(SOURCE_JPEG_URL);

  const response = await dispatchRequest(dispatch, "/api/admin/menu/tea/image", {
    method: "PUT",
    headers: { cookie: adminCookie, "content-type": "image/jpeg" },
    body: source,
  });
  assert.equal(response.status, 409);
  assert.equal(repository.menu[0].active, false);
  assert.equal(repository.menu[0].image, null);
});

test("menu image uploads require the allowlisted administrator", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const source = await readFile(SOURCE_JPEG_URL);

  const guest = await dispatchRequest(dispatch, "/api/admin/menu/tea/image", {
    method: "PUT",
    headers: { "content-type": "image/jpeg" },
    body: source,
  });
  assert.equal(guest.status, 401);

  const ordinaryCookie = await signIn(dispatch, repository, otpProvider, "+919601197953");
  const ordinary = await dispatchRequest(dispatch, "/api/admin/menu/tea/image", {
    method: "PUT",
    headers: { cookie: ordinaryCookie, "content-type": "image/jpeg" },
    body: source,
  });
  assert.equal(ordinary.status, 403);
  assert.equal(repository.images.size, 0);
});

test("menu image uploads enforce the configured same-origin boundary", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const adminCookie = await signIn(dispatch, repository, otpProvider);
  const source = await readFile(SOURCE_JPEG_URL);

  const response = await dispatchRequest(dispatch, "/api/admin/menu/tea/image", {
    method: "PUT",
    headers: { origin: "https://attacker.example", cookie: adminCookie, "content-type": "image/jpeg" },
    body: source,
  });
  assert.equal(response.status, 403);
  assert.equal(repository.images.size, 0);
});

test("menu image uploads accept validated PNG and WebP files without trusting their extensions", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const adminCookie = await signIn(dispatch, repository, otpProvider);

  for (const [contentType, source] of [["image/png", SOURCE_PNG], ["image/webp", SOURCE_WEBP]]) {
    const response = await dispatchRequest(dispatch, "/api/admin/menu/tea/image", {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": contentType },
      body: source,
    });
    assert.equal(response.status, 200, contentType);
    const version = new URL(response.json().item.image, PUBLIC_ORIGIN).searchParams.get("v");
    const saved = await repository.getMenuImage("tea", version);
    assert.equal(saved.contentType, contentType);
    assert.deepEqual(saved.data, source);
  }
});

test("menu image uploads reject empty, oversized, unsupported, mismatched, and invalid image bodies", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const adminCookie = await signIn(dispatch, repository, otpProvider);
  const source = await readFile(SOURCE_JPEG_URL);
  const hugeDimensions = Buffer.from(SOURCE_PNG);
  hugeDimensions.writeUInt32BE(10_000, 16);
  const cases = [
    { name: "empty", type: "image/jpeg", body: Buffer.alloc(0), status: 400 },
    { name: "oversized", type: "image/jpeg", body: Buffer.alloc(5 * 1024 * 1024 + 1, 1), status: 413 },
    { name: "unsupported", type: "image/gif", body: Buffer.from("GIF89a"), status: 415 },
    { name: "mismatched", type: "image/png", body: source, status: 415 },
    { name: "invalid", type: "image/jpeg", body: Buffer.from([0xff, 0xd8, 0xff, 0x00]), status: 415 },
    { name: "framed but malformed JPEG", type: "image/jpeg", body: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, 0xd9]), status: 415 },
    { name: "unsafe decoded dimensions", type: "image/png", body: hugeDimensions, status: 415 },
  ];

  for (const testCase of cases) {
    const response = await dispatchRequest(dispatch, "/api/admin/menu/tea/image", {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": testCase.type },
      body: testCase.body,
    });
    assert.equal(response.status, testCase.status, testCase.name);
  }
  assert.equal(repository.images.size, 0);
});

test("menu JSON mutations cannot bypass the required binary image upload", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const adminCookie = await signIn(dispatch, repository, otpProvider);

  const created = await dispatchRequest(dispatch, "/api/admin/menu", {
    method: "POST",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "Remote Image", category: "snacks", description: "", price: 20, image: "https://example.com/item.jpg" }),
  });
  assert.equal(created.status, 400);

  const patched = await dispatchRequest(dispatch, "/api/admin/menu/tea", {
    method: "PATCH",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ image: "https://example.com/item.jpg" }),
  });
  assert.equal(patched.status, 400);
});

test("menu image endpoints return not found for missing menu items and missing image records", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const dispatch = createApiHandler(apiOptions(repository, otpProvider));
  const adminCookie = await signIn(dispatch, repository, otpProvider);
  const source = await readFile(SOURCE_JPEG_URL);

  const upload = await dispatchRequest(dispatch, "/api/admin/menu/missing/image", {
    method: "PUT",
    headers: { cookie: adminCookie, "content-type": "image/jpeg" },
    body: source,
  });
  assert.equal(upload.status, 404);
  assert.equal((await dispatchRequest(dispatch, "/api/menu-images/missing")).status, 404);
});

test("the HTTP adapter permits image uploads above the JSON limit while retaining the 16 KB JSON cap", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  const options = apiOptions(repository, otpProvider);
  const dispatch = createApiHandler(options);
  const cookie = await signIn(dispatch, repository, otpProvider);
  const source = await readFile(SOURCE_JPEG_URL);
  assert.ok(source.length > 16 * 1024);

  const request = Readable.from([source]);
  Object.assign(request, {
    method: "PUT",
    url: "/api/admin/menu/tea/image",
    headers: { origin: PUBLIC_ORIGIN, cookie, "content-type": "image/jpeg" },
    socket: { remoteAddress: "127.0.0.1" },
  });
  const response = {
    statusCode: 0,
    headers: {},
    body: null,
    writeHead(statusCode, headers) { this.statusCode = statusCode; this.headers = headers; },
    end(body = "") { this.body = body; },
  };
  await createHttpApiHandler(options)(request, response);
  assert.equal(response.statusCode, 200);

  const oversizedJsonRequest = Readable.from([Buffer.alloc(16 * 1024 + 1, 0x20)]);
  Object.assign(oversizedJsonRequest, {
    method: "POST",
    url: "/api/auth/otp",
    headers: { origin: PUBLIC_ORIGIN, "content-type": "application/json" },
    socket: { remoteAddress: "127.0.0.1" },
  });
  const oversizedJsonResponse = {
    statusCode: 0,
    headers: {},
    body: null,
    writeHead(statusCode, headers) { this.statusCode = statusCode; this.headers = headers; },
    end(body = "") { this.body = body; },
  };
  await createHttpApiHandler(options)(oversizedJsonRequest, oversizedJsonResponse);
  assert.equal(oversizedJsonResponse.statusCode, 413);
});

test("the HTTP adapter rejects unauthorized image uploads before buffering their bodies", async () => {
  const repository = new ImageRepository();
  const otpProvider = createOtpProvider();
  let bodyRead = false;
  const request = {
    method: "PUT",
    url: "/api/admin/menu/tea/image",
    headers: { origin: PUBLIC_ORIGIN, "content-type": "image/jpeg" },
    socket: { remoteAddress: "127.0.0.1" },
    async *[Symbol.asyncIterator]() {
      bodyRead = true;
      yield Buffer.alloc(1024 * 1024, 1);
    },
  };
  const response = {
    statusCode: 0,
    headers: {},
    body: null,
    writeHead(statusCode, headers) { this.statusCode = statusCode; this.headers = headers; },
    end(body = "") { this.body = body; },
  };

  await createHttpApiHandler(apiOptions(repository, otpProvider))(request, response);
  assert.equal(response.statusCode, 401);
  assert.equal(bodyRead, false);
});
