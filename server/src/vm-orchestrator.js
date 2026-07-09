const fs = require('node:fs');
const { execFile } = require('node:child_process');
const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { assertRealIssuanceAllowed } = require('./product-mode');

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function vmName(index) {
  return `invoice-vm-${String(index + 1).padStart(3, '0')}`;
}

function vmVisible(identity = {}, vm = {}) {
  return identity.allTenants === true || Boolean(vm.tenantId && vm.tenantId === identity.tenantId);
}

function vmNotFound() {
  return Object.assign(new Error('VM not found'), { statusCode: 404 });
}

function ps(command) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
      windowsHide: true,
      timeout: 30000
    }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
        error: error && error.message || ''
      });
    });
  });
}

async function inspectVmEnvironment() {
  if (['mock', 'local', 'agent'].includes(config.vmProvider)) {
    return {
      ok: true,
      provider: config.vmProvider,
      errors: [],
      warnings: config.vmProvider === 'mock'
        ? []
        : [config.vmProvider === 'agent' ? '使用已有 Windows VM Agent 接入，不创建 Hyper-V VM 池' : '本轮使用本机 Agent 预检，不创建 Hyper-V VM 池']
    };
  }
  const command = 'Get-Command Get-VM,New-VM,Start-VM,Checkpoint-VM,Restore-VMSnapshot -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name';
  const tools = await ps(command);
  const names = tools.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const required = ['Get-VM', 'New-VM', 'Start-VM', 'Checkpoint-VM', 'Restore-VMSnapshot'];
  const missing = required.filter((name) => !names.includes(name));
  const errors = [];
  const warnings = [];
  if (missing.length) errors.push(`Hyper-V 管理模块不可用：缺少 ${missing.join(', ')}`);
  if (!config.vmBaseVhdPath) errors.push('VM_BASE_VHD_PATH 未配置');
  if (config.vmBaseVhdPath && !fs.existsSync(config.vmBaseVhdPath)) errors.push(`VM_BASE_VHD_PATH 不存在：${config.vmBaseVhdPath}`);
  if (!config.vmSwitchName) warnings.push('VM_SWITCH_NAME 未配置，New-VM 会使用 Hyper-V 默认行为或失败');
  if (!config.vmProvisionEnabled) warnings.push('VM_PROVISION_ENABLED 未开启，provision 只返回计划，不会创建真实 VM');
  return {
    ok: errors.length === 0,
    provider: config.vmProvider,
    commands: names,
    errors,
    warnings,
    settings: {
      baseVhdPath: config.vmBaseVhdPath,
      switchName: config.vmSwitchName,
      poolSize: config.vmPoolSize,
      memoryMb: config.vmMemoryMb,
      checkpointName: config.vmCheckpointName,
      provisionEnabled: config.vmProvisionEnabled
    }
  };
}

function mergeVmAgents(vmPool, agents, identity) {
  return vmPool.map((vm) => {
    const agent = agents.find((item) => item.vmId === vm.id || item.vmId === vm.name || item.id === vm.agentId);
    return {
      ...vm,
      agentId: agent && agent.id || (identity.allTenants ? vm.agentId || '' : ''),
      agentStatus: agent && agent.status || 'offline',
      currentJobId: agent && agent.currentJobId || '',
      lastSeenAt: agent && agent.lastSeenAt || ''
    };
  });
}

async function listVmPool(identity = {}) {
  const [store, environment] = await Promise.all([readBusinessState(), inspectVmEnvironment()]);
  const agents = (store.vmAgents || []).filter((agent) => vmVisible(identity, agent));
  return {
    environment: identity.allTenants ? environment : { ok: environment.ok, provider: environment.provider },
    vms: mergeVmAgents((store.vmPool || []).filter((vm) => vmVisible(identity, vm)), agents, identity)
  };
}

