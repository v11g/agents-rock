import { areas } from '../lib/model-areas.mjs';

const none = { state: 'none', worst: null };
export const limits = (over) => ({ memory: none, cpu: none, read: none, write: none, ...over });
const res = (over) => ({ memoryPeak: 312 * 1048576, readPerRequest: 0, writePerRequest: 4096, ...over });
export const unread = { memoryPeak: null, readPerRequest: null, writePerRequest: null };
const list = (p95) => ({ 'GET /list': { p95 } });
export const summed = (p95, excluded = []) => ({ routes: list(p95), pooled: { p95 }, excluded });
export const timed = (p95, over = {}) => ({ windows: [{ resources: res() }], limits: limits(), summary: summed(p95), ...over });
export const found = (over = {}) => ({ functions: [{ name: 'loadAll', share: 0.05 }], queries: [{ share: 0.1, callsPerRequest: 1 }], ...over });
export const ctx = (over = {}) => ({ timing: { 1: timed(120), 100: timed(1900) }, findings: { 1: found(), 100: found() },
  scenario: { sandbox: { postgres: {} }, limits: {} }, data: { proposals: [] }, ...over });
export const byId = (c) => Object.fromEntries(areas(c).map((a) => [a.id, a]));
