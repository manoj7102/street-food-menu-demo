import assert from "node:assert/strict";
import test from "node:test";
import * as menuLoader from "../src/menu-loader.js";

const { loadMenuItems } = menuLoader;

function response(ok, body) {
  return { ok, async json() { return body; } };
}

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
  };
}

test("a valid empty API menu stays empty after every product is archived", async () => {
  const calls = [];
  const items = await loadMenuItems({ fetchImpl: async (url) => {
    calls.push(url);
    return response(true, { items: [] });
  } });
  assert.deepEqual(items, []);
  assert.deepEqual(calls, ["/api/menu"]);
});

test("the static catalogue is only used when the API response is unavailable or invalid", async () => {
  const calls = [];
  const fallback = [{ id: "fallback" }];
  const items = await loadMenuItems({ fetchImpl: async (url) => {
    calls.push(url);
    return url === "/api/menu" ? response(false, {}) : response(true, fallback);
  } });
  assert.deepEqual(items, fallback);
  assert.deepEqual(calls, ["/api/menu", "/menu.json"]);
});

test("offline browsing falls back to the cached static catalogue when the API network request fails", async () => {
  const calls = [];
  const fallback = [{ id: "offline-vadapav" }];
  const items = await loadMenuItems({ fetchImpl: async (url) => {
    calls.push(url);
    if (url === "/api/menu") throw new TypeError("Failed to fetch");
    return response(true, fallback);
  } });

  assert.deepEqual(items, fallback);
  assert.deepEqual(calls, ["/api/menu", "/menu.json"]);
});

test("the last live menu is saved and reused offline before the bundled catalogue", async () => {
  const storage = memoryStorage();
  const liveMenu = [{ id: "admin-paneer-roll", name: "Paneer Roll", price: 75, availableForOrder: false }];

  assert.deepEqual(await loadMenuItems({
    storage,
    fetchImpl: async () => response(true, { items: liveMenu }),
  }), liveMenu);

  const offlineCalls = [];
  const offlineMenu = await loadMenuItems({
    storage,
    fetchImpl: async (url) => {
      offlineCalls.push(url);
      if (url === "/api/menu") throw new TypeError("Failed to fetch");
      return response(true, [{ id: "bundled-old-menu" }]);
    },
  });

  assert.deepEqual(offlineMenu, liveMenu);
  assert.deepEqual(offlineCalls, ["/api/menu"]);
});

test("a saved empty live menu remains empty offline", async () => {
  const storage = memoryStorage();
  await loadMenuItems({ storage, fetchImpl: async () => response(true, { items: [] }) });

  const calls = [];
  const items = await loadMenuItems({
    storage,
    fetchImpl: async (url) => {
      calls.push(url);
      throw new TypeError("Offline");
    },
  });

  assert.deepEqual(items, []);
  assert.deepEqual(calls, ["/api/menu"]);
});

test("an open customer menu refreshes in the background without overlapping requests", async () => {
  assert.equal(typeof menuLoader.createMenuPolling, "function", "createMenuPolling must be exported");
  let scheduled;
  let scheduledDelay;
  let cleared;
  let finishRefresh;
  let refreshes = 0;
  const stop = menuLoader.createMenuPolling({
    onPoll: () => {
      refreshes += 1;
      return new Promise((resolve) => { finishRefresh = resolve; });
    },
    setIntervalImpl: (callback, delay) => {
      scheduled = callback;
      scheduledDelay = delay;
      return 73;
    },
    clearIntervalImpl: (timer) => { cleared = timer; },
  });

  assert.equal(scheduledDelay, 30_000);
  scheduled();
  scheduled();
  await Promise.resolve();
  assert.equal(refreshes, 1);

  finishRefresh();
  await Promise.resolve();
  await Promise.resolve();
  scheduled();
  await Promise.resolve();
  assert.equal(refreshes, 2);

  stop();
  assert.equal(cleared, 73);
  finishRefresh();
  await Promise.resolve();
  scheduled();
  await Promise.resolve();
  assert.equal(refreshes, 2);
});
