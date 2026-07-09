const { directModeEnabled, executeIdempotent } = require('./repositories/postgres-hot-repository');

function requestKey(request) {
  return String(request.headers['idempotency-key'] || '').trim();
}

function commandResult(body, defaultStatusCode) {
  const statusCode = Number(body?.commandStatusCode || defaultStatusCode || 200);
  if (!body || typeof body !== 'object' || !Object.hasOwn(body, 'commandStatusCode')) {
    return { statusCode, body };
  }
  const publicBody = { ...body };
  delete publicBody.commandStatusCode;
  return { statusCode, body: publicBody };
}

async function runIdempotentCommand(request, response, options, work) {
  if (!directModeEnabled()) {
    return commandResult(await work(), options.statusCode);
  }
  const key = requestKey(request) || String(options.derivedKey || '').trim();
  const result = await executeIdempotent({
    key,
    tenantId: options.tenantId || '',
    scope: options.scope,
    request: options.requestBody || {},
    ttlDays: options.ttlDays || 7
  }, async (client) => {
    const body = await work(client);
    const command = commandResult(body, options.statusCode);
    return {
      statusCode: command.statusCode,
      body: command.body,
      resourceId: options.resourceId ? options.resourceId(body) : ''
    };
  });
  if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
  return result;
}

module.exports = {
  commandResult,
  requestKey,
  runIdempotentCommand
};
