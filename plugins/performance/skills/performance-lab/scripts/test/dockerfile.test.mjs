import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanDockerfile, pinDockerfile, PINNED_SYNTAX } from '../lib/dockerfile.mjs';

const refuse = (text, args, re) => assert.throws(() => scanDockerfile(text, args), re);
const externals = (text, args = {}) => scanDockerfile(text, args).filter((f) => f.external).map((f) => f.image);

test('a project Dockerfile with a remote or $-expanded ADD source is refused', () => {
  refuse('FROM node:22\nADD https://example.com/x.tgz /x\n', {}, /ADD/);
  refuse('FROM node:22\nADD --chown=1 git@github.com:a/b.git /b\n', {}, /ADD/);
  refuse('ARG SOURCE=https://example.com/x\nFROM node:22\nADD $SOURCE /x\n', {}, /ADD/);
  refuse('FROM node:22\nADD ["${X}", "/x"]\n', {}, /ADD/);
  assert.deepEqual(externals('FROM node:22\nADD local.tgz /x\n'), ['node:22']);
});

test('an unresolved FROM variable stops before building', () => {
  refuse('FROM node:${VERSION}\n', {}, /unresolved/);
  assert.deepEqual(externals('ARG VERSION=22\nFROM node:${VERSION}\n'), ['node:22']);
  assert.deepEqual(externals('ARG VERSION=22\nFROM node:$VERSION\n', { VERSION: '20' }), ['node:20']);
});

test('RUN --network=default is refused', () => {
  refuse('FROM node:22\nRUN --network=default npm ci\n', {}, /network/);
  refuse('FROM node:22\nRUN --mount=type=cache,target=/x \\\n  --network=host echo\n', {}, /network/);
  refuse('FROM node:22\nRUN --security=insecure echo\n', {}, /insecure/);
  assert.deepEqual(externals('FROM node:22\nRUN --network=none npm run build\n'), ['node:22']);
});

test('a custom # syntax frontend or BUILDKIT_SYNTAX is refused', () => {
  refuse('# syntax=evil/frontend:1\nFROM node:22\n', {}, /syntax/);
  refuse('FROM node:22\n', { BUILDKIT_SYNTAX: 'evil/frontend' }, /BUILDKIT_SYNTAX/);
  refuse('# escape=`\nFROM node:22\n', {}, /escape/);
  assert.ok(scanDockerfile('# syntax=docker/dockerfile:1\nFROM node:22\n', {}));
  assert.ok(scanDockerfile('#syntax = docker.io/docker/dockerfile:1\nFROM node:22\n', {}));
});

test('the staged syntax directive is pinned', () => {
  assert.match(PINNED_SYNTAX, /^# syntax=docker\/dockerfile:1\.10@sha256:[0-9a-f]{64}$/);
  const out = pinDockerfile('# syntax=docker/dockerfile:1\nFROM node:22\n', new Map());
  assert.deepEqual(out.split('\n').slice(0, 2), [PINNED_SYNTAX, 'FROM node:22']);
  assert.equal(pinDockerfile('FROM node:22\n', new Map()).split('\n')[0], PINNED_SYNTAX);
});

test('stage reuse and scratch are kept, ARG-selected external bases are pinned', () => {
  const text = 'ARG BASE=node:22-slim\nFROM --platform=$BUILDPLATFORM ${BASE} AS build\nRUN echo\nFROM build AS test\nFROM scratch\n';
  assert.deepEqual(externals(text), ['node:22-slim']);
  const pinned = 'node@sha256:' + 'a'.repeat(64);
  const out = pinDockerfile(text, new Map([['${BASE}', pinned]]));
  assert.ok(out.includes(`FROM --platform=$BUILDPLATFORM ${pinned} AS build\n`));
  assert.ok(out.includes('FROM build AS test\nFROM scratch\n'));
});
