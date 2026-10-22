import { cacheStrategyFor, offlineDocumentFor } from "./pwa-cache-policy.js";

const CACHE_VERSION = "v1";
const SHELL_CACHE = `king-vadapav-shell-${CACHE_VERSION}`;
const ASSET_CACHE = `king-vadapav-assets-${CACHE_VERSION}`;
const OWNED_CACHES = [SHELL_CACHE, ASSET_CACHE];
const SHELL_URLS = [
  "/",
  "/index.html",
  "/login.html",
  "/addresses.html",
  "/manifest.webmanifest",
  "/menu.json",
  "/assets/brand/king-vadapav-192.png",
  "/assets/brand/king-vadapav-512.png",
  "/assets/brand/king-vadapav-maskable-512.png",
];

function sameOriginAssetUrls(documentText) {
  const urls = new Set();
  const attributePattern = /(?:src|href)=["']([^"']+)["']/gi;
  for (const match of documentText.matchAll(attributePattern)) {
    try {
      const url = new URL(match[1], self.location.origin);
      if (cacheStrategyFor(url, self.location.origin) === "cache-first") urls.add(url.pathname + url.search);
    } catch {
      // Ignore malformed third-party markup rather than failing installation.
    }
  }
  return [...urls];
}

async function fetchAndCache(cache, url) {
  try {
    const response = await fetch(url, { cache: "reload", credentials: "same-origin" });
    if (response.ok && response.type !== "opaque") {
      await cache.put(url, response.clone());
      return response;
    }
  } catch {
    // A later online request can fill a resource that was unavailable during install.
  }
  return null;
}

async function installAppShell() {
  const [shellCache, assetCache] = await Promise.all([caches.open(SHELL_CACHE), caches.open(ASSET_CACHE)]);
  const installed = await Promise.all(SHELL_URLS.map((url) => fetchAndCache(
    url.startsWith("/assets/") || url === "/menu.json" || url === "/manifest.webmanifest" ? assetCache : shellCache,
    url,
  )));

  const documentResponses = installed.slice(0, 4).filter(Boolean);
  const documentAssets = new Set();
  for (const response of documentResponses) {
    const text = await response.clone().text();
    for (const url of sameOriginAssetUrls(text)) documentAssets.add(url);
  }

  const menuResponse = installed[SHELL_URLS.indexOf("/menu.json")];
  if (menuResponse) {
    try {
      const menu = await menuResponse.clone().json();
      for (const item of Array.isArray(menu) ? menu : []) {
        if (typeof item.image !== "string") continue;
        const imageUrl = new URL(item.image, self.location.origin);
        if (cacheStrategyFor(imageUrl, self.location.origin) === "cache-first") documentAssets.add(imageUrl.pathname + imageUrl.search);
      }
    } catch {
      // Keep the shell installable even if the fallback menu is temporarily invalid.
    }
  }

  await Promise.all([...documentAssets].map((url) => fetchAndCache(assetCache, url)));
}

async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request);
    if (response.ok && response.type !== "opaque") {
      const shellCache = await caches.open(SHELL_CACHE);
      await shellCache.put(request, response.clone());
    }
    return response;
  } catch {
    const shellCache = await caches.open(SHELL_CACHE);
    return (await shellCache.match(request, { ignoreSearch: true }))
      || (await shellCache.match(offlineDocumentFor(new URL(request.url).pathname)))
      || Response.error();
  }
}

async function cacheFirst(request) {
  const assetCache = await caches.open(ASSET_CACHE);
  const cached = await assetCache.match(request, { ignoreSearch: false });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type !== "opaque") await assetCache.put(request, response.clone());
  return response;
}

async function networkFirstResource(request) {
  const assetCache = await caches.open(ASSET_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type !== "opaque") {
      await assetCache.put(request, response.clone());
      return response;
    }
    return (await assetCache.match(request)) || response;
  } catch {
    return (await assetCache.match(request)) || Response.error();
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(installAppShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith("king-vadapav-") && !OWNED_CACHES.includes(name))
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  const strategy = cacheStrategyFor(url, self.location.origin);
  if (strategy === "network-only") return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  if (strategy === "cache-first") event.respondWith(cacheFirst(request));
  else if (strategy === "network-first") event.respondWith(networkFirstResource(request));
});
