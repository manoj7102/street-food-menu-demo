async function readJson(response) {
  try { return await response.json(); } catch { return null; }
}

const MENU_SNAPSHOT_KEY = "king-vadapav-menu-v1";
const MENU_POLL_INTERVAL_MS = 30_000;

function browserStorage(storage) {
  if (storage !== undefined) return storage;
  try { return globalThis.localStorage; } catch { return null; }
}

function saveMenuSnapshot(storage, items) {
  if (!storage) return;
  try { storage.setItem(MENU_SNAPSHOT_KEY, JSON.stringify(items)); } catch { /* Offline storage can be disabled or full. */ }
}

function readMenuSnapshot(storage) {
  if (!storage) return { found: false, items: [] };
  try {
    const raw = storage.getItem(MENU_SNAPSHOT_KEY);
    if (raw === null) return { found: false, items: [] };
    const items = JSON.parse(raw);
    return Array.isArray(items) ? { found: true, items } : { found: false, items: [] };
  } catch {
    return { found: false, items: [] };
  }
}

export async function loadMenuItems({ fetchImpl = globalThis.fetch, storage } = {}) {
  const snapshotStorage = browserStorage(storage);
  try {
    const response = await fetchImpl("/api/menu", { cache: "no-store" });
    const result = response.ok ? await readJson(response) : null;
    if (response.ok && Array.isArray(result?.items)) {
      saveMenuSnapshot(snapshotStorage, result.items);
      return result.items;
    }
  } catch {
    // Prefer the last live menu before the bundled first-visit fallback.
  }

  const snapshot = readMenuSnapshot(snapshotStorage);
  if (snapshot.found) return snapshot.items;

  const fallbackResponse = await fetchImpl("/menu.json", { cache: "no-store" });
  const fallback = fallbackResponse.ok ? await readJson(fallbackResponse) : null;
  return Array.isArray(fallback) ? fallback : [];
}

export function createMenuPolling({
  onPoll,
  setIntervalImpl = globalThis.setInterval,
  clearIntervalImpl = globalThis.clearInterval,
} = {}) {
  if (typeof onPoll !== "function" || typeof setIntervalImpl !== "function" || typeof clearIntervalImpl !== "function") return () => {};
  let running = false;
  let stopped = false;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    try {
      await onPoll();
    } catch {
      // A later interval can recover after a temporary network failure.
    } finally {
      running = false;
    }
  };
  const timer = setIntervalImpl(() => { void tick(); }, MENU_POLL_INTERVAL_MS);
  return () => {
    stopped = true;
    clearIntervalImpl(timer);
  };
}
