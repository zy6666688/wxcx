const http = require('node:http');
const net = require('node:net');

const host = process.env.CLAMAV_HOST || '127.0.0.1';
const port = Number(process.env.CLAMAV_PORT || 3310);
const listenPort = Number(process.env.CLAMAV_HTTP_PORT || 3311);
const maxBytes = Number(process.env.CLAMAV_HTTP_MAX_BYTES || 25 * 1024 * 1024);

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('payload too large'), { statusCode: 413 }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

function uint32be(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value, 0);
  return buffer;
}

function scanBuffer(buffer) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const chunks = [];
    socket.setTimeout(30000);
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      socket.write(uint32be(buffer.length));
      socket.write(buffer);
      socket.write(uint32be(0));
    });
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error('clamav timeout'));
    });
    socket.on('error', reject);
  });
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

http.createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/health') {
      sendJson(response, 200, { ok: true });
      return;
    }
    if (request.method !== 'POST' || !request.url.startsWith('/scan')) {
      sendJson(response, 404, { ok: false, message: 'not found' });
      return;
    }
    const body = await readBody(request);
    const result = await scanBuffer(body);
    const clean = /\bOK\b/i.test(result) && !/\bFOUND\b/i.test(result);
    sendJson(response, clean ? 200 : 400, {
      ok: clean,
      clean,
      status: clean ? 'clean' : 'infected',
      message: result.trim()
    });
  } catch (error) {
    sendJson(response, error.statusCode || 503, {
      ok: false,
      clean: false,
      status: 'error',
      message: error.message
    });
  }
}).listen(listenPort, '0.0.0.0', () => {
  console.log(`ClamAV HTTP proxy listening on ${listenPort}, upstream ${host}:${port}`);
});
