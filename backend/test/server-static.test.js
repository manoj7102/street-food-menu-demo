import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApplicationRequestHandler } from "../src/server.js";

test("production server serves the built Vite pages and forwards API requests", async (t) => {
  const staticRoot = await mkdtemp(path.join(os.tmpdir(), "street-food-dist-"));
  t.after(() => rm(staticRoot, { recursive: true, force: true }));
  await mkdir(path.join(staticRoot, "assets"));
  await writeFile(path.join(staticRoot, "index.html"), "<main>Vite menu</main>");
  await writeFile(path.join(staticRoot, "login.html"), "<main>Phone login</main>");
  await writeFile(path.join(staticRoot, "addresses.html"), "<main>Saved addresses</main>");
  await writeFile(path.join(staticRoot, "manifest.webmanifest"), "{\"name\":\"King Vadapav\"}");
  await writeFile(path.join(staticRoot, "service-worker.js"), "self.skipWaiting();");
  await writeFile(path.join(staticRoot, "pwa-cache-policy.js"), "export const safe = true;");
  await writeFile(path.join(staticRoot, "menu.json"), "[]");
  await writeFile(path.join(staticRoot, "assets", "app.js"), "export const ready = true;");

  const handleRequest = createApplicationRequestHandler({
    staticRoot,
    production: true,
    handleApi: async (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    },
  });
  const request = async (url) => {
    const result = { status: 0, headers: {}, body: "" };
    const response = {
      writeHead(status, headers) { result.status = status; result.headers = headers; },
      end(body = "") { result.body = String(body); },
    };
    await handleRequest({ url, method: "GET", headers: {} }, response);
    return result;
  };

  assert.equal((await request("/")).body, "<main>Vite menu</main>");
  const home = await request("/");
  assert.match(home.headers["content-security-policy"], /default-src 'self'/);
  assert.match(home.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.match(home.headers["content-security-policy"], /img-src 'self' blob: data: https:/);
  assert.equal(home.headers["x-frame-options"], "DENY");
  assert.equal(home.headers["referrer-policy"], "strict-origin-when-cross-origin");
  assert.equal(home.headers["permissions-policy"], "camera=(), microphone=(), geolocation=()");
  assert.equal(home.headers["strict-transport-security"], "max-age=31536000; includeSubDomains");
  const login = await request("/login.html");
  assert.equal(login.body, "<main>Phone login</main>");
  assert.equal(login.headers["cache-control"], "no-cache");
  const addresses = await request("/addresses.html");
  assert.equal(addresses.body, "<main>Saved addresses</main>");
  assert.equal(addresses.headers["cache-control"], "no-cache");
  assert.equal((await request("/assets/app.js")).body, "export const ready = true;");
  assert.equal((await request("/assets/app.js")).headers["cache-control"], "public, max-age=31536000, immutable");
  const manifest = await request("/manifest.webmanifest");
  assert.equal(manifest.headers["content-type"], "application/manifest+json; charset=utf-8");
  assert.equal(manifest.headers["cache-control"], "no-cache");
  assert.equal((await request("/service-worker.js")).headers["cache-control"], "no-cache");
  assert.equal((await request("/pwa-cache-policy.js")).headers["cache-control"], "no-cache");
  assert.equal((await request("/menu.json")).headers["cache-control"], "no-cache");
  assert.deepEqual(JSON.parse((await request("/api/health")).body), { ok: true });
  assert.equal((await request("/missing.js")).status, 404);
});

function canonicalHandlerRequest({ url = "/", method = "GET", host = "legacy-menu.onrender.com", forwardedHost } = {}) {
  let apiCalls = 0;
  const handleRequest = createApplicationRequestHandler({
    canonicalOrigin: "https://king-vadapav.onrender.com",
    production: true,
    handleApi: (_request, response) => {
      apiCalls += 1;
      response.writeHead(200, {});
      response.end("api");
    },
  });
  const result = { status: 0, headers: {}, body: "" };
  return handleRequest({ url, method, headers: { host, "x-forwarded-host": forwardedHost } }, {
    setHeader(name, value) { result.headers[name] = value; },
    writeHead(status, headers) { result.status = status; Object.assign(result.headers, headers); },
    end(body = "") { result.body = String(body); },
  }).then(() => ({ ...result, apiCalls }));
}

test("legacy browser GET and HEAD requests redirect to the fixed canonical origin with path and query", async () => {
  for (const method of ["GET", "HEAD"]) {
    const result = await canonicalHandlerRequest({ url: "/login.html?next=admin", method });
    assert.equal(result.status, 308);
    assert.equal(result.headers.location, "https://king-vadapav.onrender.com/login.html?next=admin");
    assert.equal(result.body, "");
    assert.equal(result.apiCalls, 0);
  }
});

test("legacy API requests fail closed without forwarding writes or streaming across services", async () => {
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const result = await canonicalHandlerRequest({ url: "/api/orders", method });
    assert.equal(result.status, 421);
    assert.equal(result.apiCalls, 0);
    assert.equal(result.headers.location, undefined);
    assert.equal(JSON.parse(result.body).error, "Open https://king-vadapav.onrender.com to continue.");
  }
});

test("both services retain health checks and only the canonical Host can use the API", async () => {
  const health = await canonicalHandlerRequest({ url: "/api/health" });
  assert.equal(health.status, 200);
  assert.equal(health.apiCalls, 1);
  const canonical = await canonicalHandlerRequest({ url: "/api/orders", method: "POST", host: "king-vadapav.onrender.com" });
  assert.equal(canonical.status, 200);
  assert.equal(canonical.apiCalls, 1);
  const spoofed = await canonicalHandlerRequest({ url: "/api/orders", method: "POST", forwardedHost: "king-vadapav.onrender.com" });
  assert.equal(spoofed.status, 421);
  assert.equal(spoofed.apiCalls, 0);
});

test("canonical redirects cannot be turned into an open redirect and never replay unsafe methods", async () => {
  const result = await canonicalHandlerRequest({ url: "//attacker.example/login.html?next=https://attacker.example" });
  assert.equal(result.status, 308);
  assert.equal(new URL(result.headers.location).origin, "https://king-vadapav.onrender.com");
  const write = await canonicalHandlerRequest({ url: "/login.html", method: "POST" });
  assert.equal(write.status, 421);
  assert.equal(write.headers.location, undefined);
});

test("canonical origin configuration rejects credentials, paths and non-HTTPS URLs", () => {
  for (const canonicalOrigin of ["http://menu.example", "https://user:password@menu.example", "https://menu.example/path", "https://menu.example/?x=1", "not-a-url"]) {
    assert.throws(() => createApplicationRequestHandler({ handleApi() {}, canonicalOrigin }), /CANONICAL_ORIGIN/);
  }
});
