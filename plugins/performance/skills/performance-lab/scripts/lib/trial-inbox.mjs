import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeInside } from './lab.mjs';
import { readJson } from './paths.mjs';
import { stopPid } from './pids.mjs';
import { readTrial } from './trial-store.mjs';
import { open, tdir } from './trial-paths.mjs';

const now = () => new Date().toISOString();

// A human message, stored queued before anything delivers it.
export function addMessage(runDir, n, text) {
  const { chat } = readTrial(runDir, n);
  const msg = { id: randomUUID(), from: 'human', text, status: 'queued', at: now() };
  writeInside(open(runDir).dir, `applied/${n}/chat.json`, { ...chat, messages: [...chat.messages, msg] });
  return msg;
}

export function requestsOf(runDir, n) {
  const file = join(tdir(runDir, n), 'requests.json');
  return existsSync(file) ? readJson(file) : [];
}

// bridge.mjs revise: a change request from the chat. The bridge turns it into a revision once (by its id).
// message: the chat message whose turn sent it (PERF_MESSAGE_ID), null from elsewhere.
export function addRequest(runDir, n, { from, brief, message }) {
  const { trial, revs } = readTrial(runDir, n);
  if (trial.closed) throw new Error(`trial ${n} is closed`);
  if (from !== 'baseline' && !revs.some((r) => `v${r.rev}` === from)) throw new Error(`unknown base: ${from}`);
  if (typeof brief !== 'string' || !brief.trim()) throw new Error('the brief text is empty');
  const req = { id: randomUUID(), message: message ?? null, from, brief, at: now() };
  writeInside(open(runDir).dir, `applied/${n}/requests.json`, [...requestsOf(runDir, n), req]);
  return req;
}

// chat.json replaced by fn(chat); returns the new chat.
export function saveChat(runDir, n, fn) {
  const chat = fn(readTrial(runDir, n).chat);
  writeInside(open(runDir).dir, `applied/${n}/chat.json`, chat);
  return chat;
}

// After a restart or on close: the recorded chat process is stopped (start time must match), and a message whose turn
// was running is shown as interrupted ("send again").
export async function interruptChat(runDir, n) {
  const { pid } = readTrial(runDir, n).chat;
  if (pid) await stopPid(pid).catch((e) => console.error(`chat: ${e.message}`));
  const { chat } = readTrial(runDir, n);
  if (!pid && !chat.messages.some((m) => m.status === 'sent')) return;
  const messages = chat.messages.map((m) => (m.status === 'sent' ? { ...m, status: 'interrupted' } : m));
  writeInside(open(runDir).dir, `applied/${n}/chat.json`, { ...chat, pid: null, messages });
}
