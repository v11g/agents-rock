import { once } from 'node:events';
import { createServer, isIP } from 'node:net';
import { createSocket } from 'node:dgram';
import { fileURLToPath } from 'node:url';
import { compose, docker } from './docker.mjs';
import { hostPorts } from './host.mjs';

const REACH = fileURLToPath(new URL('../reach.mjs', import.meta.url));

// Disposable listeners on 0.0.0.0: anything they receive came out of the sandbox.
async function listen() {
  const hits = [];
  const tcp = createServer((s) => { hits.push('tcp listener'); s.destroy(); }).listen(0, '0.0.0.0');
  const udp = createSocket('udp4').on('message', () => hits.push('udp listener'));
  udp.bind(0, '0.0.0.0');
  await Promise.all([once(tcp, 'listening'), once(udp, 'listening')]);
  const close = () => { tcp.close(); udp.close(); };
  return { hits, tcp: tcp.address().port, udp: udp.address().port, close };
}

// The lab network's gateway, if the engine gave the host one (isolated mode gives none).
async function gateways(name) {
  const r = await docker(['network', 'inspect', `${name}_lab`, '--format', '{{range .IPAM.Config}}{{.Gateway}} {{end}}']);
  // Docker 29 prints "invalid IP" for a gateway it did not assign.
  return r.out.split(/\s+/).filter((s) => isIP(s));
}

// What loader reached on this machine: listed host ports, then the disposable TCP and UDP listeners.
export async function verifyIsolation(runDir, name) {
  const ports = hostPorts();
  const l = await listen();
  try {
    const targets = [...(await gateways(name)), 'host.docker.internal'].join(',');
    await compose(runDir, ['cp', REACH, 'loader:/reach.mjs']);
    const r = await compose(runDir, ['exec', '-T', 'loader', 'node', '/reach.mjs', targets, String(l.udp), [l.tcp, ...ports].join(',')]);
    if (r.code !== 0) throw new Error(`the isolation check could not run in loader: ${r.err.trim()}`);
    await new Promise((res) => setTimeout(res, 300)); // let late datagrams land
    return [...JSON.parse(r.out).reached, ...l.hits];
  } finally {
    l.close();
  }
}
