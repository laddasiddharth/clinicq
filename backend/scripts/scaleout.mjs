// Local scale-out check (Phase 4.6, D-39): two backends behind a round-robin proxy.
//
//   npm -w backend run scaleout      (uses REDIS_URL from backend/.env, e.g. an Upstash rediss:// URL)
//
// Backends on 4001 and 4002 (tsx, your backend/.env otherwise), proxy on 4000, so the
// frontend's usual API_ORIGIN / NEXT_PUBLIC_SOCKET_URL keep working. Every HTTP request and
// every WebSocket goes to the next backend in turn: a desk on one and a phone on the other
// still see each other's changes only because of the Redis adapter. Round-robin has no
// stickiness, so Socket.IO's long-polling fallback breaks here — as it would on Render.
// Only the first backend polls Telegram (TELEGRAM_POLLING=false on the second).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';

// The backends read backend/.env themselves; read it here too so REDIS_URL can live there.
if (!process.env.REDIS_URL && existsSync('.env')) process.loadEnvFile('.env');
const REDIS_URL = process.env.REDIS_URL;
if (!REDIS_URL) {
  console.error(
    'Set REDIS_URL (in backend/.env, e.g. an Upstash rediss:// URL). Without it the instances share nothing.',
  );
  process.exit(1);
}
const PROXY_PORT = Number(process.env.PROXY_PORT ?? 4000);
const ports = [4001, 4002];

const children = ports.map((port, i) =>
  spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(port),
      REDIS_URL,
      TELEGRAM_POLLING: i === 0 ? (process.env.TELEGRAM_POLLING ?? 'true') : 'false',
    },
  }),
);
children.forEach((child, i) => {
  const tag = `[${ports[i]}] `;
  const relay = (out) => (chunk) => {
    for (const line of chunk.toString().split('\n')) if (line) out.write(tag + line + '\n');
  };
  child.stdout.on('data', relay(process.stdout));
  child.stderr.on('data', relay(process.stderr));
  child.on('exit', (code) => {
    console.error(`${tag}exited with ${code}`);
    shutdown(1);
  });
});

let turn = 0;
const nextPort = () => ports[turn++ % ports.length];

/** Same headers plus the forwarding ones `trust proxy` reads (rate limits per client IP). */
function forwardHeaders(req) {
  const prior = req.headers['x-forwarded-for'];
  const ip = req.socket.remoteAddress ?? '';
  return { ...req.headers, 'x-forwarded-for': prior ? `${prior}, ${ip}` : ip };
}

const proxy = http.createServer((req, res) => {
  const port = nextPort();
  const upstream = http.request(
    { host: '127.0.0.1', port, method: req.method, path: req.url, headers: forwardHeaders(req) },
    (up) => {
      res.writeHead(up.statusCode ?? 502, { ...up.headers, 'x-clinicq-backend': String(port) });
      up.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`backend ${port} unreachable`);
  });
  req.pipe(upstream);
});

// WebSocket: replay the upgrade request on a raw TCP connection, then splice the two sockets.
proxy.on('upgrade', (req, client, head) => {
  const port = nextPort();
  const upstream = net.connect(port, '127.0.0.1', () => {
    const headers = forwardHeaders(req);
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [k, v] of Object.entries(headers)) {
      for (const value of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${value}`);
    }
    upstream.write(lines.join('\r\n') + '\r\n\r\n');
    if (head?.length) upstream.write(head);
    upstream.pipe(client).pipe(upstream);
  });
  const close = () => {
    upstream.destroy();
    client.destroy();
  };
  upstream.on('error', close);
  client.on('error', close);
});

proxy.listen(PROXY_PORT, () => {
  console.log(`proxy http://localhost:${PROXY_PORT} → ${ports.join(', ')} (round-robin)`);
});

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  proxy.close();
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 1500).unref();
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
