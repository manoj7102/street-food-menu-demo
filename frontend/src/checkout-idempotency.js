const STORAGE_KEY = "street-food-menu-checkout-attempt";
const RECORD_VERSION = 1;

function normalizeCheckout(checkout = {}) {
  const items = Array.isArray(checkout.items) ? checkout.items : [];
  const orderMode = checkout.orderMode === "print" ? "print" : "delivery";
  return {
    orderMode,
    ...(orderMode === "print" ? { fulfillmentType: String(checkout.fulfillmentType || "") } : {}),
    customerName: String(checkout.customerName || "").trim().replace(/\s+/g, " "),
    addressId: String(checkout.addressId || ""),
    items: items
      .map((item) => ({ id: String(item?.id || ""), quantity: Number(item?.quantity) }))
      .filter((item) => item.id && Number.isInteger(item.quantity) && item.quantity > 0)
      .sort((left, right) => left.id.localeCompare(right.id)),
  };
}

function fingerprintCheckout(checkout) {
  const value = JSON.stringify(normalizeCheckout(checkout));
  let hash = 14695981039346656037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  return hash.toString(16).padStart(16, "0");
}

function defaultGenerateKey() {
  if (typeof globalThis.crypto?.randomUUID !== "function") {
    throw new Error("This browser cannot create a secure checkout attempt key.");
  }
  return globalThis.crypto.randomUUID();
}

function isAttemptRecord(value) {
  return value?.version === RECORD_VERSION
    && typeof value.key === "string"
    && value.key.length > 0
    && typeof value.fingerprint === "string"
    && value.fingerprint.length > 0;
}

export function createCheckoutAttemptTracker({ storage, generateKey = defaultGenerateKey } = {}) {
  if (storage === undefined) {
    try { storage = globalThis.localStorage; } catch { storage = null; }
  }
  let memoryAttempt = null;

  const readStoredAttempt = () => {
    try {
      const parsed = JSON.parse(storage?.getItem(STORAGE_KEY) || "null");
      return isAttemptRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const saveAttempt = (attempt) => {
    memoryAttempt = attempt;
    try { storage?.setItem(STORAGE_KEY, JSON.stringify(attempt)); } catch { /* Memory still protects retries in this page. */ }
  };

  return {
    keyFor(checkout) {
      const fingerprint = fingerprintCheckout(checkout);
      const current = readStoredAttempt() || memoryAttempt;
      if (current?.fingerprint === fingerprint) return current.key;

      const attempt = { version: RECORD_VERSION, key: generateKey(), fingerprint };
      if (!isAttemptRecord(attempt)) throw new Error("A checkout attempt key could not be created.");
      saveAttempt(attempt);
      return attempt.key;
    },

    clear(key) {
      const current = readStoredAttempt() || memoryAttempt;
      if (current?.key !== key) return;
      memoryAttempt = null;
      try { storage?.removeItem(STORAGE_KEY); } catch { /* The in-memory attempt is already cleared. */ }
    },
  };
}

export function withCheckoutIdempotency(checkout, tracker) {
  return { ...checkout, idempotencyKey: tracker.keyFor(checkout) };
}
