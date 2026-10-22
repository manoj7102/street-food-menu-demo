import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function readProjectFile(relativePath) {
  return readFile(path.join(projectRoot, relativePath), "utf8");
}

test("one root npm project exposes frontend and backend workspaces", async () => {
  const rootPackage = JSON.parse(await readProjectFile("package.json"));
  assert.deepEqual(rootPackage.workspaces, ["frontend", "backend"]);
  assert.ok(rootPackage.scripts.dev);
  assert.ok(rootPackage.scripts.build);
  assert.ok(rootPackage.scripts.test);
});

test("the Vite public catalogue keeps 37 uniquely identified, priced menu items", async () => {
  const menu = JSON.parse(await readProjectFile("frontend/public/menu.json"));
  assert.equal(menu.length, 37);
  assert.equal(new Set(menu.map((item) => item.id)).size, menu.length);
  assert.ok(menu.every((item) => item.name && item.description && Number.isFinite(item.price) && item.price > 0));
  assert.equal(menu.find((item) => item.id === "garlic-cheese-vadapav").price, 35);
});

test("Vite serves React frontend and proxies API requests to the backend", async () => {
  const frontendPackage = JSON.parse(await readProjectFile("frontend/package.json"));
  const viteConfig = await readProjectFile("frontend/vite.config.js");
  const index = await readProjectFile("frontend/index.html");
  const app = await readProjectFile("frontend/src/App.jsx");
  assert.ok(frontendPackage.dependencies.react);
  assert.ok(frontendPackage.dependencies["react-dom"]);
  assert.ok(frontendPackage.devDependencies.vite);
  assert.match(viteConfig, /proxy[\s\S]*\/api[\s\S]*4173/);
  assert.match(index, /\/src\/main\.jsx/);
  assert.match(app, /Log in/);
  assert.match(app, /Continue to details/);
  assert.match(app, /Order Received/);
});

test("local frontend stays on the origin expected by the backend", async () => {
  const viteConfig = await readProjectFile("frontend/vite.config.js");
  const envExample = await readProjectFile("backend/.env.example");
  const readme = await readProjectFile("README.md");
  assert.match(viteConfig, /port:\s*5174/);
  assert.match(viteConfig, /strictPort:\s*true/);
  assert.match(envExample, /^PUBLIC_ORIGIN=http:\/\/localhost:5174$/m);
  assert.match(readme, /localhost:5174/);
});

test("the manual database seed command reads the canonical frontend catalogue", async () => {
  const seedScript = await readProjectFile("backend/scripts/seed-menu.js");
  assert.match(seedScript, /frontend["',\s]+["']public["',\s]+["']menu\.json/);
  const repository = await readProjectFile("backend/src/mongo-repository.js");
  assert.match(repository, /databaseName \|\| "street-food-menu-app"/);
});
