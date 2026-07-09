const apiConfig = require('../config/api');
const authService = require('./auth-service');
const backendHealthService = require('./backend-health-service');

let connectionPromise = null;
let lastConnection = null;

function now() {
  return Date.now();
}

function buildResult(patch) {
  return {
    ok: false,
    baseUrl: apiConfig.getBaseUrl(),
    checkedAt: now(),
    ...patch
  };
}

async function connect(options = {}) {
  if (apiConfig.isOfflineMode()) {
    lastConnection = buildResult({ offline: true });
    return lastConnection;
  }
  if (!options.force && lastConnection && lastConnection.ok && now() - lastConnection.checkedAt < 5000) {
    return lastConnection;
  }
  if (connectionPromise) return connectionPromise;
  connectionPromise = (async () => {
    let health = null;
    try {
      health = await backendHealthService.checkHealth();
      if (!health.ok) {
        lastConnection = buildResult({
          health,
          error: health.error || `HTTP_${health.statusCode || 'UNAVAILABLE'}`
        });
        return lastConnection;
      }
      const session = await authService.ensureSession(Boolean(options.forceLogin));
      lastConnection = buildResult({
        ok: true,
        baseUrl: health.baseUrl,
        health,
        session
      });
      return lastConnection;
    } catch (error) {
      lastConnection = buildResult({
        health,
        error: error && (error.message || error.originalMessage) || 'LOGIN_FAILED'
      });
      return lastConnection;
    } finally {
      connectionPromise = null;
    }
  })();
  return connectionPromise;
}

function clear() {
  lastConnection = null;
}

function markUnavailable(error) {
  lastConnection = buildResult({
    error: String(error && (error.errMsg || error.message) || 'BACKEND_UNAVAILABLE')
  });
}

module.exports = {
  clear,
  connect,
  markUnavailable
};
