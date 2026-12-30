import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { canon, insideDir, readJson, within } from './paths.mjs';
import { OLD_RUN } from './lab.mjs';
import { reply } from './bridge-http.mjs';
import { apiKeep, apiMessage, apiTry, ctlClose, ctlStop } from './bridge-api.mjs';
import { chatFragment, logFragment } from './fragments.mjs';

const ID = /^\d{8}-\d{6}(-\d+)?$/;
const RUN = '/r/(\\d{8}-\\d{6}(?:-\\d+)?)';
const TRIAL = '/trial/(\\d+)';
const HTML = 'text/html; charset=utf-8';
const TEXT = 'text/plain; charset=utf-8';
const TYPES = { '.html': HTML, '.json': 'application/json', '.svg': 'image/svg+xml', '.cpuprofile': 'application/json',
  '.txt': TEXT, '.md': TEXT, '.log': TEXT, '.diff': TEXT };
// The token rides in the URL: never send it on as a Referer.
const PAGE = { 'content-type': HTML, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };

function page(c, name) {
  const file = join(c.runDir, name);
  if (!existsSync(file)) return reply(c.res, 404);
  c.res.writeHead(200, PAGE).end(readFileSync(file));
}

const fragment = async (c, html) => c.res.writeHead(200, PAGE).end(await html);

// GET / goes to the newest run that has a report.
function newest(b, c) {
  const runs = join(b.lab, 'runs');
  const ids = (existsSync(runs) ? readdirSync(runs) : []).filter((id) => ID.test(id) && existsSync(join(runs, id, 'report.html')));
  if (!ids.length) return reply(c.res, 404);
  c.res.writeHead(302, { location: `/r/${ids.sort().at(-1)}/?t=${b.token}` }).end();
}

// insideDir, then the canonical path (symlinks resolved) must still be inside the run; null otherwise.
function rawPath(c) {
  try {
    const target = canon(insideDir(c.runDir, decodeURIComponent(c.m[2])));
    return within(c.runDir, target) ? target : null;
  } catch {
    return null;
  }
}

function raw(b, c) {
  const file = rawPath(c);
  if (!file) return reply(c.res, 403);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return reply(c.res, 404);
  c.res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff',
    'content-security-policy': 'sandbox', 'cache-control': 'no-store' });
  c.res.end(readFileSync(file));
}

const ROUTES = [
  ['GET', '/health', (b, c) => reply(c.res, 200, { ok: true, pid: process.pid })],
  ['GET', '/', newest],
  ['GET', `${RUN}/`, (b, c) => page(c, 'report.html')],
  ['GET', `${RUN}${TRIAL}`, (b, c) => page(c, `trial-${c.n}.html`)],
  ['GET', `${RUN}${TRIAL}/log/(\\d+)`, (b, c) => fragment(c, logFragment(c.runDir, c.n, Number(c.m[3])))],
  ['GET', `${RUN}${TRIAL}/chat`, (b, c) => fragment(c, chatFragment(c.runDir, c.n))],
  ['GET', `${RUN}/raw/(.+)`, raw],
  ['GET', `${RUN}/api/events`, (b, c) => b.hub.add(c.res, { run: c.id })],
  ['GET', `${RUN}/api${TRIAL}/events`, (b, c) => b.hub.add(c.res, { run: c.id, n: c.n })],
  ['POST', `${RUN}/api/try`, apiTry],
  ['POST', `${RUN}/api${TRIAL}/message`, apiMessage],
  ['POST', `${RUN}/api${TRIAL}/keep`, apiKeep],
  ['POST', '/ctl/stop', ctlStop],
  ['POST', `/ctl${RUN}${TRIAL}/close`, ctlClose],
].map(([method, path, fn]) => ({ method, re: new RegExp(`^${path}$`), fn, trial: path.includes(TRIAL) }));

// Sets c.id, c.runDir and on trial routes c.n; false when that run or trial does not exist in this lab.
function place(b, c, route) {
  c.id = c.m[1];
  c.runDir = join(b.lab, 'runs', c.id);
  c.n = route.trial ? Number(c.m[2]) : undefined;
  if (!existsSync(join(c.runDir, 'run.json'))) return false;
  return !route.trial || existsSync(join(c.runDir, 'applied', String(c.n), 'trial.json'));
}

export const router = (b) => (req, res, url) => {
  const route = ROUTES.find((r) => r.method === req.method && r.re.test(url.pathname));
  if (!route) return reply(res, 404);
  if (b.stopping && req.method === 'POST') return reply(res, 503);
  const c = { req, res, url, m: route.re.exec(url.pathname) };
  if (c.m[1] && !place(b, c, route)) return reply(res, 404);
  // /ctl/ is close: cleanup stays open to runs made by 0.1.
  if (c.m[1] && !url.pathname.startsWith('/ctl/') && readJson(join(c.runDir, 'run.json')).labVersion !== 2) return reply(res, 404, { error: OLD_RUN });
  return route.fn(b, c);
};
