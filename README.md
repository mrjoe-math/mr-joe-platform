# منصة مستر جو — working prototype + deployment plan

A minimal, real lesson platform for a math teacher in Egypt: landing page, code login,
entitled lesson page, and a server-side-protected video. Built and verified on
2026-12-26. Nothing was published, registered or paid for.

## What is in here

```
server.js            Node server, no dependencies: static files, /api, signed video stream
public/index.html    Landing page: hero, course cards, prices, login by code, FAQ
public/lesson.html   Lesson page: video player, accumulated solution steps, files, next lessons
public/assets/       style.css (dark board theme, RTL, Cairo font), app.js (login + player)
public/vendor/katex  KaTeX for real math typesetting
media/               empty: lesson videos are uploaded through the admin page
data/codes.json      legacy, empty: access codes live in data/db.json
data/lessons.json    legacy, empty: lessons live in data/db.json
tools/shots.js       Puppeteer harness: screenshots + video/readyState checks
tools/frames.html    renders the board frames used for the placeholder video
```

Run it:

```
node server.js                 # http://localhost:8080
DEMO_LOGIN=1 node server.js    # adds /api/demo-login?code=... for screenshots only
```

No demo codes ship in the repo. `data/seed-db.json` and `data/db.json` carry the six grade
courses with twelve empty lesson slots each and an empty `codes` map, and the sample video was
removed, so a first boot on a fresh host shows the real (empty) platform, never a working demo login.

## What actually works (verified)

- Login by code, HttpOnly session cookie, 30 days.
- Expired code -> "الكود ده انتهى" ; unknown code -> "الكود مش موجود".
- Lesson API returns 401 without a session, 403 when the course is not in the student's codes.
- Video URL is HMAC-signed with a 3-hour expiry. `/media/...` returns 403 without a valid
  signature, and 206 partial content with one (range requests work, so seeking works).
- Player: 1920x1080, 43.7s, readyState 4 in Chrome, seek to 0:31 verified from a real frame.
- Pages render RTL with shaped Arabic, KaTeX math, Western digits, on 1440px and 390px.

## Production shape (the same code, hosted for ~$0)

| Piece | Service | Why | Price |
|---|---|---|---|
| Pages + functions | Cloudflare Pages | static site + API, unlimited static bandwidth | $0 (500 builds/mo) |
| Video storage/CDN | Cloudflare R2 | **no egress fees**, 10 GB free | $0 up to 10 GB, then $0.0185/GB-mo |
| Signed video URLs | Cloudflare Worker | short-lived HMAC links, same as server.js | $0 (100k req/day free) |
| Accounts / DB | Supabase | email or code login, students, entitlements | $0 (50k users, pauses when idle); $25/mo Pro |
| Domain | Cloudflare Registrar | at cost, free SSL | ~$10-11/yr |
| Alternative video | Cloudflare Stream | zero encoding work, token-protected | $5 per 1,000 min stored + $1 per 1,000 min delivered |

Monthly cost for 100 students, 40 lessons x 15 min (about 9 GB, 12,000 watched minutes):

- R2 route: **$0-2 + ~$1 domain = roughly 55-160 EGP/month**
- Stream route: $5 storage + $12 delivery = **~$17 = ~920 EGP/month**
- Ready-made Egyptian platform (Snatr, Nov 2026 prices): **999 EGP/month for 100 students**,
  1,999 for 200, 2,999 for 400, payments and video encryption included.

USD/EGP ~54 (Egyptian customs rate, 26 Dec 2026).

## Two scenarios, and what changes

**A. Only his own students (start here).** Codes handed out in class or on WhatsApp, paid by
Vodafone Cash / InstaPay, teacher marks the code paid in a small admin list. No checkout, no
business registration, no tax setup. This is what the prototype does today.

**B. Selling lessons to outside students.** Adds: public catalogue and marketing pages,
online checkout, receipts, refunds, renewals, password reset, support load. Payment gateways
in Egypt charge 2.75% + 2-3 EGP per card (Kashier 2.75% + 2 EGP; Paymob 2.75% + 3 EGP) and
normally ask for a commercial registry + tax card + bank account in the business name. Without
a registry, the realistic routes are an individual-friendly gateway (e.g. Gammal Tech's
individual accounts - vendor claim, needs checking) or an existing platform that already
collects payments. Egyptian .com.eg domain needs a commercial registry or tax card and starts
at 1,300 EGP/year, so use a .com for now.

## What it cannot do yet

- No admin panel for him to add a lesson or issue a code (edit JSON today; ~half a day to build).
- No live classes, no auto-graded quizzes, no exam bank, no parent reports.
- No app. Mobile browser only (it is responsive).
- Video protection is deterrence, not DRM: signed links stop link-sharing and direct
  downloads; screen recording is always possible.
- Codes are single-factor: someone who shares a code shares the account.
- Payments are manual in scenario A by design.
- Not deployed. No domain, no Cloudflare account, no Supabase project created.

## Suggested build order

1. Deploy what exists to Pages + R2 with 5 real lessons (~1 day).
2. Admin page: add lesson, upload video, create/expire codes (~1 day).
3. Progress tracking + "continue where you left off" per student (~half day).
4. If he decides to sell publicly: checkout + entitlement webhook (~2 days) once the
   business side is settled.

## Note on lesson videos

The placeholder video was removed from the repo so the seed carries no sample media.
Real lessons come from /workspace/pipe as 1080p mp4 with burned-in captions; the player takes
any mp4, or HLS once we package for R2.
