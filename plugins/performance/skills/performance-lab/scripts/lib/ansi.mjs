import { esc } from './report-order.mjs';

const SGR = /\x1b\[([0-9;]*)m/g;
// Any other CSI, an OSC (ended by BEL or ESC \\), a two-byte escape or a lone ESC.
const OTHER = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]?/g;
const KNOWN = (c) => c === 1 || (c >= 30 && c <= 37) || (c >= 90 && c <= 97);

function sgr(st, code) {
  if (code === 0) {
    const out = '</span>'.repeat(st.depth);
    st.depth = 0;
    return out;
  }
  if (!KNOWN(code)) return '';
  st.depth += 1;
  return `<span class="a-${code}">`;
}

// 38 and 48 (extended colours) take their own parameters: 5;n or 2;r;g;b. Those are skipped, not read as codes.
function codes(st, list) {
  const cs = (list || '0').split(';').map(Number);
  let out = '';
  for (let i = 0; i < cs.length; i++) {
    if (cs[i] === 38 || cs[i] === 48) i += cs[i + 1] === 5 ? 2 : 4;
    else out += sgr(st, cs[i]);
  }
  return out;
}

// HTML-escaped first; SGR 0, 1, 30–37 and 90–97 become spans (class a-<code>), every other escape is dropped.
export function ansiToHtml(s) {
  const st = { depth: 0 };
  const html = esc(s).replace(SGR, (_, list) => codes(st, list));
  return html.replace(OTHER, '') + '</span>'.repeat(st.depth);
}
