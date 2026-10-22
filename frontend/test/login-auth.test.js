import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAuthPayload, shouldContinueAuthenticatedSession } from "../src/login-auth.js";

test("admin login requests are marked for server-side administrator validation", () => {
  assert.deepEqual(buildAuthPayload("admin", { phone: "9601197952" }), {
    phone: "9601197952",
    purpose: "admin",
  });
  assert.deepEqual(buildAuthPayload("admin", { phone: "9601197952", code: "123456" }), {
    phone: "9601197952",
    code: "123456",
    purpose: "admin",
  });
});

test("normal customer login stays separate from the admin login purpose", () => {
  assert.deepEqual(buildAuthPayload("checkout", { phone: "9601197953" }), {
    phone: "9601197953",
    purpose: "customer",
  });
});

test("an authenticated non-admin session cannot skip the admin login form", () => {
  assert.equal(shouldContinueAuthenticatedSession("admin", { authenticated: true, isAdmin: false }), false);
  assert.equal(shouldContinueAuthenticatedSession("admin", { authenticated: true, isAdmin: true }), true);
  assert.equal(shouldContinueAuthenticatedSession("checkout", { authenticated: true, isAdmin: false }), true);
  assert.equal(shouldContinueAuthenticatedSession("menu", { authenticated: false, isAdmin: false }), false);
});
