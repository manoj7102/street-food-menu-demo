# King Vadapav

A full-stack food ordering app built with React, Vite, Node.js, and MongoDB Atlas. The customer site and admin dashboard are kept in one repository and served by one Node web service in production.

The catalogue contains 37 items and the prices transcribed from the supplied menu boards. Every menu card uses its own project-local image, so the default catalogue does not depend on an external image host.

## Project layout

```text
frontend/   React customer and admin interfaces, Vite config, menu data, and local assets
backend/    Node API, MongoDB repository, SMS adapter, live-event broker, and tests
android/    Native Android WebView shell, packaged offline assets, and APK build instructions
scripts/    Root development launcher
docs/       Deployment instructions
```

## Run locally

Requirements: Node.js 22 or newer and a MongoDB database. An Atlas Free cluster (formerly M0) is enough for development and this demo.

```sh
npm ci
cp backend/.env.example backend/.env
```

Set `MONGODB_URI`, `OTP_SECRET`, and `ADMIN_PHONE` in `backend/.env`, then start both workspaces from the project root:

```sh
npm run dev
```

Open <http://localhost:5174>. Vite serves React and forwards `/api` requests to the Node API on port 4173.

Local development uses `OTP_PROVIDER=development`. The login screen displays `DEV_OTP_CODE` (default `123456`) instead of sending a text message. This fixed code is disabled in production. To test actual SMS locally, configure the Twilio variables described in [Atlas and Render setup](docs/deploy-atlas-render.md) and set `OTP_PROVIDER=twilio`.

Only the normalized phone number in `ADMIN_PHONE` can open the admin dashboard. After signing in with that number, open <http://localhost:5174/admin>.

## Commands

```sh
npm test       # backend, frontend, and Android asset-sync tests
npm run build  # production Vite build in frontend/dist
npm start      # serve the built frontend and API together
npm run seed   # idempotently seed/backfill the menu in MongoDB
npm run android:sync # build and copy the frontend into the Android project
```

The Android source uses the same responsive frontend, packages an offline menu shell, and sends live `/api/*` requests to `https://king-vadapav.onrender.com`. WebView remote debugging is disabled even in debug APKs. See [Android build instructions](android/README.md) for local requirements and the debug workflow. The manual signed-release workflow requires GitHub Actions secrets named `KING_VADAPAV_ANDROID_KEYSTORE_BASE64`, `KING_VADAPAV_ANDROID_KEYSTORE_PASSWORD`, `KING_VADAPAV_ANDROID_KEY_ALIAS`, and `KING_VADAPAV_ANDROID_KEY_PASSWORD`. It produces a verified direct-distribution APK only after those secrets are configured and the workflow succeeds; no signing key or password belongs in Git.

The backend also seeds the 37 menu items from `frontend/public/menu.json` when it starts. Existing prices and availability set by an administrator are preserved; missing local image paths are backfilled.

## Customer features

- Browse the 37-item menu, search by name, and filter by category.
- Add items, change quantities, and keep the cart in browser storage through login.
- Open phone login from the header even when the cart is empty, or sign in while continuing to checkout.
- Verify an Indian mobile number by development OTP locally or Twilio SMS when production credentials are configured.
- Save, edit, reuse, and remove multiple delivery addresses.
- See server-calculated item prices, delivery fee, tax, minimum-order rules, and supported delivery PIN codes.
- Place cash-on-delivery orders and view personal order history. Checkout retries reuse an idempotency key so a lost response or double click cannot create a second order.
- Receive private in-page status updates over Server-Sent Events (SSE) while signed in.
- Cancel an order while its status is still `Order Received`.

## Admin features

- Access is restricted to the single phone configured in `ADMIN_PHONE`; a normal customer session cannot use admin endpoints.
- Add and edit products, descriptions, categories, prices, and uploaded product images.
- Disable an item while keeping it visible to customers, or archive and restore it.
- View incoming orders and advance them through `Order Received` → `Preparing` → `Out for Delivery` → `Delivered`.
- Receive live incoming-order and status updates over SSE. The dashboard can also show desktop alerts after the administrator grants browser notification permission.
- Open or close checkout and configure delivery fee, minimum order, tax rate, and supported PIN codes.
- Record admin menu, settings, and order-status changes in the audit collection.

## Data and security

MongoDB stores menu items, uploaded product images, customers, OTP challenges, OTP rate-limit counters, sessions, addresses, orders, restaurant settings, and admin audit events. The `/api/health` check verifies database connectivity instead of reporting healthy when MongoDB is unavailable.

The backend validates request bodies and prices orders from current database values. It uses shared MongoDB-backed OTP limits, atomic OTP-attempt consumption, additional process-level request limits, expiring OTP/session records, random server-side sessions with HTTP-only cookies, same-origin checks for every write, customer-scoped order idempotency, authenticated SSE streams that revalidate the session, and sequential order-status transitions. Production responses include Content Security Policy, clickjacking, MIME-sniffing, referrer, permissions, and HTTPS transport headers.

Keep `backend/.env` private. Never commit the Atlas password, Twilio auth token, or `OTP_SECRET`.

## SMS, live updates, and payments

The application supports real SMS through Twilio Verify, but delivery only becomes active after valid Twilio credentials, a Verify Service SID, geographic permissions, and any required destination verification are configured. Configure the Verify service to send **6-digit codes** because the login UI and API accept exactly six digits. A Twilio trial works only with verified tester numbers; general customer delivery requires a paid account. Atlas and Render do not provide SMS delivery.

Order events update connected customer and admin pages immediately. These are private browser SSE updates, and optional admin desktop alerts only work while the dashboard is connected and the browser has permission. There is no courier integration, background mobile push, email notification, or order-status SMS.

Orders use **cash on delivery**. Online payment collection is intentionally excluded: there is no payment gateway, card form, payment webhook, or stored payment credential.

The Render Blueprint retains both services but directs browser traffic to `https://king-vadapav.onrender.com`; old-host API calls fail safely instead of splitting live events across services. Create the external `king-vadapav-production` environment group and its secrets before applying the Blueprint. The Free plan is suited to demos, sleeps when idle, and shares a monthly runtime allowance across services. Keep the canonical app at one instance while SSE uses an in-process broker. See [Atlas and Render setup](docs/deploy-atlas-render.md) for configuration and limits. Image provenance is documented in [frontend/PHOTO_CREDITS.md](frontend/PHOTO_CREDITS.md).
