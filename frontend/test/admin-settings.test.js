import assert from "node:assert/strict";
import test from "node:test";
import { settingsFormPayload, taxRateInputToBps } from "../src/admin-settings.js";

test("tax percentage input is stored in basis points without a hidden second field", () => {
  assert.equal(taxRateInputToBps("0"), 0);
  assert.equal(taxRateInputToBps("5"), 500);
  assert.equal(taxRateInputToBps("18.25"), 1825);
});

test("admin settings payload includes customer ordering mode and normalized PIN codes", () => {
  assert.deepEqual(settingsFormPayload({
    revision: 3,
    isOpen: true,
    customerOrderingEnabled: false,
    deliveryFee: "25",
    minimumOrder: "100",
    taxRateBps: "500",
    deliveryPincodes: "332404, 302001\n332404",
  }), {
    revision: 3,
    isOpen: true,
    customerOrderingEnabled: false,
    deliveryFee: 25,
    minimumOrder: 100,
    taxRateBps: 500,
    deliveryPincodes: ["332404", "302001", "332404"],
  });
});
