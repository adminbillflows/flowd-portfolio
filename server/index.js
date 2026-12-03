// FlowD portfolio server: public API + back office behind a secret link (no login).
// Storage is plain JSON files in ./data, uploads in ./data/uploads.
import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stillsFor } from './stills.js';
import * as ghstore from './ghstore.js';
import { execFile } from 'node:child_process';

let ffmpegBin = null;
try { ffmpegBin = (await import('ffmpeg-static')).default; } catch { /* optional */ }

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(root, '.env'));

const isProd = process.argv.includes('--prod') || process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;
// The back office lives at /<ADMIN_PATH>/. Set ADMIN_KEY on the host to change the link
// (this repo is public, so the fallback below is visible on GitHub).
// With ADMIN_PASSWORD set, the page also asks for that password and only the password unlocks /api/admin/*;
// without it, the link's key unlocks the API (the page signs in by itself).
const ADMIN_KEY = (process.env.ADMIN_KEY || 'x8m3q7tk2p').replace(/[^a-z0-9-]/gi, '');
const ADMIN_PATH = `studio-${ADMIN_KEY}`;
const ADMIN_SECRET = process.env.ADMIN_PASSWORD || ADMIN_KEY;
const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(root, 'data');
const uploadsDir = path.join(dataDir, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

// ---------- tiny JSON store ----------
const files = {
  works: path.join(dataDir, 'works.json'),
  settings: path.join(dataDir, 'settings.json'),
  messages: path.join(dataDir, 'messages.json'),
};
// what is worth keeping: stills and automatic covers are rebuilt from the video links on boot
const portable = (works) => works.map(({ stills, stillsKey, ...w }) => (w.cover?.auto ? { ...w, cover: null } : w));
const seed = JSON.parse(fs.readFileSync(path.join(root, 'server', 'seed.json'), 'utf8'));
// the latest back-office saves on GitHub win over the seed (the free host wipes ./data on restart)
if (ghstore.enabled) {
  const [savedWorks, savedSettings] = await Promise.all([ghstore.load('works'), ghstore.load('settings')]);
  if (Array.isArray(savedWorks)) writeJSON(files.works, savedWorks, false);
  if (savedSettings && typeof savedSettings === 'object') writeJSON(files.settings, savedSettings, false);
  console.log(`ghstore: on${savedWorks ? `, loaded ${savedWorks.length} works` : ', nothing saved yet'}`);
}
if (!fs.existsSync(files.works)) writeJSON(files.works, seed.works);
if (!fs.existsSync(files.settings)) writeJSON(files.settings, seed.settings);
if (!fs.existsSync(files.messages)) writeJSON(files.messages, []);

function readJSON(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function writeJSON(file, value, persist = true) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
  if (!persist) return;
  if (file === files.works) ghstore.saveJSON('works', portable(value));
  else if (file === files.settings) ghstore.saveJSON('settings', value);
}
const getWorks = () => readJSON(files.works).sort((a, b) => a.order - b.order);

// ---------- auth ----------
const failures = new Map(); // ip -> { count, until }: slows down guessing the key or password
function requireAdmin(req, res, next) {
  const ip = req.ip;
  const f = failures.get(ip);
  if (f && f.until > Date.now()) return res.status(429).json({ error: 'too_many_attempts' });
  const a = crypto.createHash('sha256').update(String(req.get('x-admin-key') || '')).digest();
  const b = crypto.createHash('sha256').update(ADMIN_SECRET).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    const count = (f?.count || 0) + 1;
    failures.set(ip, { count, until: count >= 10 ? Date.now() + 60_000 : 0 });
    return res.status(401).json({ error: 'unauthorized' });
  }
  failures.delete(ip);
  next();
}

