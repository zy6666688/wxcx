if (!process.env.STORAGE_BACKEND) {
  process.env.STORAGE_BACKEND = 'sqlite';
}

const {
  PLATFORM_RELEASE_ROLE,
  PLATFORM_ONBOARDING_ROLE,
  PLATFORM_TENANT_ID,
  ROLE_PERMISSIONS,
  hashPassword
} = require('../rbac-service');
const { updateStore } = require('../store');

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function nowIso() {
  return new Date().toISOString();
}

async function main() {
  const production = process.env.NODE_ENV === 'production';
  const requiredProductionValue = (name) => {
    const value = String(process.env[name] || '').trim();
    if (production && !value) throw new Error(`生产环境必须显式配置 ${name}`);
    return value;
  };
  const tenantId = requiredProductionValue('ADMIN_TENANT_ID') || 'default';
  const accountId = requiredProductionValue('ADMIN_ACCOUNT') || 'owner';
  const password = requiredProductionValue('ADMIN_PASSWORD') || 'ChangeMe123!';
  const displayName = requiredProductionValue('ADMIN_DISPLAY_NAME') || '企业管理员';
  const roleName = requiredProductionValue('ADMIN_ROLE') || 'tenant_owner';
  if (!Object.prototype.hasOwnProperty.call(ROLE_PERMISSIONS, roleName)) {
    throw new Error(`ADMIN_ROLE 不支持: ${roleName}`);
  }
  if (production && ![PLATFORM_RELEASE_ROLE, PLATFORM_ONBOARDING_ROLE].includes(roleName)) {
    throw new Error('生产种子命令仅允许创建 platform_release_manager 或 platform_onboarding_reviewer');
  }
  if ([PLATFORM_RELEASE_ROLE, PLATFORM_ONBOARDING_ROLE].includes(roleName) && tenantId !== PLATFORM_TENANT_ID) {
    throw new Error(`ADMIN_ROLE=${roleName} 只能用于 ADMIN_TENANT_ID=${PLATFORM_TENANT_ID}`);
  }
  const passwordHash = await hashPassword(password);

  const result = await updateStore((store) => {
    store.tenants = store.tenants || {};
    store.tenantMembers = store.tenantMembers || [];
    store.roles = store.roles || [];
    store.memberRoles = store.memberRoles || [];

    if (!store.tenants[tenantId]) {
      store.tenants[tenantId] = {
        id: tenantId,
        name: tenantId === 'default' ? '默认租户' : tenantId,
        status: 'active',
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
    }

    Object.entries(ROLE_PERMISSIONS).forEach(([roleName, permissions]) => {
      if ([PLATFORM_RELEASE_ROLE, PLATFORM_ONBOARDING_ROLE].includes(roleName) && tenantId !== PLATFORM_TENANT_ID) return;
      const roleId = `${tenantId}:${roleName}`;
      const existingRole = store.roles.find((role) => role.id === roleId);
      if (existingRole) {
        existingRole.permissions = permissions;
        existingRole.updatedAt = nowIso();
      } else {
        store.roles.push({
          id: roleId,
          tenantId,
          name: roleName,
          permissions,
          createdAt: nowIso(),
          updatedAt: nowIso()
        });
      }
    });

    let member = store.tenantMembers.find((item) => (
      item.tenantId === tenantId && item.accountId === accountId
    ));
    if (!member) {
      member = {
        id: createId('member'),
        tenantId,
        accountId,
        displayName,
        status: 'active',
        passwordHash,
        passwordUpdatedAt: nowIso(),
        createdBy: 'seed',
        updatedBy: 'seed',
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
      store.tenantMembers.push(member);
    } else {
      member.displayName = displayName;
      member.status = 'active';
      member.passwordHash = passwordHash;
      member.passwordUpdatedAt = nowIso();
      member.updatedBy = 'seed';
      member.updatedAt = nowIso();
    }

    const roleId = `${tenantId}:${roleName}`;
    store.memberRoles = store.memberRoles.filter((item) => item.memberId !== member.id);
    store.memberRoles.push({
      id: createId('member_role'),
      tenantId,
      memberId: member.id,
      roleId,
      createdAt: nowIso()
    });

    return {
      tenantId,
      accountId,
      displayName,
      role: roleName
    };
  });

  console.log(JSON.stringify({
    ok: true,
    ...result,
    login: {
      tenantId,
      accountId
    }
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
