const fs = require('node:fs');
const path = require('node:path');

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

function acquireRuntimeLock(lockFile) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  try {
    const fd = fs.openSync(lockFile, 'wx');
    fs.writeFileSync(fd, JSON.stringify({
      pid: process.pid,
      createdAt: new Date().toISOString()
    }, null, 2));
    fs.closeSync(fd);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let existing = {};
    try {
      existing = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    } catch (_) {
      existing = {};
    }
    if (pidIsRunning(existing.pid)) {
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
