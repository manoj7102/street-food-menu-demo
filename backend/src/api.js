import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { isIP } from "node:net";

const SESSION_COOKIE = "street_food_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const MAX_JSON_BYTES = 16 * 1024;
const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 8192;
const MAX_IMAGE_PIXELS = 25_000_000;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const ORDER_STATUSES = ["Order Received", "Preparing", "Out for Delivery", "Delivered"];
const MENU_CATEGORIES = new Set(["vadapav", "snacks", "drinks", "sandwiches"]);
const PRINT_FULFILLMENT_TYPES = new Set(["parcel", "dine-in"]);
const DEFAULT_STORE_SETTINGS = Object.freeze({
  revision: 0,
  isOpen: true,
  customerOrderingEnabled: true,
  deliveryFee: 0,
  minimumOrder: 0,
  taxRateBps: 0,
  deliveryPincodes: [],
});

class WindowLimiter {
  constructor({ limit, windowMs, now }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.entries = new Map();
  }

  allow(key) {
    const timestamp = this.now();
    if (this.entries.size > 10000) {
      for (const [entryKey, entries] of this.entries) {
        const active = entries.filter((entry) => timestamp - entry < this.windowMs);
        if (active.length) this.entries.set(entryKey, active);
        else this.entries.delete(entryKey);
      }
    }
    const recent = (this.entries.get(key) || []).filter((entry) => timestamp - entry < this.windowMs);
    if (recent.length >= this.limit) {
      this.entries.set(key, recent);
      return false;
    }
    recent.push(timestamp);
    this.entries.set(key, recent);
    return true;
  }
}

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    ...headers,
  });
  response.end(status === 204 ? "" : JSON.stringify(body));
}

function sendImage(response, image, requestHeaders = {}, immutable = false) {
  const quotedEtag = `"${image.etag}"`;
  const headers = {
    "content-type": image.contentType,
    "content-length": String(image.data.length),
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    etag: quotedEtag,
    "cross-origin-resource-policy": "same-origin",
    "x-content-type-options": "nosniff",
  };
  if (requestHeaders["if-none-match"] === quotedEtag) {
    response.writeHead(304, headers);
    response.end();
    return;
  }
  response.writeHead(200, headers);
  response.end(image.data);
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((piece) => {
    const separator = piece.indexOf("=");
    if (separator < 0) return ["", ""];
    try {
      return [piece.slice(0, separator).trim(), decodeURIComponent(piece.slice(separator + 1).trim())];
    } catch {
      return ["", ""];
    }
  }).filter(([name]) => name));
}