async function provisionVmPool(identity = {}, input = {}) {
  assertRealIssuanceAllowed();
  if (!identity.allTenants) {
    throw Object.assign(new Error('Only platform operators can provision the global VM pool'), {
      statusCode: 403,
      code: 'PLATFORM_SCOPE_REQUIRED'
    });
  }
  const size = Math.max(1, Math.min(Number(input.size || config.vmPoolSize), 20));
  const environment = await inspectVmEnvironment();
  if (!['mock', 'local', 'agent'].includes(config.vmProvider) && (!environment.ok || !config.vmProvisionEnabled)) {
    const planned = Array.from({ length: size }, (_, index) => ({
      id: vmName(index),
      name: vmName(index),
      status: 'planned',
      memoryMb: config.vmMemoryMb
    }));
    return { dryRun: true, environment, vms: planned };
  }
  const vms = await updateBusinessState((store) => {
    store.vmPool = store.vmPool || [];
    for (let index = 0; index < size; index += 1) {
      const name = vmName(index);
      let vm = store.vmPool.find((item) => item.id === name);
      if (!vm) {
        vm = {
          id: name,
          name,
          provider: config.vmProvider,
          status: 'idle',
          agentId: name,
          memoryMb: config.vmMemoryMb,
          baseVhdPath: config.vmBaseVhdPath,
          checkpointName: config.vmCheckpointName,
          createdAt: nowIso(),
          updatedAt: nowIso()
        };
        store.vmPool.push(vm);
      }
      vm.status = vm.status === 'busy' ? vm.status : 'idle';
      vm.updatedAt = nowIso();
    }
    return store.vmPool.slice(0, size);
  });
  // ponytail: real Hyper-V creation is gated behind VM_PROVISION_ENABLED; mock provider covers tests.
  if (!['mock', 'local', 'agent'].includes(config.vmProvider)) {
    for (const vm of vms) {
      const switchArg = config.vmSwitchName ? ` -SwitchName "${config.vmSwitchName.replace(/"/g, '""')}"` : '';
      await ps(`if (-not (Get-VM -Name "${vm.name}" -ErrorAction SilentlyContinue)) { New-VM -Name "${vm.name}" -MemoryStartupBytes ${config.vmMemoryMb}MB -VHDPath "${config.vmBaseVhdPath.replace(/"/g, '""')}"${switchArg} | Out-Null }`);
    }
  }
  return { dryRun: false, environment, vms };
}

async function updateVmStatus(identity, vmId, status) {
  return updateBusinessState((store) => {
    store.vmPool = store.vmPool || [];
    let vm = store.vmPool.find((item) => item.id === vmId || item.name === vmId);
    if ((vm && !vmVisible(identity, vm)) || (!vm && !identity.allTenants)) throw vmNotFound();
    if (!vm) {
      vm = { id: vmId, name: vmId, provider: config.vmProvider, agentId: vmId, createdAt: nowIso() };
      store.vmPool.push(vm);
    }
    vm.status = status;
    vm.updatedAt = nowIso();
    return vm;
  });
}

async function requireVmAccess(identity, vmId) {
  if (identity.allTenants) return;
  const store = await readBusinessState();
  const vm = (store.vmPool || []).find((item) => item.id === vmId || item.name === vmId);
  if (!vm || !vmVisible(identity, vm)) throw vmNotFound();
}

async function startVm(identity = {}, vmId) {
  assertRealIssuanceAllowed();
  const id = cleanText(vmId, 120);
  if (!id) throw Object.assign(new Error('vmId 不能为空'), { statusCode: 400 });
  await requireVmAccess(identity, id);
  if (!['mock', 'local', 'agent'].includes(config.vmProvider)) {
    const environment = await inspectVmEnvironment();
    if (!environment.ok) throw Object.assign(new Error(environment.errors.join('；')), { statusCode: 409, code: 'VM_ENVIRONMENT_NOT_READY' });
    const result = await ps(`Start-VM -Name "${id.replace(/"/g, '""')}"`);
    if (!result.ok) throw Object.assign(new Error(result.stderr || result.error || 'VM 启动失败'), { statusCode: 502, code: 'VM_START_FAILED' });
  }
  return { vm: await updateVmStatus(identity, id, 'idle') };
}

async function resetVm(identity = {}, vmId) {
  assertRealIssuanceAllowed();
  const id = cleanText(vmId, 120);
  if (!id) throw Object.assign(new Error('vmId 不能为空'), { statusCode: 400 });
  await requireVmAccess(identity, id);
  if (!['mock', 'local', 'agent'].includes(config.vmProvider)) {
    const environment = await inspectVmEnvironment();
    if (!environment.ok) throw Object.assign(new Error(environment.errors.join('；')), { statusCode: 409, code: 'VM_ENVIRONMENT_NOT_READY' });
    const checkpoint = config.vmCheckpointName.replace(/"/g, '""');
    const result = await ps(`Restore-VMSnapshot -VMName "${id.replace(/"/g, '""')}" -Name "${checkpoint}" -Confirm:$false`);
    if (!result.ok) throw Object.assign(new Error(result.stderr || result.error || 'VM 回滚失败'), { statusCode: 502, code: 'VM_RESET_FAILED' });
  }
  return { vm: await updateVmStatus(identity, id, 'idle') };
}

module.exports = {
  inspectVmEnvironment,
  listVmPool,
  provisionVmPool,
  resetVm,
  startVm
};
