import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const source = async (file) => {
  try {
    return await readFile(new URL(`../${file}`, import.meta.url), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
};

test("delivery addresses have their own Vite page and route", async () => {
  const [html, vite, main] = await Promise.all([
    source("addresses.html"),
    source("vite.config.js"),
    source("src/main.jsx"),
  ]);

  assert.match(html, /<title>Delivery addresses · King Vadapav<\/title>/);
  assert.match(html, /src="\/src\/main\.jsx"/);
  assert.match(vite, /addresses:\s*"addresses\.html"/);
  assert.match(main, /import Addresses from "\.\/Addresses\.jsx"/);
  assert.match(main, /endsWith\("\/addresses\.html"\)\s*\?\s*<Addresses \/>/);
});

test("the menu links to the address page instead of rendering address management inline", async () => {
  const app = await source("src/App.jsx");

  assert.match(app, /addresses\.html/);
  assert.doesNotMatch(app, /className="address-book"/);
  assert.doesNotMatch(app, /accountTab/);
  assert.doesNotMatch(app, /saveAddress/);
});

test("the address page keeps authenticated CRUD behavior and sends signed-out customers through login", async () => {
  const addresses = await source("src/Addresses.jsx");

  assert.match(addresses, /fetch\("\/api\/session"/);
  assert.match(addresses, /new URLSearchParams\(\{ next: "addresses" \}\)/);
  assert.match(addresses, /window\.location\.replace\(loginUrl\)/);
  assert.match(addresses, /fetch\("\/api\/addresses"/);
  assert.match(addresses, /method:\s*editing\s*\?\s*"PATCH"\s*:\s*"POST"/);
  assert.match(addresses, /method:\s*"DELETE"/);
  assert.match(addresses, /isDefault:\s*true/);
  assert.match(addresses, /continue=checkout&address=\$\{encodeURIComponent\(address\.id\)\}/);
  assert.match(addresses, />Use this address</);
});

test("returning from address management waits for saved addresses before opening checkout", async () => {
  const app = await source("src/App.jsx");

  assert.match(app, /const \[addressesLoading, setAddressesLoading\] = useState\(true\)/);
  assert.match(app, /if \(customer && !isPrintMode && addressesLoading\) return/);
  assert.match(app, /selectCheckoutAddress\(addresses, requestedAddressId\)/);
  assert.match(app, /setCheckoutName\(selectedAddress\?\.fullName \|\| customer\.name \|\| ""\)/);
});

test("phone login can return customers to the dedicated address page", async () => {
  const login = await source("src/Login.jsx");

  assert.match(login, /requestedNext === "addresses"/);
  assert.match(login, /nextStep === "addresses"/);
  assert.match(login, /window\.location\.replace\(`addresses\.html/);
});
