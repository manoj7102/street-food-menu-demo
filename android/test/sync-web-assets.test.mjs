import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runInNewContext } from "node:vm";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const syncScript = path.resolve(testDirectory, "../scripts/sync-web-assets.mjs");

test("sync-web-assets replaces stale Android assets with the complete Vite build", async (t) => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), "king-vadapav-android-assets-"));
  t.after(() => rm(fixtureRoot, { recursive: true, force: true }));

  const source = path.join(fixtureRoot, "dist");
  const destination = path.join(fixtureRoot, "android-assets");
  await mkdir(path.join(source, "assets", "menu"), { recursive: true });
  await mkdir(destination, { recursive: true });
  const sourceHtml = "<!doctype html><html><head></head><body><main>offline shell</main></body></html>";
  await writeFile(path.join(source, "index.html"), sourceHtml);
  await writeFile(path.join(source, "menu.json"), "[]");
  await writeFile(path.join(source, "pwa-cache-policy.js"), "export function cacheStrategyFor() { return 'cache-first'; }");
  await writeFile(path.join(source, "assets", "menu", "tea.jpg"), "image bytes");
  await writeFile(path.join(destination, "stale.js"), "remove me");

  const result = spawnSync(process.execPath, [syncScript, source, destination], { encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    await readFile(path.join(destination, "index.html"), "utf8"),
    sourceHtml.replace("</head>", '  <script src="/android-print-bridge.js"></script>\n  </head>'),
  );
  assert.equal(await readFile(path.join(destination, "menu.json"), "utf8"), "[]");
  assert.equal(await readFile(path.join(destination, "assets", "menu", "tea.jpg"), "utf8"), "image bytes");
  const androidPolicySource = await readFile(path.join(destination, "pwa-cache-policy.js"), "utf8");
  const androidPolicy = await import(`data:text/javascript;base64,${Buffer.from(androidPolicySource).toString("base64")}`);
  assert.equal(
    androidPolicy.cacheStrategyFor(new URL("https://king-vadapav.onrender.com/assets/menu/tea.jpg"), "https://king-vadapav.onrender.com"),
    "network-first",
  );
  await assert.rejects(readFile(path.join(destination, "stale.js"), "utf8"), { code: "ENOENT" });
});

test("sync-web-assets installs the Android print shim without changing the browser build", async (t) => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), "king-vadapav-android-print-"));
  t.after(() => rm(fixtureRoot, { recursive: true, force: true }));

  const source = path.join(fixtureRoot, "dist");
  const destination = path.join(fixtureRoot, "android-assets");
  const browserHtml = "<!doctype html><html><head><title>Receipt</title></head><body></body></html>";
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, "index.html"), browserHtml);

  const result = spawnSync(process.execPath, [syncScript, source, destination], { encoding: "utf8" });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(path.join(source, "index.html"), "utf8"), browserHtml);
  const androidHtml = await readFile(path.join(destination, "index.html"), "utf8");
  assert.match(androidHtml, /<script src="\/android-print-bridge\.js"><\/script>/);

  const promptCalls = [];
  const windowObject = {
    prompt(...args) {
      promptCalls.push(args);
      return "printed";
    },
  };
  const bridgeScript = await readFile(path.join(destination, "android-print-bridge.js"), "utf8");
  runInNewContext(bridgeScript, { window: windowObject });
  windowObject.print();
  assert.deepEqual(promptCalls, [["__KING_VADAPAV_ANDROID_PRINT_V1__", ""]]);
});

test("Android printing throws a visible error when native printing is unsupported", async () => {
  const script = await readFile(new URL("../web/android-print-bridge.js", import.meta.url), "utf8");
  for (const response of ["unsupported", "", null, "failed"]) {
    const windowObject = { prompt: () => response };
    runInNewContext(script, { window: windowObject });
    assert.throws(() => windowObject.print(), /Printing is unavailable/);
  }
});
