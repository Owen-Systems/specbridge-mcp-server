#!/usr/bin/env node
// Local read-only Streamable HTTP MCP server (JSON-RPC 2.0, zero dependencies).
const http = require('node:http');
const { SUPPORTED_PROTOCOL_VERSION, SERVER_INFO, handleMcpPayload } = require('./lib/mcp-handler');

const MAX_BODY_BYTES = 16384;
const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

function parseCsvSet(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return new Set();
  return new Set(raw.split(',').map(item => item.trim()).filter(Boolean));
}

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'MCP-Protocol-Version': SUPPORTED_PROTOCOL_VERSION,
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function buildAllowedOrigins(configuredRaw, server, hostHeader) {
  const allowed = parseCsvSet(configuredRaw);
  const address = server.address();
  if (address && typeof address === 'object' && address.port) {
    allowed.add(`http://127.0.0.1:${address.port}`);
    allowed.add(`http://localhost:${address.port}`);
    allowed.add(`http://[::1]:${address.port}`);
  }
  if (typeof hostHeader === 'string' && LOOPBACK_HOST_RE.test(hostHeader.trim())) {
    allowed.add(`http://${hostHeader.trim()}`);
  }
  return allowed;
}

function createMcpHttpServer(options = {}) {
  const allowedOrigins = options.allowedOrigins ?? process.env.ALLOWED_ORIGINS ?? '';

  const server = http.createServer((req, res) => {
    const pathname = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        server: SERVER_INFO.name,
        version: SERVER_INFO.version,
        protocolVersion: SUPPORTED_PROTOCOL_VERSION,
      });
      return;
    }

    if (pathname !== '/mcp') {
      sendJson(res, 404, { error: 'Not found. Use POST /mcp or GET /health.' });
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed. Use HTTP POST with JSON-RPC 2.0.' }, { Allow: 'POST' });
      return;
    }

    const origin = req.headers.origin;
    if (origin) {
      const allowed = buildAllowedOrigins(allowedOrigins, server, req.headers.host);
      if (!allowed.has(origin)) {
        sendJson(res, 403, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Origin not allowed.' } });
        return;
      }
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.includes('application/json')) {
      sendJson(res, 415, { error: 'Content-Type must be application/json.' });
      return;
    }

    const chunks = [];
    let totalBytes = 0;
    let aborted = false;

    req.on('data', chunk => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        aborted = true;
        sendJson(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Payload too large.' } });
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('error', () => {
      if (aborted) return;
      aborted = true;
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Request stream error.' } });
    });

    req.on('end', () => {
      if (aborted || res.writableEnded) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } });
        return;
      }

      const response = handleMcpPayload(parsed);
      if (response === null) {
        res.writeHead(202, {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'MCP-Protocol-Version': SUPPORTED_PROTOCOL_VERSION,
        });
        res.end();
        return;
      }
      sendJson(res, 200, response);
    });
  });

  return server;
}

if (require.main === module) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT) || 4175;
  const server = createMcpHttpServer();
  server.listen(port, host, () => {
    process.stderr.write(`SpecBridge MCP HTTP server listening on http://${host}:${port}/mcp\n`);
  });
}

module.exports = {
  MAX_BODY_BYTES,
  createMcpHttpServer,
};
