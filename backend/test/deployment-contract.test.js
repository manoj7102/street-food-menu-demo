import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("Render keeps the old hostname live while creating the King Vadapav service from one secret group", async () => {
  const blueprint = await readFile(new URL("../../render.yaml", import.meta.url), "utf8");
  assert.match(blueprint, /name:\s*king-vadapav-legacy/);
  assert.match(blueprint, /name:\s*king-vadapav(?:\s|$)/);
  assert.equal((blueprint.match(/type:\s*web/g) || []).length, 2);
  assert.match(blueprint, /runtime:\s*node/);
  assert.match(blueprint, /plan:\s*free/);
  assert.match(blueprint, /buildCommand:\s*npm ci --include=dev && npm run build/);
  assert.match(blueprint, /startCommand:\s*npm start/);
  assert.match(blueprint, /healthCheckPath:\s*\/api\/health/);
  assert.match(blueprint, /autoDeployTrigger:\s*checksPass/);
  assert.equal((blueprint.match(/fromGroup:\s*king-vadapav-production/g) || []).length, 2);
  assert.equal((blueprint.match(/key:\s*CANONICAL_ORIGIN\s+value:\s*https:\/\/king-vadapav\.onrender\.com/g) || []).length, 2);
  assert.doesNotMatch(blueprint, /TWILIO_MESSAGING_SERVICE_SID/);
  assert.doesNotMatch(blueprint, /mongodb\+srv:\/\//, "database credentials must never be committed");
  assert.doesNotMatch(blueprint, /AC[a-f0-9]{20,}/i, "Twilio credentials must never be committed");
});

test("GitHub workflows use maintained Node 24 action runtimes", async () => {
  const workflowUrls = [
    new URL("../../.github/workflows/ci.yml", import.meta.url),
    new URL("../../.github/workflows/android.yml", import.meta.url),
    new URL("../../.github/workflows/android-release.yml", import.meta.url),
  ];
  const workflows = (await Promise.all(workflowUrls.map((url) => readFile(url, "utf8")))).join("\n");

  assert.doesNotMatch(workflows, /actions\/checkout@v[1-6]\b/);
  assert.doesNotMatch(workflows, /actions\/setup-node@v[1-6]\b/);
  assert.doesNotMatch(workflows, /actions\/setup-java@v[1-5]\b/);
  assert.doesNotMatch(workflows, /actions\/upload-artifact@v[1-6]\b/);
  assert.doesNotMatch(workflows, /gradle\/actions\/setup-gradle@v[1-5]\b/);
});
