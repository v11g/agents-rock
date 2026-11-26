const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const decoded = new WeakMap();

function vlq(segment) {
  const out = [];
  let value = 0;
  let shift = 0;
  for (const ch of segment) {
    const digit = B64.indexOf(ch);
    value += (digit & 31) * 2 ** shift;
    shift += 5;
    if (digit & 32) continue;
    out.push(value % 2 ? -Math.floor(value / 2) : value / 2);
    value = 0;
    shift = 0;
  }
  return out;
}

// shortcut: plain maps only (no index maps with "sections"), upgrade if a bundler emits them.
// lines[i] = [[genColumn, sourceIndex, sourceLine, sourceColumn] | [genColumn], …], all absolute, 0-based.
function decode(mappings) {
  const src = [0, 0, 0];
  return mappings.split(';').map((text) => {
    let col = 0;
    return text.split(',').filter(Boolean).map((seg) => {
      const v = vlq(seg);
      col += v[0];
      if (v.length < 4) return [col];
      src[0] += v[1];
      src[1] += v[2];
      src[2] += v[3];
      return [col, ...src];
    });
  });
}

// The nearest segment at or before (line, column), both 0-based.
function nearest(lines, line, column) {
  for (let l = Math.min(line, lines.length - 1); l >= 0; l--) {
    const segs = lines[l].filter((s) => l < line || s[0] <= column);
    if (segs.length) return segs.at(-1);
  }
  return null;
}

// frame: {file: generated URL, line: 1-based, column: 0-based}; entry: {mapUrl, map}. Returns {file (URL), line (1-based)}.
export function mapFrame(frame, entry) {
  if (!entry) return { file: frame.file, line: frame.line };
  if (!decoded.has(entry.map)) decoded.set(entry.map, decode(entry.map.mappings));
  const seg = nearest(decoded.get(entry.map), frame.line - 1, frame.column);
  if (!seg || seg.length < 4) return { file: frame.file, line: frame.line };
  const root = entry.map.sourceRoot ? entry.map.sourceRoot.replace(/\/?$/, '/') : '';
  const file = new URL(root + entry.map.sources[seg[1]], entry.mapUrl).href;
  // A source that is not a file (webpack:///…) cannot be matched to the project: keep the built frame.
  if (!file.startsWith('file:')) return { file: frame.file, line: frame.line };
  return { file, line: seg[2] + 1 };
}
