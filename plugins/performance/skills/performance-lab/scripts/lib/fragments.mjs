import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { logGroups, logHtml } from './log-html.mjs';
import { esc } from './report-order.mjs';
import { readTrial } from './trial-store.mjs';
import { tdir } from './trial-paths.mjs';

const NOTE = { queued: 'waiting', sent: 'answering…', interrupted: 'interrupted, send it again' };

// Revision k's log as step groups; '' when trial n has no revision k.
export function logFragment(runDir, n, k) {
  const rev = readTrial(runDir, n).revs.find((r) => r.rev === k);
  if (!rev) return '';
  const file = join(tdir(runDir, n), `v${k}.log`);
  return logHtml(logGroups(existsSync(file) ? readFileSync(file, 'utf8') : '', rev.steps));
}

function message(m) {
  const [cls, who] = m.from === 'agent' ? ['agent', 'Agent'] : ['you', 'You'];
  const note = m.status === 'failed' ? `failed: ${m.error}` : NOTE[m.status];
  return `<div class="m ${cls}"><small>${who}${note ? `, ${esc(note)}` : ''}</small>${esc(m.text)}</div>`;
}

// Chat messages, oldest first, escaped.
export const chatHtml = (messages) => messages.map(message).join('');

// Trial n's chat.
export const chatFragment = (runDir, n) => chatHtml(readTrial(runDir, n).chat.messages);