// ---------- uploads ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: uploadsDir,
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6);
      cb(null, `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 300 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^(image|video)\//.test(file.mimetype)),
});
const mediaUpload = upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'gallery', maxCount: 60 }]);
// big photos are scaled to 2000px wide and re-saved, so they load fast and the free storage lasts
const MAX_W = 2000;
function shrinkImage(f) {
  if (!ffmpegBin || !/^image\/(jpeg|png|webp)$/.test(f.mimetype) || f.size < 400 * 1024) return Promise.resolve();
  const src = path.join(uploadsDir, f.filename);
  const isPng = f.mimetype === 'image/png';
  const name = f.filename.replace(/\.[^.]*$/, '') + (isPng ? '.png' : '.jpg');
  const out = path.join(uploadsDir, `.${name}.tmp${isPng ? '.png' : '.jpg'}`);
  const args = ['-y', '-loglevel', 'error', '-i', src, '-vf', `scale='min(${MAX_W},iw)':-2`, ...(isPng ? [] : ['-q:v', '3']), '-frames:v', '1', out];
  return new Promise((resolve) => execFile(ffmpegBin, args, { timeout: 60_000 }, (err) => {
    try {
      if (!err && fs.statSync(out).size < f.size) {
        fs.renameSync(out, path.join(uploadsDir, name));
        if (name !== f.filename) fs.rmSync(src, { force: true });
        f.filename = name; f.mimetype = isPng ? 'image/png' : 'image/jpeg';
      } else fs.rmSync(out, { force: true });
    } catch { /* keep the original */ }
    resolve();
  }));
}
const mediaFields = (req, res, next) => mediaUpload(req, res, async (err) => {
  if (err) return next(err);
  const all = Object.values(req.files || {}).flat();
  for (const f of all) await shrinkImage(f);
  all.forEach((f) => ghstore.saveUpload(uploadsDir, f.filename));
  next();
});
const toMedia = (f) => ({ url: `/uploads/${f.filename}`, type: f.mimetype.startsWith('video') ? 'video' : 'image', name: f.originalname });
function removeUpload(media) {
  if (!media?.url?.startsWith('/uploads/')) return;
  const p = path.join(uploadsDir, path.basename(media.url));
  fs.rm(p, { force: true }, () => {});
}

function slugify(text, works, selfId) {
  let base = String(text || '').toLowerCase().normalize('NFC').trim()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'work';
  let slug = base, n = 2;
  while (works.some((w) => w.slug === slug && w.id !== selfId)) slug = `${base}-${n++}`;
  return slug;
}
function applyFields(work, body, works) {
  const str = (k, max = 200) => (body[k] !== undefined ? String(body[k]).slice(0, max).trim() : work[k]);
  work.title = str('title') || work.title || 'Untitled';
  work.category = str('category', 60) || work.category || 'Other';
  work.year = str('year', 10) ?? '';
  work.client = str('client') ?? '';
  work.role = str('role') ?? '';
  work.description = str('description', 20000) ?? '';
  work.credits = str('credits', 1000) ?? '';
  if (body.videos !== undefined) {
    work.videos = String(body.videos).split(/[\s,]+/).map((u) => u.trim()).filter((u) => /^https?:\/\/\S+$/.test(u) || /^\/uploads\/[\w.-]+$/.test(u)).slice(0, 40);
  }
  work.videos ||= [];
  work.color = /^#[0-9a-f]{6}$/i.test(body.color || '') ? body.color : work.color || '#4a6b8a';
  if (body.isEvent !== undefined) work.isEvent = body.isEvent === 'true' || body.isEvent === true;
  if (body.featured !== undefined) work.featured = body.featured === 'true' || body.featured === true;
  if (body.published !== undefined) work.published = body.published === 'true' || body.published === true;
  if (body.stillsHidden !== undefined) {
    let list = [];
    try { list = JSON.parse(body.stillsHidden); } catch { /* ignore */ }
    work.stillsHidden = Array.isArray(list) ? list.filter((u) => typeof u === 'string' && u.startsWith('/uploads/')).slice(0, 500) : [];
  }
  work.slug = slugify(body.slug || work.slug || work.title, works, work.id);
  work.updatedAt = new Date().toISOString();
}

// ---------- automatic covers from video links ----------
// When a work has no cover but has a YouTube or Vimeo link, download the video's thumbnail as its cover.
// (Instagram and Facebook need a login, so those works keep the generated cover until you upload one.)
const isClip = (u) => /^\/uploads\/[\w.-]+\.(mp4|webm|mov|m4v)$/i.test(u);
async function frameFromClip(url, out) {
  if (!ffmpegBin) return false;
  const name = path.basename(url), src = path.join(uploadsDir, name);
  if (!fs.existsSync(src) && !(await ghstore.restoreUpload(uploadsDir, name))) return false;
  return new Promise((resolve) => execFile(ffmpegBin, ['-y', '-loglevel', 'error', '-ss', '1', '-i', src, '-frames:v', '1', '-vf', "scale='min(1600,iw)':-2", '-q:v', '3', out],
    { timeout: 60_000 }, (err) => resolve(!err && fs.existsSync(out))));
}
async function thumbnailFor(url) {
  const yt = url.match(/(?:youtu\.be\/|[?&]v=|youtube\.com\/(?:shorts|embed)\/)([\w-]{11})/);
  if (yt) {
    for (const size of ['maxresdefault', 'sddefault', 'hqdefault']) {
      const r = await fetch(`https://i.ytimg.com/vi/${yt[1]}/${size}.jpg`);
      if (r.ok) return r;
    }
    return null;
  }
  if (/vimeo\.com\/\d+/.test(url)) {
    const meta = await fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(url)}`).then((r) => (r.ok ? r.json() : null));
    if (!meta?.thumbnail_url) return null;
    const r = await fetch(meta.thumbnail_url.replace(/-d_\d+x\d+/, '-d_1280x720'));
    return r.ok ? r : null;
  }
  return null;
}
const coverQueue = new Set();
async function fillCover(id) {
  if (coverQueue.has(id)) return;
  coverQueue.add(id);
  try {
    const work = getWorks().find((w) => w.id === id);
    if (!work || work.cover || !work.videos?.length) return;
    for (const url of work.videos) {
      const name = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}.jpg`;
      if (isClip(url)) {
        if (!(await frameFromClip(url, path.join(uploadsDir, name)))) continue;
      } else {
        const res = await thumbnailFor(url).catch(() => null);
        if (!res) continue;
        fs.writeFileSync(path.join(uploadsDir, name), Buffer.from(await res.arrayBuffer()));
      }
      const works = getWorks();
      const fresh = works.find((w) => w.id === id);
      if (fresh && !fresh.cover) { fresh.cover = { url: `/uploads/${name}`, type: 'image', name: 'thumbnail', auto: true }; writeJSON(files.works, works); }
      else fs.rmSync(path.join(uploadsDir, name), { force: true });
      return;
    }
  } finally { coverQueue.delete(id); }
}
// gallery stills: made in the background, one work at a time
async function fillStills(id) {
  const work = getWorks().find((w) => w.id === id);
  if (!work) return;
  const key = 'v2:' + JSON.stringify(work.videos || []);
  if (work.stillsKey === key && work.stills?.length) return;
  const stills = await stillsFor(work, uploadsDir, (name) => ghstore.restoreUpload(uploadsDir, name)).catch(() => []);
  const works = getWorks();
  const fresh = works.find((w) => w.id === id);
  if (!fresh) return;
  fresh.stills = stills; fresh.stillsKey = key;
  writeJSON(files.works, works);
  console.log(`stills: ${fresh.title} → ${stills.length}`);
}
setTimeout(async () => {
  for (const w of getWorks()) await fillCover(w.id).catch(() => {});
  for (const w of getWorks()) await fillStills(w.id).catch(() => {});
}, 500);

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind Render/other proxies: real client IP for login rate limit
app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(uploadsDir, { maxAge: '7d' }));
app.get('/uploads/:name', async (req, res, next) => { // an upload the host forgot: fetch it back from GitHub
  if (await ghstore.restoreUpload(uploadsDir, req.params.name)) return res.sendFile(path.join(uploadsDir, req.params.name), { maxAge: '7d' });
  next();
});

