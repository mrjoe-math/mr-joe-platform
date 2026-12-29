# مستر جو — deploy notes

This package is the whole platform: the site, the admin page, the data and the videos.
It runs on a plain Node install with **no npm dependencies**.

## 1. What is inside

```
server.js          the server: pages, code login, signed video streaming, admin API, uploads
public/            index.html, lesson.html, admin.html, assets, fonts, KaTeX, icons, manifest, sw.js
data/db.json       live data: courses, prices, lessons, student codes
data/seed-db.json  the same data as a starting point, used automatically on a fresh volume
media/             the lesson videos uploaded through admin (empty in the repo)
package.json       start script only, no dependencies
.env.example       every environment variable, documented
```

## 2. Environment variables

| Variable | Required | What happens if it is missing |
|---|---|---|
| `PORT` | no | defaults to 8080. Render/Fly/Koyeb set it for you. |
| `ADMIN_PASSWORD` | **yes** | falls back to the literal `mrjoe2026`, which anyone can guess. Set it. |
| `APP_SECRET` | **yes** | a random secret is generated at every boot, so every video link handed out before the restart stops working. Set a fixed random string. |
| `DATA_DIR` | no | defaults to `./data`. Point it at a mounted disk to keep data across deploys. |
| `MEDIA_DIR` | no | defaults to `./media`. Point it at a mounted disk to keep uploaded videos. |

Generate the secret once, keep it:

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 3. Start command

```
node server.js
```

Site on `/`, admin page on `/admin.html`. Node 18 or newer (built and tested on Node 22).

## 4. Storage: does it survive a redeploy?

**No, not by default.** Storage is two things on the local filesystem: `data/db.json` (courses, prices, lessons, codes) and `media/*.mp4` (the videos). On a host with an ephemeral filesystem — Render's free plan, Fly without a volume, Koyeb's free tier — both are wiped on every deploy, restart and (on Render) every spin-down after 15 idle minutes.

What that means in practice: on a fresh disk the server starts from `data/seed-db.json`, which holds the six grade courses with twelve empty lesson slots each and no access codes, but **anything he adds afterwards is lost**, and **every uploaded video disappears**, which is the part that matters most.

Fixes, smallest first:

1. **A persistent disk (no code change).** Render attaches a disk only to a paid instance (Starter, $7/month). Mount it, for example at `/var/data`, then set `DATA_DIR=/var/data` and `MEDIA_DIR=/var/media` with a second mount, or mount one disk at `/var` and use `DATA_DIR=/var/data`, `MEDIA_DIR=/var/media`. Nothing else to change: the server creates the folders and seeds the data file on first boot.
2. **Free object storage instead of the disk (small code change).** Supabase's free plan gives 500 MB of database and 1 GB of file storage with no card, so the JSON could live in one row and the videos in a storage bucket. That is roughly 40 lines in `server.js` (a read on boot, a write after every admin change, and uploads going to the bucket). 1 GB holds a handful of lessons, not a term.
3. **Keep videos off the server entirely.** Upload each lesson to an unlisted YouTube video or to Cloudflare R2 (10 GB free, but R2 requires a card on file) and store only the link. This is the only route where the free tiers do not run out after a few lessons.

Until one of these is done, the honest statement is: the platform works, but it is a demo — a restart resets it.

## 5. Deploying on Render's free plan

Render's own docs: free web services need **no payment method**, get an `onrender.com` subdomain with a managed TLS certificate, run a real Node process, and spin down after 15 minutes without traffic (the next request wakes them, which takes about a minute). Source: https://render.com/docs/free and https://render.com/docs/your-first-deploy

Render deploys from a Git repository, so there are two free accounts: GitHub for the code, Render for the hosting.

**Step 1 — GitHub (holds the code)**
1. github.com → Sign up (free, no card) → verify the email.
2. New repository → name `mr-joe-platform` → **Private** → Create repository.
3. On the empty repo page: "uploading an existing file" → drag in everything from this package (keep the folder structure) → Commit changes.
   The command-line alternative, from the package folder:
   ```
   git init && git add . && git commit -m "platform"
   git branch -M main
   git remote add origin https://github.com/<his-username>/mr-joe-platform.git
   git push -u origin main
   ```

