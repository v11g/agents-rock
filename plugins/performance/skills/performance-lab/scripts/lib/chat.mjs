import { randomUUID } from 'node:crypto';
import { changed, consume } from './bridge-jobs.mjs';
import { runTurn } from './chat-turn.mjs';
import { readTrial } from './trial-store.mjs';
import { saveChat } from './trial-inbox.mjs';

// The reply goes right after the message it answers.
const after = (list, id, x) => list.flatMap((m) => (m.id === id ? [m, x] : [m]));
const setStatus = (c, id, patch) => c.messages.map((m) => (m.id === id ? { ...m, ...patch } : m));

// The message's outcome, the agent's reply after it, the session once a turn answered; the process is gone.
function stored(c, msg, o) {
  const error = o.error ? { error: o.error } : {};
  const messages = setStatus(c, msg.id, { status: o.status, ...error });
  if (o.status !== 'answered') return { ...c, pid: null, messages };
  const reply = { id: randomUUID(), from: 'agent', text: o.text, about: msg.id, at: new Date().toISOString() };
  return { ...c, pid: null, session: c.session ?? o.session, messages: after(messages, msg.id, reply) };
}

// The last message found queued again means its status could not be stored: stop instead of spinning.
function nextMessage(runDir, { n, signal, last }) {
  const { trial, chat } = readTrial(runDir, n);
  const msg = chat.messages.find((m) => m.status === 'queued');
  return !trial.closed && !signal.aborted && msg?.id !== last && msg;
}

async function turn(b, runDir, at) {
  saveChat(runDir, at.n, (c) => ({ ...c, messages: setStatus(c, at.msg.id, { status: 'sent' }) }));
  return runTurn(b, runDir, at).catch((e) => ({ status: 'failed', error: e.message }));
}

// Oldest queued message first, one turn at a time. After each turn (answered or not) requests.json entries become
// queued revisions, unless the trial was closed meanwhile (consume rechecks) or the turn was cancelled: a stopping
// bridge must start no job, and the next bridge's restore consumes them by id. The entry leaves chats in the same
// synchronous step as the last empty check, so a message added after it starts a new drain.
// A failure after the turn strands the message (below). Either way the report is rebuilt, so the open page shows it.
async function answer(b, runDir, at) {
  try {
    const o = await turn(b, runDir, at);
    saveChat(runDir, at.n, (c) => stored(c, at.msg, o));
    if (!at.signal.aborted) consume(b.work, runDir, at.n);
  } catch (e) {
    stranded(runDir, at, e);
  }
  await changed(b.work, runDir);
}

// A failure after the turn (storing, consuming) is logged; the message ends failed unless it was already stored,
// and the drain goes on with the next message.
const failSent = (c, id, error) => ({ ...c,
  messages: c.messages.map((m) => (m.id === id && m.status === 'sent' ? { ...m, status: 'failed', error } : m)) });

function stranded(runDir, { n, msg }, e) {
  console.error(`chat: ${e.message}`);
  try {
    saveChat(runDir, n, (c) => failSent(c, msg.id, e.message));
  } catch (err) {
    console.error(`chat: ${err.message}`);
  }
}

async function drain(b, runDir, { n, key, signal }) {
  let msg;
  try {
    while ((msg = nextMessage(runDir, { n, signal, last: msg?.id }))) await answer(b, runDir, { n, msg, signal });
  } finally {
    b.work.chats.delete(key);
  }
}

// Bridge hook for a new chat message: b is the bridge ({work, hub}). A trial already answering keeps its one drain.
// The running drain is in b.work.chats: close and stop cancel() it (abort the turn's claude, await the drain).
export function deliver(b, runDir, n) {
  const key = `${runDir}#${n}`;
  if (b.work.chats.has(key)) return b.work.chats.get(key).done;
  const ac = new AbortController();
  const chat = { n, key, signal: ac.signal, cancel: () => (ac.abort(), chat.done) };
  b.work.chats.set(key, chat);
  chat.done = drain(b, runDir, chat);
  return chat.done;
}