// public API
app.get('/api/works', (_req, res) => res.json(getWorks().filter((w) => w.published).map((w) => {
  const hidden = new Set(w.stillsHidden || []);
  const { stillsHidden, stillsKey, ...pub } = w;
  return { ...pub, stills: (w.stills || []).filter((s) => !hidden.has(s.url)) };
})));
app.get('/api/settings', (_req, res) => res.json(readJSON(files.settings)));
// contact form: kept for the back office, and emailed through Resend when RESEND_API_KEY is set
const contactHits = new Map(); // ip -> recent timestamps
const htmlEsc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
async function mailContact(m) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return 'skipped';
  const to = process.env.CONTACT_TO || readJSON(files.settings).email;
  const rows = [['ชื่อ', m.name], ['อีเมล', m.email], ['บริษัท', m.company], ['โทร', m.phone], ['ประเภทงาน', m.type], ['งบประมาณ', m.budget], ['วันที่ใช้งาน', m.date]].filter(([, v]) => v);
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.CONTACT_FROM || 'FlowD Website <onboarding@resend.dev>',
      to: [to], reply_to: m.email,
      subject: `งานใหม่จากเว็บ: ${m.name}${m.company ? ` (${m.company})` : ''}${m.type ? ` · ${m.type}` : ''}`,
      text: rows.map(([k, v]) => `${k}: ${v}`).join('\n') + `\n\n${m.message}`,
      html: `<table cellpadding="4">${rows.map(([k, v]) => `<tr><td><b>${k}</b></td><td>${htmlEsc(v)}</td></tr>`).join('')}</table><p style="white-space:pre-wrap">${htmlEsc(m.message)}</p>`,
    }),
  }).catch((e) => ({ ok: false, text: async () => e.message }));
  if (!r.ok) { console.error('[contact] resend failed', r.status, await r.text()); return 'failed'; }
  return 'sent';
}
app.post('/api/contact', async (req, res) => {
  const b = req.body || {};
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  if (str(b.website, 200)) return res.json({ ok: true }); // honeypot: bots fill the hidden field
  const m = { name: str(b.name, 120), email: str(b.email, 200), company: str(b.company, 160), phone: str(b.phone, 40),
    type: str(b.type, 80), budget: str(b.budget, 80), date: str(b.date, 20), message: str(b.message, 5000) };
  if (!m.name || !m.message || !/^\S+@\S+\.\S+$/.test(m.email)) return res.status(400).json({ error: 'invalid' });
  const now = Date.now();
  const hits = (contactHits.get(req.ip) || []).filter((t) => now - t < 10 * 60e3);
  if (hits.length >= 5) return res.status(429).json({ error: 'too many' });
  contactHits.set(req.ip, [...hits, now]);
  const entry = { id: crypto.randomUUID(), ...m, createdAt: new Date().toISOString(), read: false };
  entry.mailed = await mailContact(entry);
  const list = readJSON(files.messages);
  list.unshift(entry);
  writeJSON(files.messages, list.slice(0, 1000));
  res.json({ ok: true });
});

