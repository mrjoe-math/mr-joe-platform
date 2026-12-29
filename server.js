/* مستر جو platform — prototype server (no dependencies)
   Student: code login -> entitled lesson -> signed video stream.
   Admin:   password login -> manage courses, lessons (upload or existing file), codes.
   State lives in data/db.json (a real database replaces it in production).
*/
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
// DATA_DIR / MEDIA_DIR can point at a mounted disk or another volume; both default to the app folder
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const MEDIA = process.env.MEDIA_DIR || path.join(ROOT, 'media');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SEED_FILE = path.join(ROOT, 'data', 'seed-db.json');
const SECRET = process.env.APP_SECRET || crypto.randomBytes(32).toString('hex');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'mrjoe2026';

/* ---------- durable storage on a free private GitHub repo ----------
   The free host wipes its disk on every restart. When these three are set, the
   data file lives in a private repo and lesson videos live as release assets,
   so nothing the teacher adds is lost, at zero cost and with no extra account.
   GH_TOKEN        fine-grained/classic token with repo scope
   GH_DATA_REPO    owner/name of the private repo that holds db.json
   GH_RELEASE_ID   id of the release inside that repo that holds the videos   */
const GH_TOKEN = process.env.GH_TOKEN || '';
const GH_REPO = process.env.GH_DATA_REPO || '';
const GH_RELEASE = process.env.GH_RELEASE_ID || '';
const REMOTE = !!(GH_TOKEN && GH_REPO);

