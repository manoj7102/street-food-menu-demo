import assert from "node:assert/strict";
import { test } from "node:test";
import * as menuTools from "../src/cart.js";

const { calculateCart, changeQuantity, filterMenu, normalizeCart } = menuTools;

const menu = [
  { id: "vada", name: "Garlic Vadapav", category: "vadapav", description: "Garlic and spice", price: 25 },
  { id: "tea", name: "Tea", category: "drinks", description: "Fresh tea", price: 15 },
];

test("normalizeCart drops unknown, fractional, and out-of-range quantities", () => {
  assert.deepEqual(normalizeCart({ vada: 2, tea: 1.5, unknown: 4, "bad": 120 }, menu), { vada: 2 });
});

test("normalizeCart removes a menu item that an admin has made unavailable", () => {
  const cart = normalizeCart({ vada: 1, tea: 2 }, [menu[0], { ...menu[1], availableForOrder: false }]);
  assert.deepEqual(cart, { vada: 1 });
});

test("changeQuantity returns a bounded cart without mutating the original", () => {
  const original = { vada: 99 };
  assert.deepEqual(changeQuantity(original, "vada", 1), { vada: 99 });
  assert.deepEqual(changeQuantity(original, "vada", -99), {});
  assert.deepEqual(original, { vada: 99 });
});

test("calculateCart totals each menu item's price times its quantity", () => {
  assert.deepEqual(calculateCart(menu, { vada: 2, tea: 3 }), { count: 5, total: 95 });
});

test("filterMenu matches category and case-insensitive search together", () => {
  assert.deepEqual(filterMenu(menu, { category: "vadapav", query: "GARLIC" }), [menu[0]]);
  assert.deepEqual(filterMenu(menu, { category: "drinks", query: "garlic" }), []);
});

test("menu highlights use the cheapest item that customers can currently order", () => {
  assert.equal(typeof menuTools.minimumOrderablePrice, "function", "minimumOrderablePrice must be exported");
  assert.equal(menuTools.minimumOrderablePrice([
    { id: "sold-out-tea", price: 10, availableForOrder: false },
    { id: "tea", price: 18, availableForOrder: true },
    { id: "vada", price: 25 },
  ]), 18);
  assert.equal(menuTools.minimumOrderablePrice([]), null);
});

test("menu highlights ignore malformed prices instead of advertising a fake zero price", () => {
  assert.equal(menuTools.minimumOrderablePrice([
    { id: "missing", price: null },
    { id: "empty", price: "" },
    { id: "negative", price: -1 },
    { id: "valid", price: 19 },
  ]), 19);
});
