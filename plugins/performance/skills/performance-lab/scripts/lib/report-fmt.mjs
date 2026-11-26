import { failed } from './refs.mjs';

export const OK = (e) => !failed(e);
export const ms = (x) => (x == null ? '–' : x >= 1000 ? `${(x / 1000).toFixed(1)} s` : `${Math.round(x)} ms`);
export const bar = (pct, cls = '') => `<div class="bar"><i${cls ? ` class="${cls}"` : ''} style="width:${Math.min(100, Math.max(0, pct)).toFixed(0)}%"></i></div>`;
export const lbl = (t) => `<div class="lbl" style="margin-top:1rem">${t}</div>`;
