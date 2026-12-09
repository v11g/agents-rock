import { ansiToHtml } from './ansi.mjs';
import { esc } from './report-order.mjs';
import { ms } from './report-fmt.mjs';

const LABEL = { branch: 'Create the branch', edit: 'Edit the code', sandbox: 'Build the sandbox', measure: 'Re-measure, 3 windows',
  record: 'Record the revision' };
const ICON = { done: ['done', '✔'], failed: ['fail', '✗'], interrupted: ['fail', '✗'], running: ['now', '●'], pending: ['todo', '○'] };

const parse = (l) => {
  try {
    return JSON.parse(l);
  } catch {
    return null;
  }
};
const text = (c) => (Array.isArray(c) ? c.map((x) => x.text ?? '').join('\n') : String(c ?? ''));
const target = (i) => i.command ?? i.file_path ?? i.pattern ?? JSON.stringify(i);

// One stream-json block (references/claude-cli.md); a tool result fills the output of the call it answers.
function block(items, type, b) {
  if (type === 'assistant' && b.type === 'tool_use') items.push({ id: b.id, cmd: `${b.name} ${target(b.input ?? {})}`, out: '' });
  if (type === 'assistant' && b.type === 'text') items.push({ out: b.text });
  const call = type === 'user' && b.type === 'tool_result' && items.find((x) => x.id === b.tool_use_id);
  if (call) call.out = text(b.content);
}

function add(items, ev, line) {
  if (!ev || typeof ev !== 'object') return items.push({ out: line });
  if (ev.perf === 'out') return items.push({ out: ev.text });
  (ev.message?.content ?? []).forEach((b) => block(items, ev.type, b));
}

// v<k>.log → one group per step of v<k>.json (status, ms), with the log's items: perf output, tool calls with their
// results, assistant text. shortcut: lines before the first step line are dropped; the bridge writes none.
export function logGroups(log, steps = []) {
  const groups = steps.map((s, n) => ({ n, name: s.name, status: s.status, ms: s.ms, items: [] }));
  let cur = null;
  for (const line of log.split('\n').filter(Boolean)) {
    const ev = parse(line);
    if (ev?.perf === 'step') cur = groups[ev.n] ??= { n: ev.n, name: ev.name, status: 'running', ms: 0, items: [] };
    else if (cur) add(cur.items, ev, line);
  }
  return groups.filter(Boolean).map((g) => ({ ...g, items: g.items.map(({ id, ...x }) => x) }));
}

const item = (x) => (x.cmd ? `<span class="c">${esc(x.cmd)}</span>\n` : '') + ansiToHtml(x.out);

function group(g, open) {
  const [cls, icon] = ICON[g.status] ?? ICON.pending;
  const shown = cls === 'now' || cls === 'fail' || open.includes(g.n);
  const dur = { todo: '', now: 'running' }[cls] ?? ms(g.ms);
  const body = g.items.length ? `<pre>${g.items.map(item).join('\n')}</pre>` : '';
  return `<details data-step="${g.n}"${shown ? ' open' : ''}><summary><span class="ic ${cls}">${icon}</span>`
    + `<span>${esc(LABEL[g.name] ?? g.name)}</span><span class="dur">${dur}</span></summary>${body}</details>`;
}

// One <details> per step; running and failed steps are open, and so are the steps in open (step numbers the page keeps open).
export const logHtml = (groups, { open = [] } = {}) => groups.map((g) => group(g, open)).join('');
