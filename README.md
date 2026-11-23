# SmartPOS — Live Backend + Android APK

SmartPOS is a deployment-ready billing app:

- **Real database** (SQLite locally, Postgres optional in the cloud) for products, bills and bill items
- **Live barcode lookup** from [Open Food Facts](https://world.openfoodfacts.org/) — scan a real EAN/UPC barcode and get the real product name/brand/image, then set your own selling price
- **True offline support** — all UI libraries are vendored locally, bills created without internet are queued and synced when the connection returns, and stock is reconciled on reconnect
- **PIN login with signed tokens** — the API is no longer open by default
- **PWA** — installable from a browser
- **Capacitor Android project** — ready to build an installable APK, with **native Bluetooth thermal printing**

> The original `SmartBillingApplication.java` is kept for reference. The running backend is the Node/Express API in `server/` because this machine has no Java/JDK and Node deploys easily to free hosts.

## Project structure

```
smartpos/
├── www/                  # Frontend (HTML, CSS, JS, PWA manifest, service worker, icons)
│   ├── vendor/           # Local Bootstrap, Font Awesome, html5-qrcode, Capacitor BLE plugin
│   └── icons/            # PWA launcher icons
├── server/               # Live REST API + SQL database
│   ├── server.js
│   ├── db.js
│   ├── package.json
│   └── .env.example
├── android/              # Capacitor Android project (build APK here)
├── scripts/              # build-apk.js — sync + Gradle wrapper
├── render.yaml           # one-click Render deployment
├── capacitor.config.json
├── Dockerfile            # deploy anywhere that supports containers
└── docs/
    ├── DEPLOYMENT.md
    └── APK_BUILD_GUIDE.md
```

## 1. Run locally (2 minutes)

```bash
# Terminal 1 — backend + frontend on http://localhost:3000
cd server
npm install
npm start
```

Open <http://localhost:3000>. Login PIN is **1234** (Admin or Cashier).

The app shows **Live** in the top bar. Products and bills are written to a real SQL database at `data/smartpos.db` in the project root. That path is resolved from the project root (not the working directory), so Docker, `cd server && npm start` and `node server/server.js` all use the same file.

Useful API checks:

```bash
curl http://localhost:3000/api/health
curl -X POST http://localhost:3000/api/login -H "Content-Type: application/json" -d '{"pin":"1234"}'
# use the returned token as: Authorization: Bearer <token>
curl -H "Authorization: Bearer <token>" http://localhost:3000/api/products
curl -H "Authorization: Bearer <token>" http://localhost:3000/api/lookup/3017620422003
```

## 2. Make it live on the internet

Follow **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**. Short version:

1. Push this folder to a GitHub repository.
2. Create a free **Render** web service (Blueprint picks up `render.yaml`).
3. Copy the public URL (e.g. `https://smartpos.onrender.com`).
4. Set `SMARTPOS_PIN` and a long random `SMARTPOS_SECRET` in the host's environment.
5. In the app, tap **⚙** and confirm the API URL ends with `/api`, then **Test → Save**. The Test button calls the public `/api/health` endpoint, so it works before login too.

For data that survives redeploys, add a free Postgres `DATABASE_URL` (Supabase works well). See the deployment guide.

## 3. Build the Android APK

Follow **[docs/APK_BUILD_GUIDE.md](docs/APK_BUILD_GUIDE.md)**. Short version:

1. Install [Android Studio](https://developer.android.com/studio) (includes the Android SDK + JDK).
2. Run `npm install && npm run build:apk` — this syncs `www/` into `android/` and runs `gradlew assembleDebug`.
   Or open the **`android/`** folder in Android Studio and do **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
3. Copy `android/app/build/outputs/apk/debug/app-debug.apk` to your phone and install it.
4. On first launch, log in (needs a connection once), tap **⚙**, enter your live backend URL, **Test → Save**.

## How live data works

| Feature | Source |
| --- | --- |
| Product list, stock, prices | Your SQL database via `/api/products` |
| Bills, history, reports | Your SQL database via `/api/bills` |
| Unknown barcode | `/api/lookup/:barcode` → Open Food Facts (real product data) |
| No internet | Vendored UI + cached products + queued bills, synced automatically |
| Receipt printing | Native BLE plugin in the APK; Web Bluetooth in Chrome/Edge; Browser Print everywhere |

## Notes

- The barcode lookup service is free and community-maintained; a barcode that is not in its database returns "not found" and can still be added manually from the **Products** tab.
- **Security:** the default PIN is `1234`; change `SMARTPOS_PIN` on the server (and `localStorage.smartpos_pin` in the browser, or the PIN used at login). Set `SMARTPOS_SECRET` to a long random string in production. Tokens last 30 days. Login requires connectivity the first time; an already logged-in device keeps working offline. `SMARTPOS_AUTH=false` disables auth for local debugging only.
- **Idempotency:** every bill gets a `clientRef`. Re-sending a queued bill (or the whole `/api/bills/sync` batch) returns the original bill instead of creating a duplicate. Bill inserts and line items are committed atomically, and stock is decremented inside the same transaction.
- Bluetooth thermal printing works in the APK through `@capacitor-community/bluetooth-le` and in Chrome/Edge through Web Bluetooth. Browser Print is the universal fallback.
- The root `index.html` is only a redirect to `www/index.html`; edit files in `www/` and run `npx cap sync android` (or `npm run build:apk`) afterwards.