function cookieHeader(token, { production, maxAge }) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${production ? "; Secure" : ""}`;
}

function hash(value, secret) {
  return createHmac("sha256", secret).update(value).digest("hex");
}

function hashesMatch(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  return timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function normalizeIpAddress(value) {
  if (typeof value !== "string") return null;
  let candidate = value.trim();
  if (candidate.startsWith("::ffff:") && isIP(candidate.slice(7)) === 4) candidate = candidate.slice(7);
  const zoneIndex = candidate.indexOf("%");
  if (zoneIndex >= 0) candidate = candidate.slice(0, zoneIndex);
  return isIP(candidate) ? candidate : null;
}

function configuredProxyHops(env, production) {
  if (!production) return 0;
  const configured = String(env.TRUST_PROXY || "").trim().toLowerCase();
  if (configured === "true") return 1;
  if (!/^\d+$/.test(configured)) return 0;
  const hops = Number(configured);
  return Number.isSafeInteger(hops) && hops > 0 && hops <= 10 ? hops : 0;
}

function clientIp(request, trustedProxyHops) {
  const direct = normalizeIpAddress(request.socket?.remoteAddress || request.ip) || "unknown";
  if (!trustedProxyHops) return direct;
  const header = request.headers["x-forwarded-for"];
  const forwarded = (Array.isArray(header) ? header.join(",") : header || "").slice(0, 1000)
    .split(",").map((entry) => entry.trim()).filter(Boolean);
  if (forwarded.length < trustedProxyHops) return direct;
  return normalizeIpAddress(forwarded[forwarded.length - trustedProxyHops]) || direct;
}

async function readJson(request) {
  if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
    throw Object.assign(new Error("Send request data as JSON."), { status: 415 });
  }
  let bytes;
  if (typeof request.body === "string") {
    bytes = Buffer.from(request.body);
  } else {
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_JSON_BYTES) throw Object.assign(new Error("Request is too large."), { status: 413 });
      chunks.push(chunk);
    }
    bytes = Buffer.concat(chunks);
  }
  if (bytes.length > MAX_JSON_BYTES) throw Object.assign(new Error("Request is too large."), { status: 413 });
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 });
  }
}

async function readObject(request) {
  const body = await readJson(request);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("Request body must be a JSON object."), { status: 400 });
  }
  return body;
}

async function readBinary(request, maxBytes) {
  if (Buffer.isBuffer(request.body)) {
    if (request.body.length > maxBytes) throw Object.assign(new Error("Image must be 5 MB or smaller."), { status: 413 });
    return request.body;
  }
  if (request.body instanceof Uint8Array) {
    const bytes = Buffer.from(request.body);
    if (bytes.length > maxBytes) throw Object.assign(new Error("Image must be 5 MB or smaller."), { status: 413 });
    return bytes;
  }
  if (typeof request.body === "string") {
    const bytes = Buffer.from(request.body, "binary");
    if (bytes.length > maxBytes) throw Object.assign(new Error("Image must be 5 MB or smaller."), { status: 413 });
    return bytes;
  }

  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error("Image must be 5 MB or smaller."), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function safeImageDimensions(width, height) {
  return Number.isInteger(width) && Number.isInteger(height)
    && width > 0 && height > 0
    && width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION
    && width * height <= MAX_IMAGE_PIXELS;
}

function jpegDimensions(bytes) {
  if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const startOfFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let offset = 2;
  let dimensions = null;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset];
    offset += 1;
    if (marker === 0xd9) return dimensions;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) return null;
    const segmentLength = bytes.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return null;
    if (startOfFrameMarkers.has(marker)) {
      if (segmentLength < 8) return null;
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      if (!safeImageDimensions(width, height)) return null;
      dimensions = { width, height };
    }
    if (marker === 0xda) {
      return dimensions && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9 ? dimensions : null;
    }
    offset += segmentLength;
  }
  return null;
}

function pngDimensions(bytes) {
  if (bytes.length < 45 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
  let offset = 8;
  let dimensions = null;
  let sawImageData = false;
  while (offset + 12 <= bytes.length) {
    const chunkLength = bytes.readUInt32BE(offset);
    const chunkEnd = offset + 12 + chunkLength;
    if (chunkEnd > bytes.length) return null;
    const chunkType = bytes.subarray(offset + 4, offset + 8).toString("ascii");
    if (!dimensions) {
      if (chunkType !== "IHDR" || chunkLength !== 13) return null;
      const width = bytes.readUInt32BE(offset + 8);
      const height = bytes.readUInt32BE(offset + 12);
      if (!safeImageDimensions(width, height)) return null;
      dimensions = { width, height };
    } else if (chunkType === "IHDR") {
      return null;
    }
    if (chunkType === "IDAT" && chunkLength > 0) sawImageData = true;
    if (chunkType === "IEND") {
      return chunkLength === 0 && chunkEnd === bytes.length && sawImageData ? dimensions : null;
    }
    offset = chunkEnd;
  }
  return null;
}

function webpDimensions(bytes) {
  if (bytes.length < 30
    || bytes.subarray(0, 4).toString("ascii") !== "RIFF"
    || bytes.readUInt32LE(4) + 8 !== bytes.length
    || bytes.subarray(8, 12).toString("ascii") !== "WEBP") return null;
  const chunkType = bytes.subarray(12, 16).toString("ascii");
  const chunkLength = bytes.readUInt32LE(16);
  if (20 + chunkLength > bytes.length) return null;
  let width;
  let height;
  if (chunkType === "VP8 ") {
    if (chunkLength < 10 || bytes.subarray(23, 26).toString("hex") !== "9d012a") return null;
    width = bytes.readUInt16LE(26) & 0x3fff;
    height = bytes.readUInt16LE(28) & 0x3fff;
  } else if (chunkType === "VP8L") {
    if (chunkLength < 5 || bytes[20] !== 0x2f) return null;
    const packed = bytes.readUInt32LE(21);
    width = (packed & 0x3fff) + 1;
    height = ((packed >>> 14) & 0x3fff) + 1;
  } else if (chunkType === "VP8X") {
    if (chunkLength < 10) return null;
    width = bytes[24] + (bytes[25] << 8) + (bytes[26] << 16) + 1;
    height = bytes[27] + (bytes[28] << 8) + (bytes[29] << 16) + 1;
  } else {
    return null;
  }
  return safeImageDimensions(width, height) ? { width, height } : null;
}

function detectedImageType(bytes) {
  if (jpegDimensions(bytes)) return "image/jpeg";
  if (pngDimensions(bytes)) return "image/png";
  return webpDimensions(bytes) ? "image/webp" : null;
}

function normalizePhone(value) {
  if (typeof value !== "string") return null;
  const digits = value.replace(/\D/g, "");
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return `+91${digits}`;
}

function normalizedAdminPhone(value) {
  if (typeof value !== "string") return null;
  const digits = value.replace(/\D/g, "");
  const national = digits.startsWith("91") && digits.length === 12 ? digits.slice(2) : digits;
  return /^[6-9]\d{9}$/.test(national) ? `+91${national}` : null;
}

function normalizeAuthPurpose(value) {
  if (value === undefined || value === null || value === "customer") return "customer";
  return value === "admin" ? "admin" : null;
}

function slugify(value) {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

function publicMenuItem({ pricePaise, availableForOrder, active, pendingImage, ...item }) {
  return { ...item, price: pricePaise / 100, availableForOrder: availableForOrder !== false };
}

function adminMenuItem(item) {
  const { pricePaise, ...rest } = item;
  return { ...rest, price: pricePaise / 100, availableForOrder: item.availableForOrder !== false, active: item.active !== false };
}

function normalizeMenuItem(body, { partial = false } = {}) {
  const result = {};
  if (!partial || "name" in body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length < 2 || name.length > 80) return { error: "Enter a menu item name between 2 and 80 characters." };
    result.name = name;
  }
  if (!partial || "category" in body) {
    if (!MENU_CATEGORIES.has(body.category)) return { error: "Choose a valid menu category." };
    result.category = body.category;
  }
  if (!partial || "description" in body) {
    const description = typeof body.description === "string" ? body.description.trim() : "";
    if (description.length > 300) return { error: "Description must be 300 characters or fewer." };
    result.description = description;
  }
  if (!partial || "price" in body) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price <= 0 || price > 50000) return { error: "Enter a price greater than ₹0 and no more than ₹50,000." };
    if (price !== Math.round(price * 100) / 100) return { error: "Enter a price with no more than two decimal places." };
    result.pricePaise = Math.round(price * 100);
  }
  if (!partial || "image" in body) {
    const image = typeof body.image === "string" ? body.image.trim() : "";
    if (image.length > 500) return { error: "Image URL must be 500 characters or fewer." };
    if (image && !image.startsWith("/") && !/^https:\/\//i.test(image)) return { error: "Use a secure image URL or a site-relative path." };
    result.image = image || null;
  }
  if ("availableForOrder" in body) {
    if (typeof body.availableForOrder !== "boolean") return { error: "Availability must be on or off." };
    result.availableForOrder = body.availableForOrder;
  }
  if ("active" in body) {
    if (typeof body.active !== "boolean") return { error: "Listing status must be active or archived." };
    result.active = body.active;
  }
  return { item: result };
}

function normalizeAddress(body, existing = {}) {
  const fields = ["label", "fullName", "line1", "line2", "city", "state", "postalCode"];
  const result = { ...existing };
  for (const field of fields) {
    if (!(field in body) && field in existing) continue;
    const value = typeof body[field] === "string" ? body[field].trim() : "";
    const limits = { label: [1, 30], fullName: [2, 80], line1: [3, 120], line2: [0, 120], city: [2, 80], state: [2, 80] };
    if (field === "postalCode") {
      if (!/^\d{6}$/.test(value)) return { error: "Enter a valid 6-digit Indian PIN code." };
    } else {
      const [min, max] = limits[field];
      if (value.length < min || value.length > max) return { error: `${field === "fullName" ? "Name" : field[0].toUpperCase() + field.slice(1)} must be ${min}–${max} characters.` };
    }
    result[field] = value;
  }
  if ("isDefault" in body) {
    if (typeof body.isDefault !== "boolean") return { error: "Default address must be true or false." };
    result.isDefault = body.isDefault;
  }
  if (formatAddress(result).length > 300) return { error: "Delivery address must be 300 characters or fewer." };
  return { address: result };
}

function formatAddress(address) {
  return [address.line1, address.line2, address.city, address.state, address.postalCode].filter(Boolean).join(", ");
}

function normalizeSettings(body, current = DEFAULT_STORE_SETTINGS) {
  const settings = { ...DEFAULT_STORE_SETTINGS, ...current };
  if ("isOpen" in body) {
    if (typeof body.isOpen !== "boolean") return { error: "Store status must be open or closed." };
    settings.isOpen = body.isOpen;
  }
  if ("customerOrderingEnabled" in body) {
    if (typeof body.customerOrderingEnabled !== "boolean") return { error: "Customer ordering must be enabled or disabled." };
    settings.customerOrderingEnabled = body.customerOrderingEnabled;
  }
  for (const [field, max] of [["deliveryFee", 5000], ["minimumOrder", 50000]]) {
    if (!(field in body)) continue;
    const value = Number(body[field]);
    if (!Number.isFinite(value) || value < 0 || value > max) return { error: `${field === "deliveryFee" ? "Delivery fee" : "Minimum order"} must be between ₹0 and ₹${max}.` };
    settings[field] = Math.round(value * 100) / 100;
  }
  if ("taxRateBps" in body) {
    if (!Number.isInteger(body.taxRateBps) || body.taxRateBps < 0 || body.taxRateBps > 2800) return { error: "Tax rate must be between 0 and 2800 basis points." };
    settings.taxRateBps = body.taxRateBps;
  }
  if ("deliveryPincodes" in body) {
    if (!Array.isArray(body.deliveryPincodes) || body.deliveryPincodes.length > 500 || body.deliveryPincodes.some((pin) => typeof pin !== "string" || !/^\d{6}$/.test(pin))) {
      return { error: "Delivery PIN codes must be a list of valid 6-digit Indian PIN codes." };
    }
    settings.deliveryPincodes = [...new Set(body.deliveryPincodes)];
  }
  return { settings };
}

function safeCustomer(customer) {
  return customer ? { phone: customer.phone, name: customer.name || "" } : null;
}

function normalizeIdempotencyKey(value) {
  if (value === undefined || value === null) return { key: null };
  if (typeof value !== "string") return { error: "Use a valid checkout idempotency key." };
  const key = value.trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
    return { error: "Use a valid checkout idempotency key." };
  }
  return { key: key.toLowerCase() };
}

function orderRequestFingerprint(body) {
  const orderMode = body.orderMode === undefined ? "delivery" : body.orderMode;
  const items = Array.isArray(body.items)
    ? body.items.map((item) => ({
      id: typeof item?.id === "string" ? item.id : null,
      quantity: item?.quantity ?? null,
    })).sort((left, right) => String(left.id).localeCompare(String(right.id)))
    : body.items ?? null;
  const normalized = {
    orderMode,
    ...(orderMode === "print" ? {
      fulfillmentType: typeof body.fulfillmentType === "string" ? body.fulfillmentType : null,
    } : {}),
    customerName: typeof body.customerName === "string" ? body.customerName.trim().replace(/\s+/g, " ") : "",
    deliveryAddress: typeof body.deliveryAddress === "string" ? body.deliveryAddress.trim() : "",
    addressId: typeof body.addressId === "string" ? body.addressId.trim() : "",
    items,
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

export function createApiHandler({ repository, otpProvider = null, eventBroker = null, env = process.env, now = Date.now, timers = null }) {
  if (!repository) throw new TypeError("createApiServer requires a repository.");
  const otpSecret = env.OTP_SECRET || (env.NODE_ENV === "production" ? null : "local-test-only-secret");
  const otpLimiter = new WindowLimiter({ limit: 3, windowMs: 15 * 60 * 1000, now });
  const orderLimiter = new WindowLimiter({ limit: 10, windowMs: 15 * 60 * 1000, now });
  const production = env.NODE_ENV === "production";
  const trustedProxyHops = configuredProxyHops(env, production);
  const setRecurring = timers?.setInterval || setInterval;
  const clearRecurring = timers?.clearInterval || clearInterval;
  const adminPhone = normalizedAdminPhone(env.ADMIN_PHONE);
  const configuredOrigin = env.PUBLIC_ORIGIN || env.RENDER_EXTERNAL_URL;
  const expectedOrigin = configuredOrigin ? new URL(configuredOrigin).origin : null;
  const otpUnavailable = !otpSecret
    || !otpProvider
    || typeof otpProvider.sendCode !== "function"
    || otpProvider.isConfigured === false
    || (otpProvider.exposesTestCode && env.NODE_ENV !== "development");

  async function getSignedInCustomer(request) {
    if (!otpSecret) return null;
    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    if (!token || token.length > 200) return null;
    const session = await repository.findSession(hash(token, otpSecret), now());
    return session?.customer ? { customer: session.customer, tokenHash: hash(token, otpSecret) } : null;
  }

  function isAdmin(session) {
    return Boolean(adminPhone && session?.customer?.phone === adminPhone);
  }

  async function recordAudit(entry) {
    await repository.recordAudit?.({ ...entry, createdAt: now() });
  }

  function checkOrigin(request) {
    const origin = request.headers.origin;
    if (expectedOrigin && origin !== expectedOrigin) {
      throw Object.assign(new Error("This request did not come from the menu site."), { status: 403 });
    }
  }

  function publishOrderEvent(type, order) {
    eventBroker?.publish?.({ type, customerId: order.customerId, order });
  }

  async function handle(request, response) {
    const url = new URL(request.url, "http://localhost");
    const path = url.pathname;

    try {
      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) checkOrigin(request);

      if (request.method === "GET" && path === "/api/health") {
        try {
          await repository.ping?.();
          return sendJson(response, 200, { ok: true, database: "connected" });
        } catch {
          return sendJson(response, 503, { ok: false, database: "unavailable" });
        }
      }

      if (request.method === "GET" && path === "/api/menu") {
        const items = await repository.listMenuItems();
        return sendJson(response, 200, { items: items.filter((item) => item.active !== false).map(publicMenuItem) });
      }

      const publicMenuImageRoute = path.match(/^\/api\/menu-images\/([a-z0-9-]{1,80})$/);
      if (request.method === "GET" && publicMenuImageRoute) {
        const requestedVersion = url.searchParams.get("v");
        if (requestedVersion && !/^[a-f0-9]{64}$/.test(requestedVersion)) {
          return sendJson(response, 404, { error: "Menu image not found." });
        }
        const image = await repository.getMenuImage?.(publicMenuImageRoute[1], requestedVersion || null);
        if (!image) return sendJson(response, 404, { error: "Menu image not found." });
        return sendImage(response, image, request.headers, requestedVersion === image.etag);
      }

      if (request.method === "GET" && path === "/api/store") {
        const saved = await repository.getRestaurantSettings?.();
        const settings = { ...DEFAULT_STORE_SETTINGS, ...(saved || {}) };
        return sendJson(response, 200, { settings });
      }

      if (request.method === "GET" && path === "/api/session") {
        const session = await getSignedInCustomer(request);
        return sendJson(response, 200, { authenticated: Boolean(session), customer: safeCustomer(session?.customer), isAdmin: isAdmin(session) });
      }

      if (path === "/api/admin/menu" && ["GET", "POST"].includes(request.method)) {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in with the administrator phone number to manage the menu." });
        if (!isAdmin(session)) return sendJson(response, 403, { error: "This account cannot manage the menu." });
        if (request.method === "GET") {
          const items = await repository.listAllMenuItems();
          return sendJson(response, 200, { items: items.map(adminMenuItem) });
        }

        const body = await readObject(request);
        if ("image" in body) return sendJson(response, 400, { error: "Upload product images with the item image picker." });
        const normalized = normalizeMenuItem(body);
        if (normalized.error) return sendJson(response, 400, { error: normalized.error });
        const id = slugify(normalized.item.name);
        if (!id) return sendJson(response, 400, { error: "The menu item name must contain letters or numbers." });
        if ((await repository.listAllMenuItems()).some((item) => item.id === id)) return sendJson(response, 409, { error: "A menu item with that name already exists." });
        const item = await repository.createMenuItem({
          id,
          ...normalized.item,
          image: null,
          availableForOrder: false,
          active: false,
          pendingImage: true,
          createdAt: now(),
          updatedAt: now(),
        });
        await recordAudit({ actorId: session.customer.id, action: "menu.created", targetId: id, after: item });
        return sendJson(response, 201, { item: adminMenuItem(item) });
      }

      const adminMenuImageRoute = path.match(/^\/api\/admin\/menu\/([a-z0-9-]{1,80})\/image$/);
      if (request.method === "PUT" && adminMenuImageRoute) {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in with the administrator phone number to manage menu images." });
        if (!isAdmin(session)) return sendJson(response, 403, { error: "This account cannot manage menu images." });

        const id = adminMenuImageRoute[1];
        const existing = (await repository.listAllMenuItems()).find((item) => item.id === id);
        if (!existing) return sendJson(response, 404, { error: "Menu item not found." });

        const declaredType = String(request.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
        if (!ALLOWED_IMAGE_TYPES.has(declaredType)) {
          return sendJson(response, 415, { error: "Upload a JPEG, PNG, or WebP image." });
        }
        const data = await readBinary(request, MAX_IMAGE_UPLOAD_BYTES);
        if (!data.length) return sendJson(response, 400, { error: "Choose a non-empty image file." });
        const actualType = detectedImageType(data);
        if (!actualType || actualType !== declaredType) {
          return sendJson(response, 415, { error: "The file contents do not match a valid JPEG, PNG, or WebP image." });
        }

        const etag = createHash("sha256").update(data).digest("hex");
        const updatedAt = now();
        const image = await repository.saveMenuImage(id, {
          data,
          contentType: actualType,
          etag,
          size: data.length,
          updatedAt,
        });
        const imageUrl = `/api/menu-images/${id}?v=${etag}`;
        const imageUpdates = {
          image: imageUrl,
          updatedAt,
          ...(existing.pendingImage ? { active: true, availableForOrder: true, pendingImage: false } : {}),
        };
        const updated = existing.pendingImage
          ? await repository.activatePendingMenuItemWithImage(id, imageUpdates)
          : await repository.updateMenuItem(id, imageUpdates);
        if (!updated) return sendJson(response, 409, { error: "This menu item changed while its image was uploading. Review it and try again." });
        await recordAudit({
          actorId: session.customer.id,
          action: "menu.image_updated",
          targetId: id,
          before: { image: existing.image || null },
          after: { image: imageUrl, contentType: image.contentType, size: image.size, etag: image.etag },
        });
        return sendJson(response, 200, { item: adminMenuItem(updated) });
      }

      const adminMenuRoute = path.match(/^\/api\/admin\/menu\/([a-z0-9-]{1,80})$/);
      if (adminMenuRoute && ["PATCH", "DELETE"].includes(request.method)) {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in with the administrator phone number to manage the menu." });
        if (!isAdmin(session)) return sendJson(response, 403, { error: "This account cannot manage the menu." });
        const id = adminMenuRoute[1];
        if (request.method === "DELETE") {
          const item = await repository.archiveMenuItem(id);
          if (!item) return sendJson(response, 404, { error: "Menu item not found." });
          await recordAudit({ actorId: session.customer.id, action: "menu.archived", targetId: id, after: item });
          return sendJson(response, 200, { item: adminMenuItem(item) });
        }
        const body = await readObject(request);
        const existing = (await repository.listAllMenuItems()).find((item) => item.id === id);
        if (!existing) return sendJson(response, 404, { error: "Menu item not found." });
        if ("image" in body) return sendJson(response, 400, { error: "Upload product images with the item image picker." });
        if (existing.pendingImage && body.active === true) {
          return sendJson(response, 409, { error: "Upload an item image before restoring this menu item." });
        }
        const normalized = normalizeMenuItem(body, { partial: true });
        if (normalized.error) return sendJson(response, 400, { error: normalized.error });
        if (!Object.keys(body).some((key) => ["name", "category", "description", "price", "availableForOrder", "active"].includes(key))) {
          return sendJson(response, 400, { error: "Choose at least one menu field to update." });
        }
        const updated = await repository.updateMenuItem(id, { ...normalized.item, updatedAt: now() });
        await recordAudit({ actorId: session.customer.id, action: "menu.updated", targetId: id, before: existing, after: updated });
        return sendJson(response, 200, { item: adminMenuItem(updated) });
      }

      if (path === "/api/admin/settings" && ["GET", "PATCH"].includes(request.method)) {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in with the administrator phone number to manage store settings." });
        if (!isAdmin(session)) return sendJson(response, 403, { error: "This account cannot manage store settings." });
        const current = { ...DEFAULT_STORE_SETTINGS, ...(await repository.getRestaurantSettings?.() || {}) };
        if (request.method === "GET") return sendJson(response, 200, { settings: current });
        const body = await readObject(request);
        if (!Number.isSafeInteger(body.revision) || body.revision < 0 || body.revision >= Number.MAX_SAFE_INTEGER) {
          return sendJson(response, 400, { error: "Include the current store settings revision as a non-negative integer." });
        }
        if (body.revision !== current.revision) {
          return sendJson(response, 409, { code: "SETTINGS_CHANGED", error: "Store settings have changed. Review the latest settings and try again.", settings: current });
        }
        const normalized = normalizeSettings(body, current);
        if (normalized.error) return sendJson(response, 400, { error: normalized.error });
        const settings = await repository.updateRestaurantSettings({ ...normalized.settings, updatedAt: now() }, body.revision);
        if (!settings) {
          const fresh = { ...DEFAULT_STORE_SETTINGS, ...(await repository.getRestaurantSettings?.() || {}) };
          return sendJson(response, 409, { code: "SETTINGS_CHANGED", error: "Store settings have changed. Review the latest settings and try again.", settings: fresh });
        }
        await recordAudit({ actorId: session.customer.id, action: "store.settings_updated", before: current, after: settings });
        const { updatedAt, ...publicSettings } = settings;
        return sendJson(response, 200, { settings: publicSettings });
      }

      if (path === "/api/admin/orders" && request.method === "GET") {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in with the administrator phone number to view orders." });
        if (!isAdmin(session)) return sendJson(response, 403, { error: "This account cannot view store orders." });
        const orders = await repository.listAllOrders();
        return sendJson(response, 200, { orders });
      }

      const addressRoute = path.match(/^\/api\/addresses\/([a-z0-9-]{1,80})$/i);
      if (path === "/api/addresses" && ["GET", "POST"].includes(request.method)) {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in to manage saved addresses." });
        if (request.method === "GET") {
          const addresses = await repository.listAddresses(session.customer.id);
          return sendJson(response, 200, { addresses });
        }
        const body = await readObject(request);
        const normalized = normalizeAddress(body);
        if (normalized.error) return sendJson(response, 400, { error: normalized.error });
        const address = await repository.createAddress({
          id: randomUUID(), customerId: session.customer.id, ...normalized.address, createdAt: now(), updatedAt: now(),
        });
        return sendJson(response, 201, { address });
      }

      if (addressRoute && ["PATCH", "DELETE"].includes(request.method)) {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in to manage saved addresses." });
        const id = addressRoute[1];
        const existing = await repository.findAddressByCustomer(id, session.customer.id);
        if (!existing) return sendJson(response, 404, { error: "Saved address not found." });
        if (request.method === "DELETE") {
          await repository.deleteAddress(id, session.customer.id);
          return sendJson(response, 200, { deleted: true });
        }
        const body = await readObject(request);
        const normalized = normalizeAddress(body, existing);
        if (normalized.error) return sendJson(response, 400, { error: normalized.error });
        const address = await repository.updateAddress(id, session.customer.id, { ...normalized.address, updatedAt: now() });
        return sendJson(response, 200, { address });
      }

      if (request.method === "POST" && path === "/api/auth/otp") {
        const body = await readObject(request);
        const phone = normalizePhone(body.phone);
        const purpose = normalizeAuthPurpose(body.purpose);
        if (!phone) return sendJson(response, 400, { error: "Enter a valid 10-digit Indian mobile number." });
        if (!purpose) return sendJson(response, 400, { error: "Choose a valid sign-in type." });
        if (purpose === "admin" && (!adminPhone || phone !== adminPhone)) {
          return sendJson(response, 403, { error: "This phone number is not authorized for administrator access." });
        }
        if (otpUnavailable) {
          return sendJson(response, 503, { error: "Phone verification is not configured yet. Please try again later." });
        }

        const requestIp = clientIp(request, trustedProxyHops);
        if (typeof repository.consumeOtpRequestRateLimit === "function") {
          const sharedLimit = await repository.consumeOtpRequestRateLimit({
            phone,
            ip: requestIp,
            now: now(),
            windowMs: 15 * 60 * 1000,
            phoneLimit: 3,
            ipLimit: 20,
          });
          if (!sharedLimit.allowed) {
            return sendJson(response, 429, { error: "Too many code requests. Please wait 15 minutes and try again." });
          }
        }
        if (!otpLimiter.allow(`${requestIp}:${phone}`)) {
          return sendJson(response, 429, { error: "Too many code requests. Please wait 15 minutes and try again." });
        }

        const remotelyVerified = typeof otpProvider.verifyCode === "function";
        const code = remotelyVerified
          ? null
          : (typeof otpProvider.createCode === "function" ? otpProvider.createCode() : String(randomInt(100000, 1000000)));
        const createdAt = now();
        const codeHash = remotelyVerified
          ? hash(`${phone}:${purpose}:${createdAt}:${randomUUID()}`, otpSecret)
          : hash(`${phone}:${code}`, otpSecret);
        await repository.createOtpChallenge({ phone, purpose, codeHash, attempts: 0, createdAt, expiresAt: createdAt + OTP_TTL_MS });
        try {
          await otpProvider.sendCode(phone, code);
        } catch {
          await repository.deleteOtpChallenge?.({ phone, purpose, codeHash, createdAt });
          return sendJson(response, 503, { error: "We could not send a verification code. Please try again later." });
        }

        const responseBody = { message: "Verification code sent." };
        if (!production && env.NODE_ENV === "development" && otpProvider.exposesTestCode) responseBody.testCode = code;
        return sendJson(response, 200, responseBody);
      }

      if (request.method === "POST" && path === "/api/auth/verify") {
        const body = await readObject(request);
        const phone = normalizePhone(body.phone);
        const purpose = normalizeAuthPurpose(body.purpose);
        const code = typeof body.code === "string" ? body.code.trim() : "";
        if (!phone || !/^\d{6}$/.test(code)) return sendJson(response, 400, { error: "Enter the phone number and 6-digit code." });
        if (!purpose) return sendJson(response, 400, { error: "Choose a valid sign-in type." });
        if (purpose === "admin" && (!adminPhone || phone !== adminPhone)) {
          return sendJson(response, 403, { error: "This phone number is not authorized for administrator access." });
        }
        if (otpUnavailable) {
          return sendJson(response, 503, { error: "Phone verification is not configured yet. Please try again later." });
        }

        const verificationTime = now();
        const challenge = await repository.reserveOtpAttempt({
          phone,
          purpose,
          now: verificationTime,
          maxAttempts: MAX_OTP_ATTEMPTS,
        });
        if (!challenge) {
          return sendJson(response, 400, { error: "That code has expired. Request a new one." });
        }
        let verificationResult;
        try {
          verificationResult = typeof otpProvider.verifyCode === "function"
            ? await otpProvider.verifyCode(phone, code)
            : hashesMatch(challenge.codeHash, hash(`${phone}:${code}`, otpSecret));
        } catch {
          await repository.releaseOtpAttempt?.({
            phone,
            purpose,
            codeHash: challenge.codeHash,
            createdAt: challenge.createdAt,
            reservedAttempt: challenge.attempts,
          });
          return sendJson(response, 503, { error: "We could not verify that code. Please try again later." });
        }
        if (verificationResult === "expired") {
          await repository.deleteOtpChallenge?.({
            phone,
            purpose,
            codeHash: challenge.codeHash,
            createdAt: challenge.createdAt,
          });
          return sendJson(response, 400, { error: "That code has expired. Request a new one." });
        }
        const matches = verificationResult === true || verificationResult === "approved";
        if (!matches) {
          return sendJson(response, 400, { error: "That code is incorrect. Check it and try again." });
        }
        const consumed = await repository.consumeOtpChallenge({
          phone,
          codeHash: challenge.codeHash,
          purpose,
          createdAt: challenge.createdAt,
          now: now(),
          reservedAttempt: challenge.attempts,
          maxAttempts: MAX_OTP_ATTEMPTS,
        });
        if (!consumed) return sendJson(response, 400, { error: "That code has already been used. Request a new one." });

        const customer = await repository.findOrCreateCustomer(phone);
        const token = randomBytes(32).toString("base64url");
        const tokenHash = hash(token, otpSecret);
        const expiresAt = now() + SESSION_TTL_MS;
        await repository.createSession({ tokenHash, customerId: customer.id, createdAt: now(), expiresAt });
        return sendJson(response, 200, { authenticated: true, customer: safeCustomer(customer) }, {
          "set-cookie": cookieHeader(token, { production, maxAge: Math.floor(SESSION_TTL_MS / 1000) }),
        });
      }

      if (request.method === "POST" && path === "/api/auth/logout") {
        await readObject(request);
        const session = await getSignedInCustomer(request);
        if (session) await repository.deleteSession(session.tokenHash);
        return sendJson(response, 200, { authenticated: false }, {
          "set-cookie": cookieHeader("", { production, maxAge: 0 }),
        });
      }

      if (request.method === "POST" && path === "/api/orders") {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in with your phone number before placing an order." });
        const body = await readObject(request);
        const orderMode = body.orderMode === undefined ? "delivery" : body.orderMode;
        if (!["delivery", "print"].includes(orderMode)) {
          return sendJson(response, 400, { error: "Order mode must be delivery or print." });
        }
        const normalizedIdempotency = normalizeIdempotencyKey(body.idempotencyKey);
        if (normalizedIdempotency.error) return sendJson(response, 400, { error: normalizedIdempotency.error });
        if (body.expectedTotalPaise !== undefined && (!Number.isInteger(body.expectedTotalPaise) || body.expectedTotalPaise < 0)) {
          return sendJson(response, 400, { error: "Expected order total must be sent in whole paise." });
        }
        const idempotencyKey = normalizedIdempotency.key;
        const idempotencyFingerprint = idempotencyKey ? orderRequestFingerprint(body) : null;
        if (idempotencyKey) {
          const previous = await repository.findOrderByIdempotencyKey(session.customer.id, idempotencyKey);
          if (previous) {
            if (previous.fingerprint !== idempotencyFingerprint) {
              return sendJson(response, 409, { error: "This checkout key was already used for a different order." });
            }
            return sendJson(response, 200, { order: previous.order });
          }
        }
        const requestIp = clientIp(request, trustedProxyHops);
        if (!orderLimiter.allow(`${requestIp}:${session.customer.id}`)) {
          return sendJson(response, 429, { error: "Too many order attempts. Please wait and try again." });
        }

        const settings = { ...DEFAULT_STORE_SETTINGS, ...(await repository.getRestaurantSettings?.() || {}) };
        if (orderMode === "print" && settings.customerOrderingEnabled) {
          return sendJson(response, 409, {
            error: "Printing is available only while customer ordering is disabled.",
            code: "ORDER_MODE_CHANGED",
          });
        }
        if (orderMode === "delivery" && !settings.customerOrderingEnabled) {
          return sendJson(response, 409, {
            error: "Customer ordering is disabled. Save and print this order instead.",
            code: "ORDER_MODE_CHANGED",
          });
        }
        const fulfillmentType = orderMode === "print" ? body.fulfillmentType : null;
        if (orderMode === "print" && !PRINT_FULFILLMENT_TYPES.has(fulfillmentType)) {
          return sendJson(response, 400, { error: "Choose Parcel or Dine-in / Eat here for this print order." });
        }

        const customerName = orderMode === "delivery" && typeof body.customerName === "string" ? body.customerName.trim().replace(/\s+/g, " ") : "";
        let deliveryAddress = orderMode === "delivery" && typeof body.deliveryAddress === "string" ? body.deliveryAddress.trim() : "";
        let addressSnapshot = null;
        if (orderMode === "delivery" && typeof body.addressId === "string") {
          const savedAddress = await repository.findAddressByCustomer(body.addressId, session.customer.id);
          if (!savedAddress) return sendJson(response, 400, { error: "Choose one of your saved delivery addresses." });
          deliveryAddress = formatAddress(savedAddress);
          addressSnapshot = {
            addressId: savedAddress.id,
            address: Object.fromEntries(["label", "fullName", "line1", "line2", "city", "state", "postalCode"].map((key) => [key, savedAddress[key]])),
          };
        }
        const effectiveCustomerName = customerName || addressSnapshot?.address.fullName || "";
        if (orderMode === "delivery" && (effectiveCustomerName.length < 2 || effectiveCustomerName.length > 80)) return sendJson(response, 400, { error: "Enter a name between 2 and 80 characters." });
        if (orderMode === "delivery" && (deliveryAddress.length < 8 || deliveryAddress.length > 300)) return sendJson(response, 400, { error: "Enter a delivery address between 8 and 300 characters." });
        if (!Array.isArray(body.items) || body.items.length < 1) {
          return sendJson(response, 400, { error: "Add at least one menu item to your cart." });
        }
        if (body.items.length > 30) return sendJson(response, 400, { error: "Your cart can contain at most 30 distinct menu items." });

        const normalizedItems = [];
        const seen = new Set();
        for (const item of body.items) {
          if (!item || typeof item.id !== "string" || !/^[a-z0-9-]{1,80}$/.test(item.id) || seen.has(item.id)) {
            return sendJson(response, 400, { error: "The cart contains an invalid or repeated item." });
          }
          if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) {
            return sendJson(response, 400, { error: "Each item quantity must be between 1 and 99." });
          }
          seen.add(item.id);
          normalizedItems.push({ id: item.id, quantity: item.quantity });
        }

        const menuItems = await repository.findMenuItems(normalizedItems.map((item) => item.id));
        if (menuItems.length !== normalizedItems.length) return sendJson(response, 400, { error: "One or more selected items are no longer on the menu." });
        if (menuItems.some((item) => item.availableForOrder === false)) return sendJson(response, 409, { error: "One or more selected items are currently unavailable. Update your cart and try again." });
        if (!settings.isOpen) return sendJson(response, 409, { error: "The store is currently closed and cannot accept orders." });
        const selectedPostalCode = addressSnapshot?.address.postalCode || "";
        if (orderMode === "delivery" && settings.deliveryPincodes.length && !settings.deliveryPincodes.includes(selectedPostalCode)) return sendJson(response, 400, { error: "Delivery is not available at this PIN code." });
        const menuById = new Map(menuItems.map((item) => [item.id, item]));
        const items = normalizedItems.map(({ id, quantity }) => {
          const menuItem = menuById.get(id);
          return {
            id,
            name: menuItem.name,
            quantity,
            unitPricePaise: menuItem.pricePaise,
            lineTotalPaise: menuItem.pricePaise * quantity,
          };
        });
        const subtotalPaise = items.reduce((total, item) => total + item.lineTotalPaise, 0);
        if (subtotalPaise < Math.round(settings.minimumOrder * 100)) return sendJson(response, 400, { error: `Minimum order is ₹${settings.minimumOrder}.` });
        const deliveryFeePaise = orderMode === "print" ? 0 : Math.round(settings.deliveryFee * 100);
        const taxPaise = Math.round((subtotalPaise * settings.taxRateBps) / 10000);
        const totalPaise = subtotalPaise + deliveryFeePaise + taxPaise;
        if (body.expectedTotalPaise !== undefined && body.expectedTotalPaise !== totalPaise) {
          return sendJson(response, 409, {
            error: "Menu prices or delivery charges changed. Review the new total and place your order again.",
            code: "QUOTE_CHANGED",
            quote: { subtotalPaise, deliveryFeePaise, taxPaise, totalPaise },
          });
        }
        const order = {
          id: randomUUID(),
          orderNumber: `SF-${randomUUID().slice(0, 8).toUpperCase()}`,
          customerId: session.customer.id,
          orderMode,
          ...(orderMode === "print" ? { fulfillmentType } : {}),
          customerName: effectiveCustomerName,
          deliveryAddress,
          ...addressSnapshot,
          phone: session.customer.phone,
          items,
          subtotalPaise,
          deliveryFeePaise,
          taxPaise,
          totalPaise,
          paymentMethod: orderMode === "print" ? "Print order" : "Cash on delivery",
          status: "Order Received",
          ...(idempotencyKey ? { idempotencyKey, idempotencyFingerprint } : {}),
          createdAt: now(),
          updatedAt: now(),
        };
        if (idempotencyKey) {
          const result = await repository.createOrderIdempotent(order);
          if (!result.created && result.fingerprint !== idempotencyFingerprint) {
            return sendJson(response, 409, { error: "This checkout key was already used for a different order." });
          }
          if (result.created) publishOrderEvent("order.created", result.order);
          return sendJson(response, result.created ? 201 : 200, { order: result.order });
        }
        const savedOrder = await repository.createOrder(order);
        publishOrderEvent("order.created", savedOrder);
        return sendJson(response, 201, { order: savedOrder });
      }

      const statusRoute = path.match(/^\/api\/admin\/orders\/([0-9a-f-]{36})\/status$/i);
      if (request.method === "PATCH" && statusRoute) {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Order status updates require administrator access." });
        if (!isAdmin(session)) return sendJson(response, 403, { error: "This account cannot update store orders." });

        const body = await readObject(request);
        const statusIndex = ORDER_STATUSES.indexOf(body.status);
        if (statusIndex < 1) return sendJson(response, 400, { error: "Choose a valid next order status." });
        const previousStatus = ORDER_STATUSES[statusIndex - 1];
        const order = await repository.updateOrderStatus(statusRoute[1], previousStatus, body.status, now());
        if (!order) return sendJson(response, 409, { error: "The order is missing or its status has changed. Refresh and try again." });
        await recordAudit({ actorId: session.customer.id, action: "order.status_updated", targetId: order.id, after: { status: order.status } });
        publishOrderEvent("order.status_updated", order);
        return sendJson(response, 200, { order });
      }

      const adminOrderRoute = path.match(/^\/api\/admin\/orders\/([0-9a-f-]{36})$/i);
      if (request.method === "DELETE" && adminOrderRoute) {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Order cancellation requires administrator access." });
        if (!isAdmin(session)) return sendJson(response, 403, { error: "This account cannot cancel store orders." });
        const order = await repository.cancelOrderByAdmin(adminOrderRoute[1], now());
        if (!order) return sendJson(response, 409, { error: "Only active, undelivered orders can be cancelled. Refresh and try again." });
        await recordAudit({ actorId: session.customer.id, action: "order.admin_cancelled", targetId: order.id, after: { status: order.status } });
        publishOrderEvent("order.cancelled", order);
        return sendJson(response, 200, { order });
      }

      if (request.method === "GET" && path === "/api/orders") {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in to view your orders." });
        const orders = await repository.listOrdersByCustomer(session.customer.id);
        return sendJson(response, 200, { orders });
      }

      const customerOrderRoute = path.match(/^\/api\/orders\/([0-9a-f-]{36})$/i);
      if ((request.method === "GET" || request.method === "DELETE") && customerOrderRoute) {
        const session = await getSignedInCustomer(request);
        if (!session) return sendJson(response, 401, { error: "Sign in to access this order." });
        const order = await repository.findOrderByCustomer(customerOrderRoute[1], session.customer.id);
        if (!order) return sendJson(response, 404, { error: "Order not found." });

        if (request.method === "GET") return sendJson(response, 200, { order });
        if (order.orderMode === "print") return sendJson(response, 409, { error: "Saved print orders cannot be cancelled." });
        if (order.status !== "Order Received") return sendJson(response, 409, { error: "This order can no longer be cancelled." });
        const cancelled = await repository.cancelOrder(order.id, session.customer.id, "Order Received", now());
        if (!cancelled) return sendJson(response, 409, { error: "This order has changed. Refresh and try again." });
        await recordAudit({ actorId: session.customer.id, action: "order.customer_cancelled", targetId: order.id });
        publishOrderEvent("order.cancelled", { ...order, status: "Cancelled", updatedAt: now() });
        return sendJson(response, 204, {});
      }

      return sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      if (error.status) return sendJson(response, error.status, { error: error.message });
      return sendJson(response, 500, { error: "Something went wrong. Please try again." });
    }
  }

  const dispatch = async function dispatch(input) {
    const response = {
      statusCode: 200,
      headers: {},
      body: "",
      writeHead(status, headers) {
        this.statusCode = status;
        this.headers = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
      },
      end(body = "") { this.body = body; },
    };
    await handle(input, response);
    return response;
  };

  dispatch.openEventStream = async (input, response) => {
    const session = await getSignedInCustomer(input);
    if (!session) return sendJson(response, 401, { error: "Sign in to receive live order updates." });
    if (!eventBroker || typeof eventBroker.subscribe !== "function") {
      return sendJson(response, 503, { error: "Live order updates are temporarily unavailable." });
    }

    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    response.write(`event: ready\ndata: ${JSON.stringify({ connected: true })}\n\n`);

    let closed = false;
    let validating = false;
    let heartbeat;
    const unsubscribe = eventBroker.subscribe({ customerId: session.customer.id, isAdmin: isAdmin(session) }, (event) => {
      if (closed) return;
      try {
        response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      } catch {
        close();
      }
    });
    const close = ({ end = false } = {}) => {
      if (closed) return;
      closed = true;
      if (heartbeat !== undefined) clearRecurring(heartbeat);
      unsubscribe();
      if (end) response.end();
    };
    const revalidate = async () => {
      if (closed || validating) return;
      validating = true;
      try {
        const current = await repository.findSession(session.tokenHash, now());
        if (!current || current.customer?.id !== session.customer.id) {
          response.write(`event: session.expired\ndata: ${JSON.stringify({ authenticated: false })}\n\n`);
          close({ end: true });
          return;
        }
        response.write(": keep-alive\n\n");
      } catch {
        close({ end: true });
      } finally {
        validating = false;
      }
    };
    heartbeat = setRecurring(revalidate, 25000);
    heartbeat.unref?.();
    response.once?.("close", close);
    response.once?.("error", close);
  };

  return dispatch;
}

export function createHttpApiHandler(options) {
  const dispatch = createApiHandler(options);
  const env = options.env || process.env;
  const otpSecret = env.OTP_SECRET || (env.NODE_ENV === "production" ? null : "local-test-only-secret");
  const adminPhone = normalizedAdminPhone(env.ADMIN_PHONE);
  const configuredOrigin = env.PUBLIC_ORIGIN || env.RENDER_EXTERNAL_URL;
  const expectedOrigin = configuredOrigin ? new URL(configuredOrigin).origin : null;
  const now = options.now || Date.now;

  async function authorizeImageUploadBeforeRead(request, response) {
    if (expectedOrigin && request.headers.origin !== expectedOrigin) {
      sendJson(response, 403, { error: "This request did not come from the menu site." });
      return false;
    }
    const contentType = String(request.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(contentType)) {
      sendJson(response, 415, { error: "Upload a JPEG, PNG, or WebP image." });
      return false;
    }
    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    if (!otpSecret || !token || token.length > 200) {
      sendJson(response, 401, { error: "Sign in with the administrator phone number to manage menu images." });
      return false;
    }
    const session = await options.repository.findSession(hash(token, otpSecret), now());
    if (!session?.customer) {
      sendJson(response, 401, { error: "Sign in with the administrator phone number to manage menu images." });
      return false;
    }
    if (!adminPhone || session.customer.phone !== adminPhone) {
      sendJson(response, 403, { error: "This account cannot manage menu images." });
      return false;
    }
    return true;
  }

  return async function handleHttpRequest(request, response) {
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      if (request.method === "GET" && pathname === "/api/events") {
        return await dispatch.openEventStream({ method: request.method, url: request.url, headers: request.headers, socket: request.socket }, response);
      }
      const isImageUpload = request.method === "PUT"
        && /^\/api\/admin\/menu\/[a-z0-9-]{1,80}\/image$/.test(pathname);
      const maxBytes = isImageUpload ? MAX_IMAGE_UPLOAD_BYTES : MAX_JSON_BYTES;
      const declaredLength = Number(request.headers["content-length"]);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        sendJson(response, 413, { error: isImageUpload ? "Image must be 5 MB or smaller." : "Request is too large." });
        return;
      }
      if (isImageUpload && !(await authorizeImageUploadBeforeRead(request, response))) return;
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > maxBytes) {
          sendJson(response, 413, { error: isImageUpload ? "Image must be 5 MB or smaller." : "Request is too large." });
          return;
        }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const output = await dispatch({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: isImageUpload ? body : body.toString("utf8"),
        socket: request.socket,
      });
      response.writeHead(output.statusCode, output.headers);
      response.end(output.body);
    } catch {
      if (response.headersSent) return response.end();
      sendJson(response, 500, { error: "Something went wrong. Please try again." });
    }
  };
}

export function createApiServer(options) {
  return createServer(createHttpApiHandler(options));
}

export class DevelopmentOtpProvider {
  constructor(code = "123456") {
    this.code = code;
    this.exposesTestCode = true;
    this.isConfigured = true;
  }

  createCode() { return this.code; }
  async sendCode() {}
}

export class DisabledOtpProvider {
  isConfigured = false;

  async sendCode() {
    throw new Error("SMS provider is not configured.");
  }
}