function gh(method, apiPath, opts = {}) {
  const { body, headers = {}, host = 'api.github.com' } = opts;
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
    const req = https.request({
      host, path: apiPath, method,
      headers: Object.assign({
        'Authorization': 'Bearer ' + GH_TOKEN,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'mr-joe-platform',
        'X-GitHub-Api-Version': '2022-11-28'
      }, payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}, headers)
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let parsed = null;
        try { parsed = JSON.parse(raw.toString('utf8')); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, json: parsed, raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

let dbSha = null;
async function loadDBRemote() {
  const r = await gh('GET', `/repos/${GH_REPO}/contents/db.json`);
  // null means the repo really has no db.json yet (404). Anything else that goes wrong throws,
  // so a failed read can never be mistaken for an empty repo and pushed back over live data.
  if (r.status === 404) return null;
  if (r.status !== 200 || !r.json || !r.json.content) throw new Error('remote db read failed: HTTP ' + r.status);
  dbSha = r.json.sha;
  return JSON.parse(Buffer.from(r.json.content, 'base64').toString('utf8'));
}
async function saveDBRemote() {
  const content = Buffer.from(JSON.stringify(db, null, 2)).toString('base64');
  const put = sha => gh('PUT', `/repos/${GH_REPO}/contents/db.json`, {
    body: { message: 'db update ' + new Date().toISOString(), content, branch: 'main', ...(sha ? { sha } : {}) }
  });
  let r = await put(dbSha);
  if (r.status === 409) { // someone else wrote first: take the fresh sha and retry once
    const cur = await gh('GET', `/repos/${GH_REPO}/contents/db.json`);
    if (cur.status === 200 && cur.json) { dbSha = cur.json.sha; r = await put(dbSha); }
  }
  if ((r.status === 200 || r.status === 201) && r.json && r.json.content) {
    dbSha = r.json.content.sha;
    return true;
  }
  throw new Error('remote db save failed: HTTP ' + r.status + ' ' + (r.json && r.json.message ? r.json.message : ''));
}

function loadDB() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch (e) {
    // first boot on a fresh volume: start from the bundled seed so courses and codes are there
    try { return JSON.parse(fs.readFileSync(SEED_FILE, 'utf8')); }
    catch (e2) { return { courses: {}, lessons: {}, codes: {} }; }
  }
}
for (const dir of [DATA_DIR, MEDIA]) { try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {} }
// a mounted volume starts empty: copy the bundled videos in once so nothing 404s on first boot
try {
  const bundled = path.join(ROOT, 'media');
  if (path.resolve(MEDIA) !== path.resolve(bundled) && fs.existsSync(bundled)) {
    for (const f of fs.readdirSync(bundled)) {
      const dest = path.join(MEDIA, f);
      if (!fs.existsSync(dest)) fs.copyFileSync(path.join(bundled, f), dest);
    }
  }
} catch (e) {}
let db = loadDB();
try { if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch (e) {}
let remoteChain = Promise.resolve();
// stays false when the boot read failed: that run serves its local copy and never writes over the repo
let remoteWritable = true;
function saveDB() {
  try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch (e) { console.error('local save failed:', e.message); }
  if (!REMOTE) return Promise.resolve(true);
  if (!remoteWritable) {
    console.error('save NOT pushed: the boot read from ' + GH_REPO + ' failed, so this run will not overwrite it');
    return Promise.resolve(false);
  }
  remoteChain = remoteChain
    .then(() => saveDBRemote())
    .catch(e => { console.error(e.message); return false; });
  return remoteChain;
}

/* lesson videos: private release assets, handed to the browser as short-lived links */
const assetCache = new Map();
function assetUrl(id) {
  const hit = assetCache.get(id);
  if (hit && hit.exp > Date.now()) return Promise.resolve(hit.url);
  return new Promise(resolve => {
    const req = https.request({
      host: 'api.github.com',
      path: `/repos/${GH_REPO}/releases/assets/${id}`,
      method: 'GET',
      headers: { 'Authorization': 'Bearer ' + GH_TOKEN, 'Accept': 'application/octet-stream', 'User-Agent': 'mr-joe-platform' }
    }, res => {
      const loc = res.headers.location;
      res.destroy();
      if (!loc) return resolve(null);
      assetCache.set(id, { url: loc, exp: Date.now() + 40 * 60 * 1000 });
      resolve(loc);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}
/* serve a stored video through us so the phone always gets a real video/mp4
   (the storage hands it out as a generic download, which iPhone refuses to play) */
function proxyVideo(req, res, loc) {
  const u = new URL(loc);
  const headers = { 'User-Agent': 'mr-joe-platform' };
  if (req.headers.range) headers.Range = req.headers.range;
  const up = https.request({ host: u.hostname, path: u.pathname + u.search, method: 'GET', headers }, r => {
    const h = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' };
    if (r.headers['content-length']) h['Content-Length'] = r.headers['content-length'];
    if (r.headers['content-range']) h['Content-Range'] = r.headers['content-range'];
    res.writeHead(r.statusCode || 200, h);
    r.pipe(res);
  });
  up.on('error', () => { try { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('الفيديو مش متاح دلوقتي'); } catch (e) {} });
  req.on('close', () => { try { up.destroy(); } catch (e) {} });
  up.end();
}
function uploadAsset(name, stream) {
  const len = Number(stream.headers['content-length'] || 0);
  const ext = path.extname(name).toLowerCase();
  const type = ext === '.mp4' ? 'video/mp4' : ext === '.webm' ? 'video/webm'
    : ext === '.m4v' ? 'video/x-m4v' : ext === '.mp3' ? 'audio/mpeg' : 'application/octet-stream';
  return new Promise((resolve, reject) => {
    const r = https.request({
      host: 'uploads.github.com',
      path: `/repos/${GH_REPO}/releases/${GH_RELEASE}/assets?name=${encodeURIComponent(name)}`,
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + GH_TOKEN,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'mr-joe-platform',
        'Content-Type': type,
        'Content-Length': len
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {}
        resolve({ status: res.statusCode, json: j });
      });
    });
    r.on('error', reject);
    stream.pipe(r);
  });
}

const sessions = new Map(); // token -> {role, name, courses, code, exp}
const SESSION_HOURS = 24 * 30;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.pdf': 'application/pdf'
};

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function getSession(req, role) {
  const t = cookies(req)[role === 'admin' ? 'mj_admin' : 'mj_session'];
  const s = t && sessions.get(t);
  if (!s || s.role !== role) return null;
  if (s.exp < Date.now()) { sessions.delete(t); return null; }
  return Object.assign({ token: t }, s);
}
function newSession(role, data) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, Object.assign({ role, exp: Date.now() + SESSION_HOURS * 3600e3 }, data));
  return token;
}
function sign(lessonId, exp) {
  return crypto.createHmac('sha256', SECRET).update(lessonId + ':' + exp).digest('hex');
}
function readBody(req, limit = 2e5) {
  return new Promise(resolve => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > limit) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(d || '{}')); } catch { resolve({}); } });
  });
}
function serveStatic(res, filePath) {
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}
function streamVideo(req, res, filePath) {
  fs.stat(filePath, (err, st) => {
    if (err) { res.writeHead(404); return res.end('no video'); }
    const size = st.size;
    const headers = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=0' };
    const range = req.headers.range;
    if (!range) {
      res.writeHead(200, Object.assign(headers, { 'Content-Length': size }));
      return fs.createReadStream(filePath).pipe(res);
    }
    const m = /bytes=(\d*)-(\d*)/.exec(range) || [];
    let start = m[1] ? parseInt(m[1], 10) : 0;
    let end = m[2] ? parseInt(m[2], 10) : size - 1;
    if (isNaN(start) || isNaN(end) || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size });
      return res.end();
    }
    end = Math.min(end, size - 1);
    res.writeHead(206, Object.assign(headers, {
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': end - start + 1
    }));
    fs.createReadStream(filePath, { start, end }).pipe(res);
  });
}
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(url.pathname);

  /* ---------------- student auth ---------------- */
  if (p === '/api/login' && req.method === 'POST') {
    const body = await readBody(req);
    const code = String(body.code || '').trim().toUpperCase();
    const rec = db.codes[code];
    if (!rec) return json(res, 401, { error: 'الكود مش موجود. راجع مستر جو.' });
    if (rec.expires && new Date(rec.expires) < new Date()) return json(res, 403, { error: 'الكود ده انتهى، جدده مع مستر جو.' });
    const token = newSession('student', { code, name: rec.name, courses: rec.courses });
    res.setHeader('Set-Cookie', `mj_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`);
    return json(res, 200, { name: rec.name, courses: rec.courses });
  }
  if (p === '/api/logout' && req.method === 'POST') {
    const s = getSession(req, 'student');
    if (s) sessions.delete(s.token);
    res.setHeader('Set-Cookie', 'mj_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return json(res, 200, { ok: true });
  }
  if (p === '/api/me') {
    const s = getSession(req, 'student');
    if (!s) return json(res, 401, { error: 'not signed in' });
    return json(res, 200, { name: s.name, courses: s.courses });
  }
  if (p === '/api/courses') {
    const list = Object.entries(db.courses).filter(([, c]) => c.active !== false)
      .map(([id, c]) => {
        const ls = Object.values(db.lessons).filter(l => l.course === id);
        return { id, title: c.title, grade: c.grade, price: c.price, lessons: ls.length, ready: ls.filter(l => l.file).length };
      });
    return json(res, 200, { courses: list });
  }
  if (p === '/api/lessons') {
    const course = url.searchParams.get('course');
    const list = Object.entries(db.lessons)
      .filter(([, l]) => !course || l.course === course)
      .sort((a, b) => (a[1].order || 0) - (b[1].order || 0))
      .map(([id, l]) => ({ id, title: l.title, course: l.course, order: l.order || 0, ready: !!l.file }));
    return json(res, 200, { lessons: list });
  }
  if (p.startsWith('/api/lesson/')) {
    const id = p.slice('/api/lesson/'.length);
    const lesson = db.lessons[id];
    const s = getSession(req, 'student');
    if (!s) return json(res, 401, { error: 'سجّل دخول الأول' });
    if (!lesson || !s.courses.includes(lesson.course)) return json(res, 403, { error: 'الدرس ده مش ضمن اشتراكك' });
    if (!lesson.file) return json(res, 200, { id, title: lesson.title, course: lesson.course, notReady: true });
    const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 3;
    return json(res, 200, {
      id, title: lesson.title, course: lesson.course, duration: lesson.duration || 0,
      videoUrl: `/media/${encodeURIComponent(lesson.file)}?l=${encodeURIComponent(id)}&e=${exp}&s=${sign(id, exp)}`
    });
  }

  /* ---------------- admin ---------------- */
  if (p === '/api/admin/login' && req.method === 'POST') {
    const body = await readBody(req);
    if (String(body.password || '') !== ADMIN_PASSWORD) return json(res, 401, { error: 'الباسورد غلط' });
    const token = newSession('admin', { name: 'مستر جو' });
    res.setHeader('Set-Cookie', `mj_admin=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}`);
    return json(res, 200, { ok: true });
  }
  if (p === '/api/admin/logout' && req.method === 'POST') {
    const s = getSession(req, 'admin');
    if (s) sessions.delete(s.token);
    res.setHeader('Set-Cookie', 'mj_admin=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return json(res, 200, { ok: true });
  }
  if (p.startsWith('/api/admin/')) {
    const admin = getSession(req, 'admin');
    if (!admin) return json(res, 401, { error: 'سجّل دخول كأدمن' });

    if (p === '/api/admin/state') {
      return json(res, 200, { courses: db.courses, lessons: db.lessons, codes: db.codes });
    }
    if (p === '/api/admin/course' && req.method === 'POST') {
      const b = await readBody(req);
      const id = slug(b.id || b.title);
      if (!id) return json(res, 400, { error: 'محتاج اسم للكورس' });
      db.courses[id] = {
        title: String(b.title || db.courses[id]?.title || id),
        grade: String(b.grade || db.courses[id]?.grade || ''),
        price: Number(b.price) || 0,
        active: b.active !== false
      };
      if (!(await saveDB())) return json(res, 503, { error: 'التعديل ماتحفظش على التخزين الدائم — جرّب تاني بعد شوية.' });
      return json(res, 200, { id, course: db.courses[id] });
    }
    if (p === '/api/admin/lesson' && req.method === 'POST') {
      const b = await readBody(req);
      const course = String(b.course || '');
      if (!db.courses[course]) return json(res, 400, { error: 'اختار كورس موجود' });
      const id = slug(b.id) || (course + '-l' + (Object.keys(db.lessons).length + 1));
      const file = String(b.file || db.lessons[id]?.file || '').replace(/[^A-Za-z0-9._-]/g, '');
      db.lessons[id] = {
        title: String(b.title || db.lessons[id]?.title || 'درس جديد'),
        course,
        file,
        assetId: String(b.assetId || db.lessons[id]?.assetId || ''),
        duration: Number(b.duration) || 0,
        order: Number(b.order) || Object.keys(db.lessons).length + 1
      };
      if (!(await saveDB())) return json(res, 503, { error: 'التعديل ماتحفظش على التخزين الدائم — جرّب تاني بعد شوية.' });
      return json(res, 200, { id, lesson: db.lessons[id] });
    }
    if (p === '/api/admin/slots' && req.method === 'POST') {
      const b = await readBody(req);
      const course = String(b.course || '');
      if (!db.courses[course]) return json(res, 400, { error: 'اختار كورس موجود' });
      const count = Math.max(1, Math.min(40, Number(b.count) || 12));
      const prefix = String(b.prefix || 'درس');
      let order = Object.values(db.lessons).filter(l => l.course === course)
        .reduce((m, l) => Math.max(m, l.order || 0), 0);
      const made = [];
      for (let i = 1; i <= count; i++) {
        order += 1;
        const id = course + '-s' + order;
        db.lessons[id] = { title: prefix + ' ' + order, course, file: '', duration: 0, order };
        made.push(id);
      }
      if (!(await saveDB())) return json(res, 503, { error: 'التعديل ماتحفظش على التخزين الدائم — جرّب تاني بعد شوية.' });
      return json(res, 200, { created: made.length, ids: made });
    }
    if (p === '/api/admin/upload' && req.method === 'PUT') {
      const name = String(url.searchParams.get('name') || '').replace(/[^A-Za-z0-9._-]/g, '');
      if (!name) return json(res, 400, { error: 'اسم ملف غلط' });
      if (REMOTE && GH_RELEASE) {
        const stored = Date.now().toString(36) + '-' + name;
        try {
          const up = await uploadAsset(stored, req);
          if (up.status !== 201 || !up.json || !up.json.id) {
            return json(res, 502, { error: 'الرفع على التخزين فشل (HTTP ' + up.status + ')' });
          }
          return json(res, 200, { file: stored, assetId: String(up.json.id), bytes: up.json.size || 0 });
        } catch (e) { return json(res, 502, { error: e.message }); }
      }
      const dest = path.join(MEDIA, name);
      const out = fs.createWriteStream(dest);
      let bytes = 0;
      req.on('data', c => { bytes += c.length; });
      req.pipe(out);
      out.on('finish', () => json(res, 200, { file: name, bytes }));
      out.on('error', e => json(res, 500, { error: e.message }));
      return;
    }
    if (p === '/api/admin/code' && req.method === 'POST') {
      const b = await readBody(req);
      const code = String(b.code || '').trim().toUpperCase() || ('MJ-' + crypto.randomBytes(3).toString('hex').toUpperCase());
      db.codes[code] = {
        name: String(b.name || 'طالب'),
        courses: Array.isArray(b.courses) ? b.courses : [String(b.course || '')].filter(Boolean),
        expires: b.expires || '',
        created: new Date().toISOString().slice(0, 10)
      };
      if (!(await saveDB())) return json(res, 503, { error: 'التعديل ماتحفظش على التخزين الدائم — جرّب تاني بعد شوية.' });
      return json(res, 200, { code, record: db.codes[code] });
    }
    if (p === '/api/admin/code/expire' && req.method === 'POST') {
      const b = await readBody(req);
      const rec = db.codes[String(b.code || '').toUpperCase()];
      if (!rec) return json(res, 404, { error: 'الكود مش موجود' });
      rec.expires = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
      if (!(await saveDB())) return json(res, 503, { error: 'التعديل ماتحفظش على التخزين الدائم — جرّب تاني بعد شوية.' });
      return json(res, 200, { code: b.code, expires: rec.expires });
    }
    if (p === '/api/admin/code/delete' && req.method === 'POST') {
      const b = await readBody(req);
      const code = String(b.code || '').toUpperCase();
      if (!db.codes[code]) return json(res, 404, { error: 'الكود مش موجود' });
      delete db.codes[code];
      if (!(await saveDB())) return json(res, 503, { error: 'التعديل ماتحفظش على التخزين الدائم — جرّب تاني بعد شوية.' });
      return json(res, 200, { deleted: code });
    }
    return json(res, 404, { error: 'unknown admin route' });
  }

  /* ---------------- protected media ---------------- */
  if (p.startsWith('/media/')) {
    const file = path.basename(p);
    const id = url.searchParams.get('l') || '';
    const exp = parseInt(url.searchParams.get('e') || '0', 10);
    const sig = url.searchParams.get('s') || '';
    let good = false;
    try { good = !!sig && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(id, exp))); } catch (e) { good = false; }
    if (!good || exp * 1000 < Date.now()) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('الرابط ده انتهى — افتح الدرس من المنصة');
    }
    const lesson = db.lessons[id];
    if (lesson && lesson.assetId && REMOTE) {
      const loc = await assetUrl(lesson.assetId);
      if (!loc) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('الفيديو مش متاح دلوقتي — جرب تاني');
      }
      return proxyVideo(req, res, loc);
    }
    return streamVideo(req, res, path.join(MEDIA, file));
  }

  /* ---------------- static ---------------- */
  const filePath = path.join(PUBLIC, p === '/' ? 'index.html' : p);
  if (!filePath.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  serveStatic(res, filePath);
});

(async () => {
  if (REMOTE) {
    try {
      const remote = await loadDBRemote();
      if (remote) {
        db = remote;
        try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch (e) {}
        console.log('data loaded from GitHub: ' + GH_REPO);
      } else {
        console.log('no remote data yet — seeding ' + GH_REPO);
        await saveDB();
      }
    } catch (e) {
      remoteWritable = false;
      console.error('remote data load failed — serving the local copy and NOT writing to ' + GH_REPO + ':', e.message);
    }
  }
  server.listen(PORT, () => console.log('مستر جو platform on http://localhost:' + PORT));
})();
