// Runs alone inside the loader container: no imports from lib/.
import { pathToFileURL } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function attempt(url, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    await res.body?.cancel();
    return res.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function probe(url, timeoutS) {
  const end = Date.now() + timeoutS * 1000;
  while (Date.now() < end) {
    if (await attempt(url, Math.min(5000, end - Date.now()))) return true;
    await sleep(Math.min(1000, Math.max(0, end - Date.now())));
  }
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit((await probe(process.argv[2], Number(process.argv[3]))) ? 0 : 1);
}
