import { readFileSync } from 'node:fs';
import { esc } from './report-order.mjs';

const asset = (path, encoding) => readFileSync(new URL(`../../assets/${path}`, import.meta.url), encoding);
const FONTS = { 'IBM Plex Sans': ['sans', [400, 500, 600]], 'IBM Plex Mono': ['mono', [400, 600]] };

// Embedded so the report stays offline.
function fonts() {
  return Object.entries(FONTS).flatMap(([family, [name, weights]]) => weights.map((w) => {
    const data = asset(`fonts/ibm-plex-${name}-latin-${w}-normal.woff2`).toString('base64');
    return `@font-face{font-family:'${family}';font-style:normal;font-weight:${w};font-display:swap;src:url(data:font/woff2;base64,${data}) format('woff2')}`;
  })).join('\n');
}

// Every `<` is escaped, so no text in the model can close the script tag or open a comment.
export function renderPage(model) {
  const parts = { title: esc(`${model.run.project} – performance-lab · ${(model.run.measuredAt ?? '').slice(0, 10)}`),
    fonts: fonts(), model: JSON.stringify(model).replace(/</g, () => '\\u003c') };
  return asset('report.html', 'utf8').replace(/\{\{(title|fonts|model)\}\}/g, (_, key) => parts[key]);
}
