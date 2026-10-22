import { access, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "../..");
const source = path.resolve(process.argv[2] || path.join(projectRoot, "frontend/dist"));
const destination = path.resolve(process.argv[3] || path.join(projectRoot, "android/app/src/main/assets/www"));
const androidCachePolicy = path.join(projectRoot, "android/web/pwa-cache-policy.js");
const androidPrintBridge = path.join(projectRoot, "android/web/android-print-bridge.js");
const androidPrintScriptTag = '<script src="/android-print-bridge.js"></script>';

if (source === destination || destination.startsWith(`${source}${path.sep}`)) {
  throw new Error("The Android asset destination must be separate from the Vite build directory.");
}

await access(path.join(source, "index.html"));
await rm(destination, { recursive: true, force: true });
await mkdir(path.dirname(destination), { recursive: true });
await cp(source, destination, { recursive: true });
await cp(androidCachePolicy, path.join(destination, "pwa-cache-policy.js"));
await cp(androidPrintBridge, path.join(destination, "android-print-bridge.js"));

const destinationEntries = await readdir(destination, { withFileTypes: true });
for (const entry of destinationEntries) {
  if (!entry.isFile() || !entry.name.endsWith(".html")) continue;
  const documentPath = path.join(destination, entry.name);
  const document = await readFile(documentPath, "utf8");
  if (!document.includes("</head>")) throw new Error(`${entry.name} does not contain a closing head element.`);
  const androidDocument = document.replace("</head>", `  ${androidPrintScriptTag}\n  </head>`);
  await writeFile(documentPath, androidDocument);
}

console.log(`Synced web assets from ${source} to ${destination}`);
