import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHttpApiHandler, DevelopmentOtpProvider, DisabledOtpProvider } from "./api.js";
import { MongoRepository } from "./mongo-repository.js";
import { OrderEventBroker } from "./order-events.js";
import { TwilioOtpProvider } from "./twilio-otp-provider.js";

const backendDirectory = resolve(fileURLToPath(new URL("..", import.meta.url)));
const projectRoot = resolve(backendDirectory, "..");
const defaultStaticRoot = resolve(projectRoot, "frontend", "dist");
const menuPath = resolve(projectRoot, "frontend", "public", "menu.json");
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function staticCacheControl(relative) {
  const pathname = `/${relative.replace(/^\/+/, "")}`;
  if (extname(relative).toLowerCase() === ".html") return "no-cache";
  if (["/manifest.webmanifest", "/menu.json", "/pwa-cache-policy.js", "/service-worker.js"].includes(pathname)) return "no-cache";
  return "public, max-age=31536000, immutable";
}

function browserSecurityHeaders(production = false) {
  return {
    "content-security-policy": "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self' data:; form-action 'self'; frame-ancestors 'none'; img-src 'self' blob: data: https:; object-src 'none'; script-src 'self'; style-src 'self'",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    ...(production ? { "strict-transport-security": "max-age=31536000; includeSubDomains" } : {}),
  };
}

async function serveStatic(request, response, staticRoot, production = false) {
  const securityHeaders = browserSecurityHeaders(production);
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  } catch {
    response.writeHead(400, { ...securityHeaders, "content-type": "text/plain; charset=utf-8" });
    response.end("Invalid path");
    return;
  }

  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = resolve(staticRoot, relative);
  if (file !== staticRoot && !file.startsWith(`${staticRoot}/`)) {
    response.writeHead(400, { ...securityHeaders, "content-type": "text/plain; charset=utf-8" });
    response.end("Invalid path");
    return;
  }

  try {
    const data = await readFile(file);
    response.writeHead(200, {
      ...securityHeaders,
      "content-type": mimeTypes[extname(file).toLowerCase()] || "application/octet-stream",
      "cache-control": staticCacheControl(relative),
    });
    response.end(data);
  } catch {
    if (extname(relative)) {
      response.writeHead(404, { ...securityHeaders, "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    try {
      const fallback = relative === "login.html" ? "login.html" : "index.html";
      const data = await readFile(resolve(staticRoot, fallback));
      response.writeHead(200, { ...securityHeaders, "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
      response.end(data);
    } catch {
      response.writeHead(404, { ...securityHeaders, "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
    }
  }
}

export function createApplicationRequestHandler({ handleApi, staticRoot = defaultStaticRoot, production = process.env.NODE_ENV === "production", canonicalOrigin = process.env.CANONICAL_ORIGIN }) {
  if (typeof handleApi !== "function") throw new TypeError("createApplicationServer requires an API handler.");
  let canonical;
  if (canonicalOrigin) {
    try {
      canonical = new URL(canonicalOrigin);
      if (canonical.protocol !== "https:" || canonical.username || canonical.password
          || canonical.pathname !== "/" || canonical.search || canonical.hash) throw new Error();
    } catch {
      throw new TypeError("CANONICAL_ORIGIN must be an HTTPS origin without credentials, a path, query, or fragment.");
    }
  }
  return async (request, response) => {
    const requestedUrl = new URL(request.url, "http://localhost");
    const pathname = requestedUrl.pathname;
    const isApi = pathname === "/api" || pathname.startsWith("/api/");
    const isRead = request.method === "GET" || request.method === "HEAD";
    // Host comes from Render's request, never from an arbitrary forwarded-host header.
    // Health checks must continue to work on the retained legacy service.
    if (canonical && request.headers.host?.toLowerCase() !== canonical.host.toLowerCase()
        && !(pathname === "/api/health" && isRead)) {
      const securityHeaders = browserSecurityHeaders(production);
      if (!isApi && isRead) {
        response.writeHead(308, { ...securityHeaders, location: `${canonical.origin}${pathname}${requestedUrl.search}`, "cache-control": "no-store" });
        response.end();
      } else {
        response.writeHead(421, { ...securityHeaders, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        response.end(JSON.stringify({ error: `Open ${canonical.origin} to continue.` }));
      }
      return;
    }
    if (isApi) {
      for (const [name, value] of Object.entries(browserSecurityHeaders(production))) response.setHeader?.(name, value);
      return handleApi(request, response);
    }
    return serveStatic(request, response, staticRoot, production);
  };
}

export function createApplicationServer(options) {
  return createServer(createApplicationRequestHandler(options));
}

export function createOtpProvider(env = process.env, fetchImpl = globalThis.fetch) {
  if (env.OTP_PROVIDER === "twilio") {
    return new TwilioOtpProvider({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      verifyServiceSid: env.TWILIO_VERIFY_SERVICE_SID,
      fetchImpl,
    });
  }
  if (env.NODE_ENV === "development" && env.OTP_PROVIDER === "development") {
    return new DevelopmentOtpProvider(env.DEV_OTP_CODE || "123456");
  }
  return new DisabledOtpProvider();
}

async function main() {
  const repository = await MongoRepository.connect({ uri: process.env.MONGODB_URI, databaseName: process.env.MONGODB_DB_NAME });
  const menu = JSON.parse(await readFile(menuPath, "utf8"));
  await repository.seedMenu(menu);

  const provider = createOtpProvider(process.env);
  const eventBroker = new OrderEventBroker();
  const handleApi = createHttpApiHandler({ repository, otpProvider: provider, eventBroker, env: process.env });
  const server = createApplicationServer({ handleApi });
  const port = Number(process.env.PORT || 4173);
  const host = process.env.NODE_ENV === "production" ? "0.0.0.0" : (process.env.HOST || "127.0.0.1");
  server.listen(port, host, () => {
    console.log(`King Vadapav API listening on ${host}:${port}`);
    if (provider.exposesTestCode) console.log("Local-only OTP test mode is enabled. No SMS messages are sent.");
    else if (provider.isConfigured) console.log("SMS OTP delivery is enabled.");
    else console.log("OTP sending is disabled until an SMS provider is configured.");
  });

  const shutdown = () => server.close(async () => {
    await repository.close();
    process.exit(0);
  });
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
