import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicRoot = path.join(frontendRoot, "public");

test("every menu item has a distinct, permanent local image", async () => {
  const menu = JSON.parse(await readFile(path.join(publicRoot, "menu.json"), "utf8"));
  const problems = [];
  const paths = new Set();
  const contentHashes = new Map();

  for (const item of menu) {
    if (typeof item.image !== "string" || item.image.length === 0) {
      problems.push(`${item.id}: missing image path`);
      continue;
    }

    if (/^https?:\/\//i.test(item.image)) {
      problems.push(`${item.id}: image must not be an http(s) URL`);
      continue;
    }

    if (!/^\/assets\/menu\/[a-z0-9-]+\.(?:avif|jpe?g|png|webp)$/i.test(item.image)) {
      problems.push(`${item.id}: image must live under /assets/menu`);
      continue;
    }

    if (paths.has(item.image)) {
      problems.push(`${item.id}: image path is shared with another item`);
      continue;
    }
    paths.add(item.image);

    const diskPath = path.join(publicRoot, item.image.slice(1));
    try {
      const bytes = await readFile(diskPath);
      if (bytes.length === 0) {
        problems.push(`${item.id}: image file is empty`);
        continue;
      }
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (contentHashes.has(hash)) {
        problems.push(`${item.id}: image content duplicates ${contentHashes.get(hash)}`);
      } else {
        contentHashes.set(hash, item.id);
      }
    } catch (error) {
      if (error?.code === "ENOENT") problems.push(`${item.id}: image file does not exist`);
      else throw error;
    }
  }

  assert.deepEqual(problems, []);
  assert.equal(paths.size, menu.length);
  assert.equal(contentHashes.size, menu.length);
});
