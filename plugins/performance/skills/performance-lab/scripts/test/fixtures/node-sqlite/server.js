// E2E fixture: counts the rows of a SQLite file on the declared volume /data.
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync('/data/shop.db');
db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, name TEXT)');
http.createServer((req, res) => {
  if (req.url === '/health') return res.end('ok');
  res.end(String(db.prepare('SELECT count(*) AS n FROM items').get().n));
}).listen(3000);
