# Deploy SmartPOS to the internet

The backend serves both the API (`/api/...`) and the web app, so after deployment **one URL** is all you need — for the browser, the PWA and the Android APK.

## Before you start

1. Create a free GitHub account if you don't have one.
2. Put this whole folder in a GitHub repository:
   ```bash
   git init
   git add .
   git commit -m "SmartPOS live backend"
   git branch -M main
   git remote add origin https://github.com/<your-username>/smartpos.git
   git push -u origin main
   ```
   (`.gitignore` already excludes `node_modules`, local databases and build files.)

## Option A — Render (easiest, free tier)

1. Sign up at <https://render.com> and choose **New → Blueprint**.
2. Connect the GitHub repository. Render finds `render.yaml` at the repo root (it uses `rootDir: server`).
3. Name the service (e.g. `smartpos`) and deploy.
4. In **Environment**, add `SMARTPOS_PIN` (your store PIN) and `SMARTPOS_SECRET` (a long random string used to sign login tokens).
5. Wait until the status is **Live**. Open the provided URL, e.g.
   `https://smartpos.onrender.com`.
6. Log in with your PIN. Tap **⚙** → make sure URL is
   `https://smartpos.onrender.com/api` → **Test → Save**. The Test button uses the public `/api/health` endpoint.

> Render's free plan uses an ephemeral filesystem: a local SQLite file is erased when the service restarts. For real, permanent data, do the Postgres step below.

### Add permanent cloud data (recommended)

1. Create a free project at <https://supabase.com>.
2. In **Project Settings → Database → Connection strings**, copy the **Transaction pooler** URI. It looks like:
   `postgresql://postgres.xxxx:PASSWORD@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`
3. In Render → your service → **Environment**, add:
   - `DATABASE_URL` = the URI above
   - `PGSSL` = `false` (Supabase pooler uses its own TLS handling; if you get an SSL error, remove this variable)
4. Render restarts automatically. The tables are created on first boot.

The app now stores products and bills in a real hosted Postgres database and survives redeploys.

## Option B — Railway

1. <https://railway.app> → **New Project → Deploy from GitHub repo**.
2. Select the repository; Railway detects `server/package.json`.
3. Set **Root Directory** to `server` (Settings → Build).
4. Add environment variable `DATABASE_URL` if using Supabase/Postgres.
5. Generate a domain under **Settings → Networking** and open it.

## Option C — Any Docker host (Fly.io, VPS, etc.)

The root `Dockerfile` builds the API + web app:

```bash
docker build -t smartpos .
docker run -p 3000:3000 -e DATABASE_URL="postgresql://..." smartpos
```

For Fly.io: `fly launch`, then `fly secrets set DATABASE_URL=...`, then `fly deploy`.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | no | Listening port (hosts set this automatically) |
| `DATABASE_URL` | no | Postgres connection string; without it SQLite is used |
| `PGSSL` | no | `false` disables TLS verification if your provider handles TLS itself |
| `SQLITE_PATH` | no | Directory for `smartpos.db`, resolved from the project root (default `data`) |
| `SMARTPOS_PIN` | recommended | Login PIN (default `1234`) |
| `SMARTPOS_SECRET` | **yes in production** | Secret for signing 30-day login tokens; keep it stable across deploys |
| `SMARTPOS_AUTH` | no | Set to `false` only for local debugging; disables auth entirely |
| `CORS_ORIGIN` | no | Comma-separated allowed origins (default `*`) |

## Verify the deployment

```bash
curl https://<your-app>.onrender.com/api/health
TOKEN=$(curl -s -X POST https://<your-app>.onrender.com/api/login \
  -H 'Content-Type: application/json' -d '{"pin":"YOUR_PIN"}' | jq -r .token)
curl -H "Authorization: Bearer $TOKEN" https://<your-app>.onrender.com/api/lookup/3017620422003
```

The lookup should return real product data (`Nutella`, brand `Ferrero`) — that confirms live barcode lookup is working from the cloud. Note that `/api/health` and `/api/login` are public; every other `/api` route requires the bearer token.

## CORS

The API allows all origins by default (needed for the APK calling a remote backend). To restrict it, set the environment variable:

```
CORS_ORIGIN=https://your-app.onrender.com,http://localhost:3000
```

## Troubleshooting

| Problem | Fix |
| --- | --- |
| App returns to the login screen | Token expired (30 days) or `SMARTPOS_SECRET` changed; log in again |
| App shows **Offline** | Tap ⚙ and check the API URL; open `/api/health` in a browser |
| Barcodes return "not found" | That barcode is not in Open Food Facts; add the product manually in **Products** |
| Database resets after restart | Add `DATABASE_URL` (Postgres) as described above |
| Camera does not start | Serve over HTTPS (all major hosts do) and allow camera permission |
| Render free service sleeps | First request after inactivity takes ~30–60 seconds; that is normal |
