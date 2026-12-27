// authored-by: Muse (Muse Spark) for make.fun predicted-stocks-week-01
// Minimal HTTPS JSON client (stdlib only) with HTTP CONNECT proxy support.
// Some sandboxed networks only allow egress through a proxy named by
// HTTPS_PROXY / https_proxy; Node's global fetch ignores those variables.
// When a proxy is set we tunnel with CONNECT, wrap TLS (ALPN http/1.1), and
// speak HTTP/1.1 directly on the socket. Otherwise plain https.request.
// Secrets travel in headers over TLS, never in argv or logs.

import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

function proxyUrl() {
  return process.env.HTTPS_PROXY || process.env.https_proxy ||
         process.env.HTTP_PROXY || process.env.http_proxy || '';
}

function connectViaProxy(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const p = new URL(proxy);
    const socket = net.connect(Number(p.port || 8080), p.hostname);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`proxy CONNECT timeout to ${host}:${port}`));
    }, timeoutMs);
    socket.once('error', (err) => { clearTimeout(timer); reject(err); });
    socket.once('connect', () => {
      const auth = p.username
        ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64')}\r\n`
        : '';
      socket.write(
        `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}` +
        'Proxy-Connection: Keep-Alive\r\n\r\n',
      );
    });
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf('\r\n\r\n');
      if (end === -1) return;
      socket.off('data', onData);
      clearTimeout(timer);
      const statusLine = buf.slice(0, buf.indexOf('\r\n')).toString('latin1');
      if (!/^HTTP\/1\.[01] 200/.test(statusLine)) {
        socket.destroy();
        reject(new Error(`proxy CONNECT refused: ${statusLine}`));
        return;
      }
      const rest = buf.slice(end + 4);
      if (rest.length) socket.unshift(rest);
      const secure = tls.connect({ socket, servername: host, ALPNProtocols: ['http/1.1'] });
      secure.once('secureConnect', () => resolve(secure));
      secure.once('error', reject);
    };
    socket.on('data', onData);
  });
}

function decodeChunked(buf) {
  const parts = [];
  let offset = 0;
  for (;;) {
    const lineEnd = buf.indexOf('\r\n', offset);
    if (lineEnd === -1) break;
    const size = parseInt(buf.slice(offset, lineEnd).toString('latin1'), 16);
    if (!Number.isFinite(size) || size === 0) break;
    parts.push(buf.slice(lineEnd + 2, lineEnd + 2 + size));
    offset = lineEnd + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

/** Speak one HTTP/1.1 request on an established TLS socket. */
function requestOnSocket(socket, u, { method, headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const lines = [
      `${method} ${u.pathname}${u.search} HTTP/1.1`,
      `Host: ${u.hostname}`,
      'Accept: application/json',
      'Connection: close',
    ];
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
    if (body != null) {
      lines.push('Content-Type: application/json');
      lines.push(`Content-Length: ${Buffer.byteLength(body)}`);
    }
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`request timeout ${method} ${u.pathname}`));
    }, timeoutMs);
    const chunks = [];
    socket.on('data', (c) => chunks.push(c));
    socket.once('error', (err) => { clearTimeout(timer); reject(err); });
    socket.once('end', () => {
      clearTimeout(timer);
      const raw = Buffer.concat(chunks);
      const headEnd = raw.indexOf('\r\n\r\n');
      if (headEnd === -1) {
        reject(new Error(`malformed HTTP response to ${method} ${u.pathname}`));
        return;
      }
      const head = raw.slice(0, headEnd).toString('latin1');
      const status = Number(head.split(' ')[1]);
      let payload = raw.slice(headEnd + 4);
      if (/transfer-encoding:\s*chunked/i.test(head)) payload = decodeChunked(payload);
      const text = payload.toString('utf8');
      let json = null;
      try { json = JSON.parse(text); } catch { /* non-JSON body */ }
      resolve({ status, json, text });
    });
    socket.write(`${lines.join('\r\n')}\r\n\r\n${body ?? ''}`);
  });
}

/**
 * JSON HTTPS request. Returns { status, json, text }.
 * Throws only on transport errors; HTTP error statuses are returned.
 */
export async function httpsJson(url, { method = 'GET', headers = {}, body = null, timeoutMs = 30000, retries = 3 } = {}) {
  const u = new URL(url);
  const proxy = proxyUrl();
  if (proxy) {
    let lastErr;
    for (let attempt = 0; attempt < retries; attempt += 1) {
      try {
        const socket = await connectViaProxy(proxy, u.hostname, Number(u.port || 443), timeoutMs);
        return await requestOnSocket(socket, u, { method, headers, body, timeoutMs });
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    }
    throw lastErr;
  }
  return new Promise((resolve, reject) => {
    const req = https.request({
      method,
      hostname: u.hostname,
      port: Number(u.port || 443),
      path: `${u.pathname}${u.search}`,
      headers: {
        accept: 'application/json', ...headers,
        ...(body != null
          ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
          : {}),
      },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* non-JSON body */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`request timeout ${method} ${u.pathname}`)));
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}