app.get('/api/admin/me', requireAdmin, (_req, res) => res.json({ ok: true }));
// everything in one file, same shape as server/seed.json (the free host forgets edits on restart)
app.get('/api/admin/export', requireAdmin, (_req, res) => {
  const works = getWorks().map(({ stills, stillsKey, ...w }) => w);
  res.attachment('seed.json').type('json').send(JSON.stringify({ works, settings: readJSON(files.settings) }, null, 2));
});

// admin: works
app.get('/api/admin/works', requireAdmin, (_req, res) => res.json(getWorks()));

// one clip for the video list: the file becomes /uploads/<name>, used like a YouTube link but plays clean
const clipUpload = upload.single('clip');
app.post('/api/admin/clip', requireAdmin, (req, res) => clipUpload(req, res, (err) => {
  if (err || !req.file || !req.file.mimetype.startsWith('video/')) return res.status(400).json({ error: 'video_only' });
  ghstore.saveUpload(uploadsDir, req.file.filename);
  res.json({ url: `/uploads/${req.file.filename}` });
}));

app.post('/api/admin/works', requireAdmin, mediaFields, (req, res) => {
  const works = getWorks();
  const now = new Date().toISOString();
  const work = { id: crypto.randomUUID(), featured: true, published: true, cover: null, gallery: [],
    order: works.length ? Math.min(...works.map((w) => w.order)) - 1 : 0, createdAt: now };
  applyFields(work, req.body, works);
  if (req.files?.cover?.[0]) work.cover = toMedia(req.files.cover[0]);
  work.gallery = (req.files?.gallery || []).map(toMedia);
  works.push(work);
  writeJSON(files.works, works);
  fillCover(work.id).then(() => fillStills(work.id)).catch(() => {});
  res.json(work);
});

