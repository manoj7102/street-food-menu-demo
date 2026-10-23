import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const frontendFile = async (path) => {
  try {
    return await readFile(new URL(`../${path}`, import.meta.url), "utf8");
  } catch {
    return "";
  }
};

const importIfPresent = async (path) => {
  try {
    return await import(new URL(`../${path}`, import.meta.url));
  } catch {
    return {};
  }
};

test("the web app manifest is installable and uses King Vadapav branding", async () => {
  const source = await frontendFile("public/manifest.webmanifest");
  assert.notEqual(source, "", "manifest.webmanifest should exist");
  const manifest = JSON.parse(source);

  assert.equal(manifest.name, "King Vadapav");
  assert.equal(manifest.short_name, "King Vadapav");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.theme_color, "#215743");
  assert.ok(manifest.icons.some((icon) => icon.sizes === "192x192" && icon.purpose.includes("any")));
  assert.ok(manifest.icons.some((icon) => icon.sizes === "512x512" && icon.purpose.includes("maskable")));
});

test("customer documents expose the manifest and Android app metadata", async () => {
  const pages = await Promise.all(["index.html", "login.html", "addresses.html"].map(frontendFile));

  for (const page of pages) {
    assert.match(page, /rel="manifest" href="\/manifest\.webmanifest"/);
    assert.match(page, /name="mobile-web-app-capable" content="yes"/);
    assert.match(page, /name="apple-mobile-web-app-capable" content="yes"/);
    assert.match(page, /name="apple-mobile-web-app-title" content="King Vadapav"/);
  }
});

test("PWA cache policy keeps private API requests on the network and picks safe offline documents", async () => {
  const policy = await importIfPresent("public/pwa-cache-policy.js");
  assert.equal(typeof policy.cacheStrategyFor, "function");
  assert.equal(typeof policy.offlineDocumentFor, "function");

  assert.equal(policy.cacheStrategyFor(new URL("https://king.example/api/menu"), "https://king.example"), "network-only");
  assert.equal(policy.cacheStrategyFor(new URL("https://king.example/api/session"), "https://king.example"), "network-only");
  assert.equal(policy.cacheStrategyFor(new URL("https://king.example/menu.json"), "https://king.example"), "network-first");
  assert.equal(policy.cacheStrategyFor(new URL("https://king.example/manifest.webmanifest"), "https://king.example"), "network-first");
  assert.equal(policy.cacheStrategyFor(new URL("https://king.example/assets/menu/tea.jpg"), "https://king.example"), "cache-first");
  assert.equal(policy.cacheStrategyFor(new URL("https://other.example/photo.jpg"), "https://king.example"), "network-only");
  assert.equal(policy.offlineDocumentFor("/login.html"), "/login.html");
  assert.equal(policy.offlineDocumentFor("/addresses.html"), "/addresses.html");
  assert.equal(policy.offlineDocumentFor("/admin"), "/index.html");
});

test("service worker registration uses the root scope and module worker", async () => {
  const registration = await importIfPresent("src/register-pwa.js");
  assert.equal(typeof registration.registerPwa, "function");
  const calls = [];
  const navigatorObject = {
    serviceWorker: {
      register: async (...args) => {
        calls.push(args);
        return { update: async () => calls.push(["update"]) };
      },
    },
  };

  const result = await registration.registerPwa({ navigatorObject });
  assert.equal(result, true);
  assert.deepEqual(calls[0], ["/service-worker.js", { scope: "/", type: "module" }]);
});

test("the app entrypoint registers the PWA and the worker keeps API traffic out of caches", async () => {
  const [mainSource, workerSource] = await Promise.all([
    frontendFile("src/main.jsx"),
    frontendFile("public/service-worker.js"),
  ]);

  assert.match(mainSource, /registerPwa/);
  assert.match(workerSource, /strategy === "network-only"/);
  assert.match(workerSource, /request\.method !== "GET"/);
  assert.match(workerSource, /menu\.json/);
  assert.match(workerSource, /offlineDocumentFor/);
});
