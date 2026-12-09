import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const LIMIT = 64 * 1024;

export const newToken = () => randomBytes(32).toString('hex');

function same(given, want) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

// A same-origin EventSource sends no Origin (Fetch standard): an event stream is refused only when Origin or
// Sec-Fetch-Site is present and names another origin.
function sameOriginStream(req, origin) {
  const { origin: o, 'sec-fetch-site': site } = req.headers;
  return (o === undefined || o === origin) && (site === undefined || site === 'same-origin');
}

// ?t= must be the token (the control token under /ctl/) and Host exactly 127.0.0.1:<port>;
// every non-GET must carry Origin exactly http://127.0.0.1:<port>; event streams: sameOriginStream.
function allowed(b, req, url) {
  const self = `127.0.0.1:${b.port}`;
  const key = url.pathname.startsWith('/ctl/') ? b.control : b.token;
  if (req.headers.host !== self || !same(url.searchParams.get('t'), key)) return false;
  if (req.method !== 'GET') return req.headers.origin === `http://${self}`;
  return !url.pathname.endsWith('/events') || sameOriginStream(req, `http://${self}`);
}

// JSON when there is a body; an empty text body otherwise (403 and 404 say nothing more).
export function reply(res, status, body) {
  const json = body !== undefined;
  res.writeHead(status, { 'content-type': json ? 'application/json' : 'text/plain', 'cache-control': 'no-store' });
  res.end(json ? JSON.stringify(body) : '');
}

// A JSON request body up to 64 KB; null when it is larger or not JSON.
export async function readBody(req) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > LIMIT) return null;
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    return null;
  }
}

function failed(res, e) {
  console.error(e);
  if (!res.headersSent) reply(res, 500, { error: 'internal error' });
  else res.end();
}

// 127.0.0.1 on a free port; b.port is set before the first request. handle(req, res, url) runs once the request is allowed.
export function listen(b, handle) {
  const server = createServer((req, res) => {
    let url;
    try {
      url = new URL(`http://127.0.0.1${req.url}`);
    } catch {
      return reply(res, 400);
    }
    if (!allowed(b, req, url)) return reply(res, 403);
    Promise.resolve().then(() => handle(req, res, url)).catch((e) => failed(res, e));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      b.port = server.address().port;
      resolve(server);
    });
  });
}
