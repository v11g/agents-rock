// Pure: what one resolved ref says for "Why this matters". {who, what, math, figure, fired?}; numbers measured only.
import { figureOf, fmt, ms, route } from './model-route.mjs';

const MB = 1048576;
const pc = (share) => `${fmt(share * 100)} %`;

function fn({ item }) {
  const share = pc(item.share);
  return { who: `every request through ${item.name}`, math: [`${item.name} uses ${share} of CPU`],
    what: `It takes ${share} of the CPU, so the server can handle fewer requests at once.`,
    figure: figureOf(`CPU share of ${item.name}`, share, 'speed') };
}

function query({ item }) {
  const { callsPerRequest: calls, share } = item;
  const who = 'every request that runs this query';
  if (Number.isFinite(calls)) {
    const text = `one query runs ${fmt(calls)} times per request`;
    return { who, math: [text], what: `The database does extra work: ${text}.`, fired: calls >= 3 ? 'repeat' : null,
      figure: figureOf('Runs of one query per request', `${fmt(calls)}×`, 'database') };
  }
  if (!Number.isFinite(share)) return { who, math: [], what: 'How often it runs could not be measured.', figure: null };
  const text = `one query takes ${pc(share)} of request time`;
  return { who, math: [text], what: `Requests wait on the database: ${text}.`,
    figure: figureOf('Share of request time', pc(share), 'database') };
}

const APP = 'every request (the whole app)';
const exceeded = (r, { timing }) => (timing[r.scale]?.limits?.[r.name]?.state === 'exceeded' ? 'limit' : null);

function memory(r, ctx) {
  const peak = ctx.timing[r.scale]?.limits?.memory?.worst ?? r.item;
  const max = ctx.scenario.limits?.maxMemory;
  const used = `${fmt(peak / MB)} MB at most`;
  let line = used;
  if (max) line = peak < max ? `${fmt(max / MB)} MB limit − ${used} = ${fmt((max - peak) / MB)} MB free` : `${used}, limit ${fmt(max / MB)} MB`;
  return { who: APP, math: [line], what: `If memory runs out, the app is restarted. It used ${used}.`,
    figure: figureOf('Highest memory', `${fmt(peak / MB)} MB`, 'memory'), fired: exceeded(r, ctx) };
}

function cpu({ item }) {
  return { who: APP, math: [`${ms(item)} of CPU per request`], what: `Each request costs ${ms(item)} of CPU, which limits how many the server handles.`,
    figure: figureOf('CPU per request', ms(item), 'speed') };
}

function disk(r, ctx) {
  const size = `${fmt(r.item / 1024)} KB`;
  const verb = r.name === 'read' ? 'read from' : 'written to';
  return { who: APP, math: [`${size} ${verb} disk per request`], what: `Each request has ${size} ${verb} disk, which can slow the server for everyone.`,
    figure: figureOf(`${r.name === 'read' ? 'Read' : 'Written'} per request`, size, 'io'), fired: exceeded(r, ctx) };
}

const res = (r, ctx) => (r.name === 'memory' ? memory(r, ctx) : cpu(r));
const KINDS = { route, ladder: route, fn, query, res, io: disk };

export const fact = (r, ctx) => KINDS[r.kind](r, ctx);