app.put('/api/admin/works/:id', requireAdmin, mediaFields, (req, res) => {
  const works = getWorks();
  const work = works.find((w) => w.id === req.params.id);
  if (!work) return res.status(404).json({ error: 'not_found' });
  applyFields(work, req.body, works);
  const newCover = req.files?.cover?.[0];
  if (newCover || req.body.removeCover === '1') { removeUpload(work.cover); work.cover = newCover ? toMedia(newCover) : null; }
  // galleryOrder: JSON list of existing urls and "new:<i>" tokens (index into uploaded gallery files)
  const uploaded = (req.files?.gallery || []).map(toMedia);
  if (req.body.galleryOrder !== undefined) {
    let order = [];
    try { order = JSON.parse(req.body.galleryOrder); } catch {}
    const next = order.map((tok) => (String(tok).startsWith('new:') ? uploaded[+String(tok).slice(4)] : work.gallery.find((g) => g.url === tok))).filter(Boolean);
    work.gallery.filter((g) => !next.includes(g)).forEach(removeUpload);
    uploaded.filter((u) => !next.includes(u)).forEach((u) => next.push(u));
    work.gallery = next;
  } else work.gallery.push(...uploaded);
  writeJSON(files.works, works);
  fillCover(work.id).then(() => fillStills(work.id)).catch(() => {});
  res.json(work);
});

app.delete('/api/admin/works/:id', requireAdmin, (req, res) => {
  const works = getWorks();
  const work = works.find((w) => w.id === req.params.id);
  if (!work) return res.status(404).json({ error: 'not_found' });
  removeUpload(work.cover);
  work.gallery.forEach(removeUpload);
  writeJSON(files.works, works.filter((w) => w !== work));
  res.json({ ok: true });
});

app.post('/api/admin/works/reorder', requireAdmin, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const works = getWorks();
  works.forEach((w) => { const i = ids.indexOf(w.id); w.order = i === -1 ? ids.length + w.order : i; });
  writeJSON(files.works, works);
  res.json({ ok: true });
});

