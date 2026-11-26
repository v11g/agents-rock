import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweep } from '../lib/sweep.mjs';
import { tmp, fakeDocker } from './helpers.mjs';

const NOW = Date.parse('2026-11-25T12:00:00Z');
const ago = (h) => new Date(NOW - h * 3600e3).toISOString();
const labels = (run, dir, project = 'aaaa1111') => ({ 'performance-lab.project': project, 'performance-lab.run': run,
  ...(dir && { 'performance-lab.dir': dir }) });
const container = (id, l, h) => ({ Id: id, Created: ago(h), Config: { Labels: l } });
const image = (id, l, h) => ({ Id: id, Created: ago(h), Config: { Labels: l } });

// A run folder with run.json; objects: {containers, networks, volumes, images} as inspect JSON.
function world(objects, record) {
  const root = tmp();
  const dir = join(root, 'runs', '20261125-010101');
  mkdirSync(dir, { recursive: true });
  if (record) writeFileSync(join(dir, 'run.json'), JSON.stringify({ id: '20261125-010101', projectHash: 'aaaa1111', ...record }));
  const ls = (kind, list) => [[`^${kind}`, 0, (list ?? []).map((o) => o.Id ?? o.Name).join('\n')]];
  const inspect = (kind, list) => [[`^${kind} inspect`, 0, JSON.stringify(list ?? [])]];
  const { containers: c, networks: n, volumes: v, images: i } = objects;
  const log = fakeDocker(root, [...inspect('container', c), ...inspect('network', n), ...inspect('volume', v),
    ...inspect('image', i), ...ls('ps', c), ...ls('network ls', n), ...ls('volume ls', v), ...ls('image ls', i)]);
  const rm = () => log().map((x) => x.args.join(' ')).filter((x) => /^(rm|network rm|volume rm|image rm)/.test(x));
  return { dir, log, rm };
}
const RUN = '20261125-010101';
const VICTIM = JSON.stringify({ name: 'victim', services: { db: { image: 'postgres' } } });

test('sweep removes a stale unfinished run of another project by object ID', async () => {
  const w = world({}, { startedAt: ago(7) });
  const w2 = world({ containers: [container('c1', labels(RUN, w.dir), 7)] }, null);
  assert.deepEqual(await sweep(NOW), ['c1']);
  assert.deepEqual(w2.rm(), ['rm -f c1']);
});

test('a modified compose file at the labelled dir cannot make sweep remove an unrelated object', async () => {
  const w = world({}, { endedAt: ago(1) });
  const w2 = world({ containers: [container('c1', labels(RUN, w.dir), 2)] }, null);
  writeFileSync(join(w.dir, 'compose.json'), VICTIM);
  await sweep(NOW);
  assert.deepEqual(w2.rm(), ['rm -f c1']);
  assert.ok(!w2.log().some((x) => x.args.includes('compose') || x.args.includes('victim')));
});

test('sweep removes labelled objects when the run dir is gone', async () => {
  const l = labels(RUN, '/gone/runs/' + RUN);
  const w = world({ containers: [container('c1', l, 3)], networks: [{ Id: 'n1', Created: ago(3), Labels: l }],
    volumes: [{ Name: 'v1', CreatedAt: ago(3), Labels: l }] }, null);
  await sweep(NOW);
  assert.deepEqual(w.rm(), ['rm -f c1', 'network rm n1', 'volume rm v1']);
});

test('sweep removes images of an abandoned run', async () => {
  const first = world({}, { startedAt: ago(8) });
  const w = world({ images: [image('sha256:i1', labels(RUN, first.dir), 8)] }, null);
  await sweep(NOW);
  assert.deepEqual(w.rm(), ['image rm sha256:i1']);
});

test('a run killed after building only its base image is found and removed', async () => {
  const first = world({}, { startedAt: ago(7) });
  const w = world({ images: [image('sha256:base', labels(RUN, first.dir), 1)] }, null);
  await sweep(NOW);
  assert.deepEqual(w.rm(), ['image rm sha256:base']);
  assert.ok(w.log().some((x) => x.args.join(' ') === 'image ls -q --no-trunc --filter label=performance-lab.project --filter label=performance-lab.run'));
});

test('a build-only run whose run dir is gone is removed by image ID once its image is older than 1 h', async () => {
  const young = world({ images: [image('sha256:young', labels(RUN, '/gone'), 0.5)] }, null);
  await sweep(NOW);
  assert.deepEqual(young.rm(), []);
  const old = world({ images: [image('sha256:old', labels(RUN, '/gone'), 1.5)] }, null);
  await sweep(NOW);
  assert.deepEqual(old.rm(), ['image rm sha256:old']);
});

test('sweep keeps a fresh unfinished run', async () => {
  const first = world({}, { startedAt: ago(2) });
  const w = world({ containers: [container('c1', labels(RUN, first.dir), 2)] }, null);
  assert.deepEqual(await sweep(NOW), []);
  assert.deepEqual(w.rm(), []);
});

test('sweep ignores unlabelled containers', async () => {
  const w = world({ containers: [container('c1', { 'performance-lab.project': 'aaaa1111' }, 9), container('c2', null, 9)] }, null);
  assert.deepEqual(await sweep(NOW), []);
  assert.deepEqual(w.rm(), []);
  const ls = w.log().find((x) => x.args[0] === 'ps').args;
  assert.deepEqual(ls.slice(-4), ['--filter', 'label=performance-lab.project', '--filter', 'label=performance-lab.run']);
});
