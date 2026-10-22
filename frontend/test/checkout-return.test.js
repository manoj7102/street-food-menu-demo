import assert from "node:assert/strict";
import test from "node:test";
import { checkoutReturnLocation, selectCheckoutAddress } from "../src/checkout-return.js";

const addresses = [
  { id: "work", fullName: "Work Recipient", isDefault: false },
  { id: "home", fullName: "Home Recipient", isDefault: true },
];

test("checkout return uses the requested saved address", () => {
  assert.equal(selectCheckoutAddress(addresses, "work"), addresses[0]);
});

test("checkout return falls back to the default and then first saved address", () => {
  assert.equal(selectCheckoutAddress(addresses, "missing"), addresses[1]);
  assert.equal(selectCheckoutAddress([{ id: "first" }, { id: "second" }], "missing")?.id, "first");
  assert.equal(selectCheckoutAddress([], "missing"), null);
});

test("checkout return URL consumes checkout fields and preserves unrelated query parameters", () => {
  assert.equal(
    checkoutReturnLocation("https://king.example/index.html?continue=checkout&address=home&campaign=lunch#menu"),
    "/index.html?campaign=lunch#menu",
  );
});
