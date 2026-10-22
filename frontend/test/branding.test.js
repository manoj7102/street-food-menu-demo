import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

test("the customer and login documents identify the site as King Vadapav and use a vada pav favicon", async () => {
  const [indexHtml, loginHtml] = await Promise.all([source("index.html"), source("login.html")]);

  assert.match(indexHtml, /<title>King Vadapav<\/title>/);
  assert.match(loginHtml, /<title>Log in · King Vadapav<\/title>/);
  for (const html of [indexHtml, loginHtml]) {
    assert.match(html, /rel="icon"[^>]+href="\/assets\/brand\/king-vadapav-256\.png"/);
  }
});

test("customer, login, and admin headers render the King Vadapav name and vada pav logo", async () => {
  const [app, login, admin] = await Promise.all([
    source("src/App.jsx"),
    source("src/Login.jsx"),
    source("src/Admin.jsx"),
  ]);

  for (const file of [app, login, admin]) {
    assert.match(file, /King Vadapav/);
    assert.match(file, /\/assets\/brand\/king-vadapav-256\.png/);
  }
});

test("the admin menu form uses a required-on-create image picker with preview", async () => {
  const admin = await source("src/Admin.jsx");

  assert.match(admin, /type="file"/);
  assert.match(admin, /accept=\{MENU_IMAGE_ACCEPT\}/);
  assert.match(admin, /admin-image-preview/);
  assert.doesNotMatch(admin, /Image URL or site path/);
});

