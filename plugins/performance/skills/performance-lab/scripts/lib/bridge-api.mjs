import { readBody, reply } from './bridge-http.mjs';
import { changed, closeTrial, proposalOf, startTrial } from './bridge-jobs.mjs';
import { addMessage } from './trial-inbox.mjs';
import { readTrial, updateTrial } from './trial-store.mjs';
import { goalOf } from './trial-engine.mjs';

const MAX_TEXT = 4000;
// The refusals a page may see, as fixed text; any other failure is a 500 with no detail.
const REFUSED = [[/not a git repository/, 'the project is not a git repository with a commit'],
  [/already tried/, 'this proposal already has a trial'], [/unknown proposal/, 'unknown proposal'],
  [/leak and size/, 'trials for leak and size proposals come in a later version']];

// POST /r/<id>/api/try {proposal}: only a proposal id of this run's data.json.
export async function apiTry(b, c) {
  const id = (await readBody(c.req))?.proposal;
  const p = typeof id === 'string' && proposalOf(c.runDir, id);
  if (!p) return reply(c.res, 400, { error: 'unknown proposal' });
  try {
    goalOf(p);
    reply(c.res, 200, { n: startTrial(b.work, c.runDir, id) });
  } catch (e) {
    const hit = REFUSED.find(([re]) => re.test(e.message));
    if (!hit) throw e;
    reply(c.res, 409, { error: hit[1] });
  }
}

// POST …/api/trial/<n>/message {text}: stored queued in chat.json first, then handed to deliver.
export async function apiMessage(b, c) {
  const text = (await readBody(c.req))?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) {
    return reply(c.res, 400, { error: `a message has 1 to ${MAX_TEXT} characters` });
  }
  if (readTrial(c.runDir, c.n).trial.closed) return reply(c.res, 409, { error: 'the trial is closed' });
  const msg = addMessage(c.runDir, c.n, text);
  await changed(b.work, c.runDir);
  reply(c.res, 200, { id: msg.id });
  Promise.resolve().then(() => b.deliver(b, c.runDir, c.n)).catch((e) => console.error(`chat: ${e.message}`));
}

// POST …/api/trial/<n>/keep {rev}: a finished revision of an open trial.
export async function apiKeep(b, c) {
  const k = (await readBody(c.req))?.rev;
  const { trial, revs } = readTrial(c.runDir, c.n);
  const picked = revs.find((r) => r.rev === k);
  if (!picked) return reply(c.res, 400, { error: 'unknown revision' });
  if (trial.closed) return reply(c.res, 409, { error: 'the trial is closed' });
  if (picked.status !== 'done') return reply(c.res, 409, { error: 'only a finished try can be kept' });
  updateTrial(c.runDir, c.n, { kept: k });
  await changed(b.work, c.runDir);
  reply(c.res, 200, { kept: k });
}

// POST …/api/trial/<n>/close: the page's Drop. Branches stay.
export async function apiClose(b, c) {
  if (readTrial(c.runDir, c.n).trial.closed) return reply(c.res, 409, { error: 'the trial is closed' });
  await ctlClose(b, c);
}

// Control routes (bridge.mjs only, control token): close a trial; stop the bridge.
export async function ctlClose(b, c) {
  await closeTrial(b.work, c.runDir, c.n);
  reply(c.res, 200, { closed: c.n });
}

export function ctlStop(b, c) {
  reply(c.res, 200, { stopping: true });
  b.shutdown();
}
