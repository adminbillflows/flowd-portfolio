// Free permanent storage for a host whose disk is wiped on restart (Render free plan):
// every back-office save is committed to a branch of the site's own GitHub repo,
// and on boot the server loads the latest copy back. Uploaded files go there too
// and are fetched again the first time someone asks for them.
//
// Turned on by GITHUB_TOKEN (a fine-grained token with "Contents: read and write" on the repo).
// Optional: GITHUB_REPO (owner/name), GITHUB_DATA_BRANCH (default "site-data").
// Customer messages are never written here: the repo may be public.
import fs from 'node:fs';
import path from 'node:path';

const token = process.env.GITHUB_TOKEN || '';
const repo = process.env.GITHUB_REPO || 'ttttvworks-cmyk/flowd-portfolio';
const branch = process.env.GITHUB_DATA_BRANCH || 'site-data';
const DIR = 'site-data'; // folder inside the branch

export const enabled = Boolean(token);

async function gh(method, url, body, accept = 'application/vnd.github+json') {
  const res = await fetch(`${process.env.GITHUB_API || 'https://api.github.com'}/repos/${repo}${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'flowd-site', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

let branchReady = null;
function ensureBranch() {
  branchReady ||= (async () => {
    const has = await gh('GET', `/git/ref/heads/${branch}`);
    if (has.ok) return;
    const repoInfo = await (await gh('GET', '')).json();
    const base = await (await gh('GET', `/git/ref/heads/${repoInfo.default_branch}`)).json();
    const made = await gh('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: base.object.sha });
    if (!made.ok && made.status !== 422) throw new Error(`create branch: ${made.status} ${await made.text()}`);
  })().catch((e) => { branchReady = null; throw e; });
  return branchReady;
}

const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
async function shaOf(p) {
  const r = await gh('GET', `/contents/${enc(p)}?ref=${branch}`);
  return r.ok ? (await r.json()).sha : undefined;
}
async function putFile(p, buf, message) {
  await ensureBranch();
  for (let attempt = 0; attempt < 3; attempt++) {
    const sha = await shaOf(p);
    const r = await gh('PUT', `/contents/${enc(p)}`, { message, branch, content: buf.toString('base64'), ...(sha ? { sha } : {}) });
    if (r.ok) return;
    if (r.status !== 409 && r.status !== 422) throw new Error(`save ${p}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  }
  throw new Error(`save ${p}: kept conflicting`);
}

// one write at a time, in order
let chain = Promise.resolve();
const run = (job) => (chain = chain.then(job).catch((e) => console.error('[ghstore]', e.message)));

const lastSaved = new Map(); // name -> text last known to be on GitHub, so unchanged saves make no commit
const text = (value) => JSON.stringify(value, null, 2) + '\n';

/** Load saved JSON (works / settings) from GitHub; null when absent or storage is off. */
export async function load(name) {
  if (!enabled) return null;
  try {
    const r = await gh('GET', `/contents/${enc(`${DIR}/${name}.json`)}?ref=${branch}`, null, 'application/vnd.github.raw');
    if (!r.ok) return null;
    const value = JSON.parse(await r.text());
    lastSaved.set(name, text(value));
    return value;
  } catch (e) { console.error('[ghstore] load', name, e.message); return null; }
}

// JSON saves are debounced so a burst of edits becomes one commit
const pending = new Map();
export function saveJSON(name, value) {
  if (!enabled) return;
  clearTimeout(pending.get(name)?.timer);
  const body = text(value);
  if (body === lastSaved.get(name)) { pending.delete(name); return; }
  const timer = setTimeout(() => {
    pending.delete(name);
    run(async () => { await putFile(`${DIR}/${name}.json`, Buffer.from(body), `Back office: update ${name}`); lastSaved.set(name, body); });
  }, 1500);
  pending.set(name, { timer });
}

/** Store an uploaded file (by its file name in the uploads folder). */
export function saveUpload(dir, filename) {
  if (!enabled) return;
  run(async () => putFile(`${DIR}/uploads/${filename}`, await fs.promises.readFile(path.join(dir, filename)), `Back office: upload ${filename}`));
}

/** Bring back an uploaded file that the host forgot. Resolves true when it is on disk again. */
const inflight = new Map();
export function restoreUpload(dir, filename) {
  if (!enabled || !/^[\w.-]+$/.test(filename)) return Promise.resolve(false);
  if (!inflight.has(filename)) {
    inflight.set(filename, (async () => {
      const r = await gh('GET', `/contents/${enc(`${DIR}/uploads/${filename}`)}?ref=${branch}`, null, 'application/vnd.github.raw');
      if (!r.ok) return false;
      const tmp = path.join(dir, `.${filename}.part`);
      await fs.promises.writeFile(tmp, Buffer.from(await r.arrayBuffer()));
      await fs.promises.rename(tmp, path.join(dir, filename));
      return true;
    })().catch(() => false).finally(() => setTimeout(() => inflight.delete(filename), 60_000)));
  }
  return inflight.get(filename);
}
