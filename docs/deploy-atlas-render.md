# Deploy with MongoDB Atlas and Render

The production app runs as one Node Web Service. Node serves both the compiled Vite frontend and `/api/*`, which keeps login cookies, write-origin checks, and the Server-Sent Events stream on the same origin.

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

The repository includes `render.yaml`, so it can be created as a Render Blueprint. For manual setup, create a **Web Service**, not a Static Site, with these values:

- **Root Directory:** leave empty
- **Runtime:** Node
- **Build Command:** `npm ci --include=dev && npm run build`
- **Start Command:** `npm start`
- **Health Check Path:** `/api/health`
- **Branch:** `main`
- **Plan:** choose the required Web Service plan; a free instance may spin down while idle

The Blueprint waits for the GitHub Actions test/build check to pass before automatically deploying a commit.

Render sets `NODE_ENV=production` before the build. `--include=dev` keeps Vite available for the frontend compilation; production dependencies are still the only packages required when the service starts.

Set these production environment variables in Render:

```dotenv
NODE_ENV=production
MONGODB_URI=<Atlas connection string>
MONGODB_DB_NAME=street-food-menu-app
OTP_PROVIDER=twilio
TRUST_PROXY=true
OTP_SECRET=<random 64-character or longer secret>
ADMIN_PHONE=+91<10-digit administrator mobile number>
TWILIO_ACCOUNT_SID=<Twilio Account SID>
TWILIO_AUTH_TOKEN=<Twilio Auth Token>
TWILIO_VERIFY_SERVICE_SID=<Twilio Verify Service SID beginning with VA>
```

Create a Twilio Verify service with the SMS channel enabled and its verification-code length set to **6 digits**, then copy its `VA...` service SID into `TWILIO_VERIFY_SERVICE_SID`. The login UI and API intentionally accept exactly six digits. Keep all credentials in Render's secret settings. The committed `render.yaml` marks these values as unsynchronized secrets and generates `OTP_SECRET`.

Render automatically provides `PORT` and `RENDER_EXTERNAL_URL`. The backend binds to `0.0.0.0` in production and uses `RENDER_EXTERNAL_URL` as the allowed write origin when `PUBLIC_ORIGIN` is absent. `TRUST_PROXY=true` trusts exactly the single Render proxy hop so per-IP rate limits use the real client address without accepting arbitrary forwarded values. Set `PUBLIC_ORIGIN=https://your-domain.example` when using a custom production domain. It must match the browser origin exactly.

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

1. Open `https://<service>.onrender.com/api/health`. Expect `{"ok":true,"database":"connected"}`. A database failure should return HTTP 503.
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
