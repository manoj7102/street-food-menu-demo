# Deploy with MongoDB Atlas and Render

The browser app uses one canonical Node Web Service at `https://king-vadapav.onrender.com`. Node serves the compiled Vite frontend and `/api/*`, keeping login cookies, write-origin checks, and Server-Sent Events on the same service. The Blueprint also retains the legacy service: its non-API `GET`/`HEAD` requests redirect to the canonical origin, while API requests other than read-only health checks fail with HTTP 421. It never forwards or redirects an API mutation. Users of the old hostname must open the canonical site and sign in again because cookies are scoped to their original hostname.

Online payment setup is outside this project. Deployed orders continue to use cash on delivery.

## 1. Create the Atlas database

1. Create a MongoDB Atlas Free cluster (formerly M0).
2. Create a database user with read/write access to the `street-food-menu-app` database. Use a unique generated password.
3. Copy the `mongodb+srv://...` driver connection string and replace its password placeholder. Store the finished string only in `backend/.env` locally and Render's secret environment settings.
4. In the Render Web Service, open **Connect → Outbound** and copy every outbound CIDR range. Add those ranges to Atlas **Network Access**. Add your current development IP separately if the local app also needs Atlas access. Remove a temporary `0.0.0.0/0` rule after the exact addresses are working.

