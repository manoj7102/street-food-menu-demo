const CACHEABLE_FILE = /\.(?:css|gif|jpe?g|js|mjs|png|svg|webp|woff2?)$/i;

export function cacheStrategyFor(url, applicationOrigin) {
  if (!(url instanceof URL) || url.origin !== applicationOrigin) return "network-only";
  if (/^\/api\/menu-images\/[a-z0-9-]{1,80}$/.test(url.pathname) && /^[a-zA-Z0-9_-]+$/.test(url.searchParams.get("v") || "")) return "cache-first";
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return "network-only";
  if (url.pathname === "/service-worker.js" || url.pathname === "/pwa-cache-policy.js") return "network-only";
  if (url.pathname === "/menu.json" || url.pathname === "/manifest.webmanifest") return "network-first";
  if (url.pathname.startsWith("/assets/") || CACHEABLE_FILE.test(url.pathname)) return "cache-first";
  return "network-first";
}

export function offlineDocumentFor(pathname) {
  if (pathname.endsWith("/login.html")) return "/login.html";
  if (pathname.endsWith("/addresses.html")) return "/addresses.html";
  return "/index.html";
}
