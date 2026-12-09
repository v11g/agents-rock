// E2E fixture: a slow route, a crash route and a hit counter; startupWork runs before any profile window.
const http = require('node:http');

let hits = 0;

function startupWork() {
  let x = 0;
  const end = Date.now() + 1500;
  while (Date.now() < end) x += Math.sqrt(x + 1);
  return x;
}

function slowFn() {
  let x = 0;
  for (let i = 0; i < 3e6; i++) x += Math.sqrt(i);
  return x;
}

startupWork();
http.createServer((req, res) => {
  if (req.url === '/health') return res.end('ok');
  if (req.url === '/hits') return res.end(String(hits));
  if (req.url === '/crash') process.exit(3);
  if (req.method === 'POST') {
    res.statusCode = 201;
    return res.end();
  }
  hits++;
  res.end(String(slowFn()));
}).listen(3000);