Atlas Free clusters have 0.5 GB (512 MB) of storage, which is enough for this catalogue and demo order data. It is not a 5 GB free tier. See [Atlas Free cluster limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/) and [Atlas network access](https://www.mongodb.com/docs/atlas/security/ip-access-list/).

The application creates its collections and indexes at startup. These include unique customer phone and OTP-challenge indexes, TTL indexes for OTPs, rate-limit windows, and sessions, plus customer-scoped order-idempotency and admin-audit indexes. The menu seed is idempotent and backfills missing local image paths without overwriting later admin price or availability changes.

## 2. Run and verify locally

From the repository root:

```sh
npm ci
cp backend/.env.example backend/.env
```

Use private values in `backend/.env`:

```dotenv
NODE_ENV=development
PORT=4173
MONGODB_URI=<Atlas connection string>
MONGODB_DB_NAME=street-food-menu-app
OTP_PROVIDER=development
DEV_OTP_CODE=123456
OTP_SECRET=<long random secret>
PUBLIC_ORIGIN=http://localhost:5174
ADMIN_PHONE=+91<10-digit administrator mobile number>
```

Generate `OTP_SECRET`, for example, with `openssl rand -hex 32`. Start both workspaces:

```sh
npm run dev
```

Open <http://localhost:5174>. Vite proxies `/api/*` to port 4173. In explicit development mode the fixed OTP is shown on the login page and no SMS is sent.

Run the automated checks and production build before deployment:

```sh
npm test
npm run build
```

## 3. Create the Render Web Service

The repository includes `render.yaml` with two retained Web Services. Before applying it, create an external Render **Environment Group** named exactly `king-vadapav-production`, populate the values below, and make it available to both services. The Blueprint references this existing group with `fromGroup`; it does not create the group, prompt for its secrets, or generate `OTP_SECRET`. Create that secret yourself, for example with `openssl rand -hex 32`. See [Render Blueprint environment group references](https://render.com/docs/blueprint-spec#referencing-an-environment-group).

Both service entries set `CANONICAL_ORIGIN=https://king-vadapav.onrender.com` explicitly. Keep this value identical on both services. Confirm that the canonical service is available at that hostname before directing users to it. For manual setup, create a **Web Service**, not a Static Site, with these values:

- **Root Directory:** leave empty
- **Runtime:** Node
- **Build Command:** `npm ci --include=dev && npm run build`
- **Start Command:** `npm start`
- **Health Check Path:** `/api/health`
- **Branch:** `main`
- **Plan:** the Blueprint uses Free for demos; choose a paid compute plan for dependable production availability

Free instances sleep after 15 minutes without incoming traffic and can take about a minute to wake. All Free services in a workspace share 750 instance hours per month; keeping both services awake continuously can exhaust that allowance. Free services cannot scale beyond one instance or attach a persistent disk. Build and bandwidth allowances also apply. Render recommends Free for previews and hobby work, not production; see [Render Free limitations](https://render.com/docs/free). The legacy redirect service also sleeps, so the first visit to an old URL can be delayed.

The Blueprint waits for the GitHub Actions test/build check to pass before automatically deploying a commit.

Render sets `NODE_ENV=production` before the build. `--include=dev` keeps Vite available for the frontend compilation; production dependencies are still the only packages required when the service starts.

Set these production environment variables in the external `king-vadapav-production` group:

```dotenv
NODE_ENV=production
MONGODB_URI=<Atlas connection string>
MONGODB_DB_NAME=street-food-menu-app
OTP_PROVIDER=twilio
TRUST_PROXY=true
PUBLIC_ORIGIN=https://king-vadapav.onrender.com
OTP_SECRET=<random 64-character or longer secret>
ADMIN_PHONE=+91<10-digit administrator mobile number>
TWILIO_ACCOUNT_SID=<Twilio Account SID>
TWILIO_AUTH_TOKEN=<Twilio Auth Token>
TWILIO_VERIFY_SERVICE_SID=<Twilio Verify Service SID beginning with VA>
```

Create a Twilio Verify service with the SMS channel enabled and its verification-code length set to **6 digits**, then copy its `VA...` service SID into `TWILIO_VERIFY_SERVICE_SID`. The login UI and API intentionally accept exactly six digits. Keep credentials and the generated `OTP_SECRET` only in the external environment group; none are defined in `render.yaml`.

Render automatically provides `PORT` and `RENDER_EXTERNAL_URL`. The backend binds to `0.0.0.0` in production. Set `PUBLIC_ORIGIN` explicitly to the canonical origin in the shared group so both service configurations agree; without it the API falls back to each service's own `RENDER_EXTERNAL_URL`. `TRUST_PROXY=true` trusts one Render proxy hop for rate limits. A future custom-domain migration must update `PUBLIC_ORIGIN`, both `CANONICAL_ORIGIN` entries, and the Android build origin together; adding a custom domain alone will continue redirecting browsers to the configured canonical hostname. Keep the canonical service at one instance: the current SSE broker is process-local and does not broadcast across replicas.

Never set `OTP_PROVIDER=development` in production. The fixed development code cannot be activated when `NODE_ENV=production`.

## 4. Activate and verify real SMS

Twilio Verify support is implemented, but credentials and destination approval are required before an SMS can be delivered:

1. Create a Verify service, keep its verification-code length at 6 digits, and confirm that its SMS channel can send to India.
2. Enable the required geographic permissions in Twilio.
3. If the account is on trial, verify the destination number when Twilio requires it.
4. Add the credentials to Render and deploy again.
5. Open the deployed `/login.html`, request a code, and complete login using the received code.

The provider starts and checks OTPs through Twilio Verify, has a request timeout, and avoids returning provider details to the browser. A Twilio trial can send only to verified tester numbers and its included trial units expire; production delivery to arbitrary customers requires a paid Twilio account. Atlas and Render do not supply SMS.

If Twilio is not configured, set `OTP_PROVIDER=disabled` so public sign-in fails closed rather than exposing the development OTP.

## 5. Production smoke test

After deployment, check these flows in order:

1. Open `https://king-vadapav.onrender.com/api/health` and the legacy service's `/api/health`. Expect `{"ok":true,"database":"connected"}`. A database failure should return HTTP 503. Visit a legacy menu or login URL and verify the HTTP 308 redirect preserves its path and query on the canonical origin. Verify that an old-host `/api/orders` request returns HTTP 421 without changing any order.
2. Load the menu and verify all 37 project-local product images appear.
3. Sign in as a customer with real SMS, add two delivery addresses, select one, and place a cash-on-delivery order.
4. In another browser session, open `/login.html?next=admin`, sign in using the exact `ADMIN_PHONE`, and open `/admin`. A different phone must remain a normal customer and must not gain admin access.
5. Confirm that the new order appears without manual polling. Advance it through each status and confirm the signed-in customer's page updates through the authenticated SSE connection.
   Retry the same checkout request with the same idempotency key and confirm the original order is returned instead of creating a duplicate.
6. Grant desktop notification permission from the admin dashboard if browser alerts are wanted. Alerts require the dashboard to remain connected and browser permission to remain granted.
7. Disable a menu item and confirm it stays visible but cannot be added to the cart. Restore it afterwards.
8. Confirm the Atlas allowlist contains the Render outbound ranges and the required developer IPs, with no broad temporary rule left behind.

SSE provides connected browser updates for new, changed, and cancelled orders. It does not send email, order-status SMS, courier messages, or background mobile push notifications.

## 6. Security checks

- Keep `.env` files, Atlas credentials, Twilio credentials, and `OTP_SECRET` out of Git.
- Use HTTPS and a production-only `OTP_SECRET`; do not reuse the sample value.
- Keep `PUBLIC_ORIGIN` accurate when using a custom domain because every `POST`, `PATCH`, and `DELETE` request is origin checked.
- Preserve the secure, HTTP-only, same-site session cookie settings.
- Keep the Content Security Policy and frame, MIME, referrer, permissions, and HTTPS transport headers enabled.
- Keep MongoDB-backed OTP request limits and local request limits enabled. A restart should not reset the shared limits.
- Do not add card details or payment credentials. This build intentionally supports cash on delivery only.
