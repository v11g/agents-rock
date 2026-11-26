const http = require('node:http');

function slowFn(n: number): number {
  let x: number = 0;
  for (let i = 0; i < n; i++) x += Math.sqrt(i);
  return x;
}

http.createServer((req: { url: string }, res: { end: (s: string) => void }) => {
  if (req.url === '/health') return res.end('ok');
  res.end(String(slowFn(3e6)));
}).listen(3000);
