import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MongoRepository } from "../src/mongo-repository.js";

const projectRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const items = JSON.parse(await readFile(resolve(projectRoot, "frontend", "public", "menu.json"), "utf8"));
const repository = await MongoRepository.connect({ uri: process.env.MONGODB_URI, databaseName: process.env.MONGODB_DB_NAME });

try {
  const count = await repository.seedMenu(items);
  console.log(`Seeded ${count} menu items.`);
} finally {
  await repository.close();
}
