const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

function pidIsRunning(pid) {
  const value = Number(pid);
  if (!Number.isInteger(value) || value <= 0) return false;
  try {
    process.kill(value, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

function currentLockPayload() {
  return {
    pid: process.pid,
    createdAt: new Date().toISOString(),
    execPath: process.execPath,
    argv: process.argv,
    cwd: process.cwd()
  };
}

function readProcessCommandLine(pid) {
  const value = Number(pid);
  if (!Number.isInteger(value) || value <= 0) return '';
  try {
    if (process.platform === 'win32') {
      return childProcess.execFileSync('powershell.exe', [
        '-NoProfile',
        '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId = ${value}").CommandLine`
      ], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 2000
      }).trim();
    }
    return childProcess.execFileSync('ps', ['-p', String(value), '-o', 'args='], {
      encoding: 'utf8',
      timeout: 2000
    }).trim();
  } catch (_) {
    return '';
  }
}

function normalizeCommand(value) {
  return String(value || '').replace(/\\/g, '/').toLowerCase();
}

function commandLineLooksLikeBackend(commandLine) {
  const normalized = normalizeCommand(commandLine);
  return normalized.includes('node')
    && (normalized.includes('src/server.js') || normalized.includes('/server.js'));
}

function lockBelongsToLiveBackend(lock) {
  if (!pidIsRunning(lock && lock.pid)) return false;
  const commandLine = readProcessCommandLine(lock.pid);
  if (commandLine) return commandLineLooksLikeBackend(commandLine);
  if (lock && lock.execPath && lock.argv) {
    return normalizeCommand(lock.execPath) === normalizeCommand(process.execPath)
      && normalizeCommand(lock.argv.join(' ')).includes('src/server.js');
  }
  return true;
}

function acquireRuntimeLock(lockFile) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  try {
    const fd = fs.openSync(lockFile, 'wx');
    fs.writeFileSync(fd, JSON.stringify(currentLockPayload(), null, 2));
    fs.closeSync(fd);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let existing = {};
    try {
      existing = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    } catch (_) {
      existing = {};
    }
    if (lockBelongsToLiveBackend(existing)) {
      const wrapped = new Error(`后端已经在运行（pid=${existing.pid}），为避免多个进程同时写入 SQLite，本次启动已停止。`);
      wrapped.code = 'RUNTIME_LOCKED';
      throw wrapped;
    }
    fs.unlinkSync(lockFile);
    return acquireRuntimeLock(lockFile);
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      const existing = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
      if (Number(existing.pid) === process.pid) fs.unlinkSync(lockFile);
    } catch (_) {
      // Best-effort cleanup only.
    }
  };

  process.once('exit', release);
  process.once('SIGINT', () => {
    release();
    process.exit(130);
  });
  process.once('SIGTERM', () => {
    release();
    process.exit(143);
  });

  return release;
}

module.exports = {
  acquireRuntimeLock
};