// admin: settings + messages
app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const current = readJSON(files.settings);
  const next = { ...current };
  for (const k of ['siteName', 'tagline', 'about', 'email', 'phone', 'address']) {
    if (req.body[k] !== undefined) next[k] = String(req.body[k]).slice(0, 5000);
  }
  if (req.body.menu && typeof req.body.menu === 'object') {
    const MENU_PATHS = ['/', '/event', '/work', '/gallery', '/about', '/contact'];
    next.menu = Object.fromEntries(MENU_PATHS.filter((p) => typeof req.body.menu[p] === 'string' && req.body.menu[p].trim())
      .map((p) => [p, req.body.menu[p].trim().slice(0, 40)]));
  }
  if (Array.isArray(req.body.services)) next.services = req.body.services.map(String).filter(Boolean).slice(0, 30);
  if (Array.isArray(req.body.socials)) next.socials = req.body.socials
    .filter((s) => s && s.label && s.url).map((s) => ({ label: String(s.label).slice(0, 40), url: String(s.url).slice(0, 300) })).slice(0, 12);
  writeJSON(files.settings, next);
  res.json(next);
});
app.get('/api/admin/messages', requireAdmin, (_req, res) => res.json(readJSON(files.messages)));
app.delete('/api/admin/messages/:id', requireAdmin, (req, res) => {
  writeJSON(files.messages, readJSON(files.messages).filter((m) => m.id !== req.params.id));
  res.json({ ok: true });
});
app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));
app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ error: err.message || 'server_error' }); });

// ---------- front end ----------
// the back office only answers on its secret path; /admin itself is just the public site
const isAdminPage = (p) => p === `/${ADMIN_PATH}` || p.startsWith(`/${ADMIN_PATH}/`);
app.get(`/${ADMIN_PATH}`, (req, res, next) => (req.originalUrl === `/${ADMIN_PATH}` ? res.redirect(`/${ADMIN_PATH}/`) : next()));
if (isProd) {
  const dist = path.join(root, 'dist');
  if (!fs.existsSync(dist)) { console.error('ยังไม่มีโฟลเดอร์ dist ให้รัน "npm run build" ก่อน'); process.exit(1); }
  app.use('/admin', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  app.use(express.static(dist, { index: false }));
  app.get(`/${ADMIN_PATH}/{*rest}`, (_req, res) => res.sendFile(path.join(dist, 'admin', 'index.html')));
  app.get('/{*rest}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'custom' });
  app.use(vite.middlewares);
  // SPA fallback: serve the right html through Vite so HMR keeps working
  app.get('/{*rest}', async (req, res, next) => {
    try {
      const isAdmin = isAdminPage(req.path);
      const file = path.join(root, isAdmin ? 'admin/index.html' : 'index.html');
      const html = await vite.transformIndexHtml(req.originalUrl, fs.readFileSync(file, 'utf8'));
      res.type('html').send(html);
    } catch (e) { vite.ssrFixStacktrace?.(e); next(e); }
  });
}

app.listen(PORT, () => {
  console.log(`\n  FlowD ${isProd ? 'production' : 'dev'} server`);
  console.log(`  หน้าเว็บ:   http://localhost:${PORT}/`);
  console.log(`  หลังบ้าน:  http://localhost:${PORT}/${ADMIN_PATH}/`);
  if (!process.env.ADMIN_KEY) console.log('  (ยังไม่ได้ตั้ง ADMIN_KEY ใช้ลิงก์เริ่มต้น ซึ่งเห็นได้ใน GitHub)');
  console.log('');
  keepAwake();
});

// Render's free plan puts the site to sleep after 15 minutes without visitors, and the next visitor waits ~50s.
// Visiting our own public address every 10 minutes counts as a visitor, so it never falls asleep.
// Render sets RENDER_EXTERNAL_URL itself; KEEP_AWAKE=off turns this off (e.g. on a paid plan).
function keepAwake() {
  const url = process.env.KEEP_AWAKE_URL || process.env.RENDER_EXTERNAL_URL;
  if (!url || process.env.KEEP_AWAKE === 'off') return;
  const ping = () => fetch(new URL('/api/settings', url), { headers: { 'User-Agent': 'flowd-keep-awake' } })
    .then((r) => r.status >= 500 && console.error('[keep-awake]', r.status))
    .catch((e) => console.error('[keep-awake]', e.message));
  setInterval(ping, 10 * 60_000).unref();
  console.log(`  keep-awake: ${url} every 10 min`);
}

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
