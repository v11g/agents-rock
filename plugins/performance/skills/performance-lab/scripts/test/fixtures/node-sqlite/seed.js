// E2E fixture seed: node seed.js <rows>
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync('/data/shop.db');
db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, name TEXT)');
const insert = db.prepare('INSERT INTO items (name) VALUES (?)');
for (let i = 0; i < Number(process.argv[2]); i++) insert.run(`item ${i}`);
