const assert = require('node:assert');
const { PassThrough } = require('node:stream');
const { sendBuffer, sendJson } = require('../src/http-utils');

function responseRecorder() {
  const stream = new PassThrough();
  stream.resume();
  stream.writeHead = (status, headers) => {
    stream.status = status;
    stream.headers = headers;
  };
  return stream;
}

{
  const response = responseRecorder();
  sendJson(response, 200, { ok: true });
  assert.equal(response.headers['Access-Control-Allow-Origin'], undefined);
  assert.equal(response.headers['Access-Control-Allow-Headers'], undefined);
}

{
  const response = responseRecorder();
  sendBuffer(response, 200, Buffer.from('ok'));
  assert.equal(response.headers['Access-Control-Allow-Origin'], undefined);
}

console.log('cors production surface tests passed');
