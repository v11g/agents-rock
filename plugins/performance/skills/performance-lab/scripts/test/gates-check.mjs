// Heuristic quality-gate checker: regex-based, not a real parser (see limits inline).
const L = { file: 200, count: 10, lines: 20, params: 3, depth: 2 };
const NOISE = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|(?<=[(,=:[!&|?{};]\s*|return\s+|=>\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/g;
// shortcut: arrow params containing parentheses (defaults) are not detected, upgrade to a parser if that bites.
const FN = /\bfunction\b\s*\*?\s*(\w*)\s*\(([^()]*)\)\s*(\{)|(?:\basync\s+)?(\([^()]*\)|\w+)\s*=>\s*(\{)?/g;
const NAMED = /\b(?:const|let|var)\s+\w+\s*=\s*(?:async\s+)?$/;
const PY_DEF = /^(\s*)(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)/;

const strip = (text) => text.replace(NOISE, (m) => m.replace(/[^\n]/g, ' '));
const lineAt = (text, i) => text.slice(0, i).split('\n').length;

function countParams(s) {
  let t = s.replace(/^\s*\(|\)\s*$/g, '');
  while (/[{[(][^{}[\]()]*[}\])]/.test(t)) t = t.replace(/[{[(][^{}[\]()]*[}\])]/g, '_');
  return t.split(',').filter((x) => x.trim()).length;
}

function measure(text, open) {
  let depth = 0;
  let max = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') max = Math.max(max, ++depth);
    if (text[i] === '}' && --depth === 0) return { end: i, nest: max - 1 };
  }
  return { end: text.length, nest: max - 1 };
}

function jsFuncs(text) {
  const out = [];
  for (const m of text.matchAll(FN)) {
    const open = m[3] || m[5] ? m.index + m[0].length - 1 : -1;
    const { end, nest } = open < 0 ? { end: m.index, nest: 0 } : measure(text, open);
    const before = text.slice(Math.max(0, m.index - 60), m.index);
    out.push({ line: lineAt(text, m.index), named: Boolean(m[1]) || NAMED.test(before),
      params: countParams(m[2] ?? m[4]), lines: lineAt(text, end) - lineAt(text, m.index) + 1, nest });
  }
  return out;
}

function pyMeasure(lines, i, m) {
  const stack = [];
  let nest = 0;
  let last = i;
  for (let j = i + 1; j < lines.length; j++) {
    const ind = lines[j].search(/\S/);
    if (ind < 0 || lines[j].trim().startsWith('#')) continue;
    if (ind <= m[1].length) break;
    while (stack.length && stack.at(-1) >= ind) stack.pop();
    nest = Math.max(nest, stack.length);
    if (lines[j].trimEnd().endsWith(':')) stack.push(ind);
    last = j;
  }
  return { line: i + 1, named: true, params: countParams(m[3]), lines: last - i + 1, nest };
}

// shortcut: Python defs whose parameter list spans lines are skipped.
const pyFuncs = (text) => {
  const lines = text.split('\n');
  return lines.flatMap((l, i) => (PY_DEF.exec(l) ? [pyMeasure(lines, i, PY_DEF.exec(l))] : []));
};

function problems(f) {
  const out = [];
  if (f.lines > L.lines) out.push(`${f.lines} lines (max ${L.lines})`);
  if (f.params > L.params) out.push(`${f.params} params (max ${L.params})`);
  if (f.nest > L.depth) out.push(`nesting ${f.nest} (max ${L.depth})`);
  return out;
}

export function checkFile(file, text) {
  const funcs = file.endsWith('.py') ? pyFuncs(text) : jsFuncs(strip(text));
  const out = funcs.flatMap((f) => problems(f).map((p) => `${file}:${f.line}: ${p}`));
  const named = funcs.filter((f) => f.named).length;
  const total = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  if (named > L.count) out.push(`${file}:1: ${named} functions (max ${L.count})`);
  if (total > L.file) out.push(`${file}:${L.file + 1}: file has ${total} lines (max ${L.file})`);
  return out;
}
