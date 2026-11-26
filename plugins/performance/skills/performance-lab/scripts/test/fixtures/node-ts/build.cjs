// E2E fixture build: TypeScript to dist/ with types stripped and no source map (no compiler download needed).
const fs = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');

fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/server.js', stripTypeScriptTypes(fs.readFileSync('src/server.ts', 'utf8')));
