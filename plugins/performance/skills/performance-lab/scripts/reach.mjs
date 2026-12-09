// Runs alone inside loader: tries this machine from inside the sandbox. argv: <host,host> <udpPort> <tcpPort,tcpPort>
import { connect } from 'node:net';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';

// t: {name, ip}; reported by the name it was given.
function tcp(t, port) {
  return new Promise((res) => {
    const s = connect({ host: t.ip, port, timeout: 1000 });
    const done = (ok) => { s.destroy(); res(ok ? `${t.name}:${port}` : null); };
    s.on('connect', () => done(true)).on('timeout', () => done(false)).on('error', () => done(false));
  });
}

// Fire and forget: only the host-side listener can tell whether a datagram arrived.
function udp(host, port) {
  return new Promise((res) => {
    const s = createSocket('udp4');
    s.send('performance-lab', port, host, () => { s.close(); res(); });
  });
}

const [targets, udpPort, ports] = process.argv.slice(2);
// One lookup per name: inside an internal network a failing lookup takes ~5 s, so never one per port.
const names = targets.split(',');
const ips = await Promise.all(names.map((n) => lookup(n).then((a) => a.address, () => null)));
const hosts = names.map((name, i) => ({ name, ip: ips[i] })).filter((h) => h.ip);
await Promise.all(hosts.map((h) => udp(h.ip, Number(udpPort))));
const tried = await Promise.all(hosts.flatMap((h) => ports.split(',').map((p) => tcp(h, Number(p)))));
process.stdout.write(JSON.stringify({ reached: tried.filter(Boolean) }) + '\n');