**Step 2 — Render (runs it)**
1. render.com → Sign up → **Sign up with GitHub** → authorize.
2. Dashboard → **New +** → **Web Service**.
3. "Build and deploy from a Git repository" → Next → pick `mr-joe-platform` → Connect.
4. Fill the form exactly:
   - **Name**: `mr-joe-platform` (this becomes the URL: `https://mr-joe-platform.onrender.com`)
   - **Region**: `Frankfurt` (closest to Egypt)
   - **Branch**: `main`
   - **Root Directory**: leave empty
   - **Runtime**: `Node`
   - **Build Command**: `npm install --omit=dev`
   - **Start Command**: `node server.js`
   - **Instance Type**: `Free`
5. **Advanced** → **Environment Variables** → add:
   - `ADMIN_PASSWORD` = the password he wants for /admin.html
   - `APP_SECRET` = the random string generated above
   - (only if a disk is attached later) `DATA_DIR`, `MEDIA_DIR`
   Do **not** set `PORT`; Render provides it.
6. **Create Web Service** → first deploy runs → the URL appears at the top of the service page.
7. Check `https://<name>.onrender.com/` (site) and `/admin.html` (admin login).

**Step 3 — make it his PWA**
Open the URL on the phone → the install banner appears → تثبيت (Android/Chrome) or Share → إضافة إلى الشاشة الرئيسية (iPhone). After that the platform opens full screen with no browser bar.

## 6. What breaks on a fresh host, and what to check after the first deploy

- **Data and videos reset** (see section 4). The seed brings back the six grade courses with their empty lesson slots and no access codes; everything he added later is gone.
- **`APP_SECRET` unset** → video links die on every restart, mid-lesson, for students already watching.
- **`ADMIN_PASSWORD` unset** → `/admin.html` is protected by `mrjoe2026`.
- **Sessions live in memory.** Every restart or spin-down signs every student out and logs the admin out. They just re-enter their code.
- **The WhatsApp messages contain `http://localhost:8080`.** After deploy, replace it in the admin page's رسايل الواتساب tab with the real `https://…onrender.com` link.
- **Cold starts.** A free instance sleeps after 15 minutes idle; the first visitor waits up to a minute. For a lesson platform that is the price of free; a paid instance removes it.
- **Uploads on a free instance** are slow and can time out on large files. Videos should be compressed before upload (a 10-minute 1080p lesson is ~300 MB uncompressed).
- **No absolute local paths** in the code: everything is resolved from the app folder or from `DATA_DIR`/`MEDIA_DIR`, so it runs from any directory.
- **HTTPS is required for the PWA.** Render gives it automatically; a plain HTTP host would break installation and the service worker.

## Making it survive a restart on a free host

Render's free plan wipes the disk on every deploy and every wake from sleep, so anything
the teacher adds is lost. Set these three env vars to keep it, with no card and no new account:

| var | what it is |
| --- | --- |
| `GH_TOKEN` | a GitHub token with `repo` scope, for the account that owns the private data repo |
| `GH_DATA_REPO` | `owner/name` of a **private** repo that holds `db.json` |
| `GH_RELEASE_ID` | the id of a release inside that repo; lesson videos are stored as its assets |

How it behaves once set:
- boot reads `db.json` from the repo; every admin save writes it back as a commit
- if that boot read fails (bad token, network, GitHub error) the run serves its local copy and
  **never writes to the repo**, and admin saves answer 503 instead of pretending to save, so a
  failed read can never push the bundled seed over his real data
- an uploaded video becomes a release asset; the lesson keeps its asset id
- playback is checked by us (code + subscription + signed link) and the bytes are streamed
  from the release asset through the server, so the phone always gets `video/mp4`
  (the storage serves a generic download type, which iPhone refuses to play)

Bandwidth: the free instance includes 100 GB/month outbound, and every video view passes
through it. A 60 MB lesson is ~1,600 full views a month.
