if (!process.env.STORAGE_BACKEND) {
  process.env.STORAGE_BACKEND = 'sqlite';
}

const { ROLE_PERMISSIONS, hashPassword } = require('../rbac-service');
const { updateStore } = require('../store');

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function nowIso() {
  return new Date().toISOString();
}

async function main() {
  const tenantId = process.env.ADMIN_TENANT_ID || 'default';
  const accountId = process.env.ADMIN_ACCOUNT || 'owner';
  const password = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
  const displayName = process.env.ADMIN_DISPLAY_NAME || '企业管理员';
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
      const roleId = `${tenantId}:${roleName}`;
      if (!store.roles.some((role) => role.id === roleId)) {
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

    const ownerRoleId = `${tenantId}:tenant_owner`;
    if (!store.memberRoles.some((item) => item.memberId === member.id && item.roleId === ownerRoleId)) {
      store.memberRoles.push({
        id: createId('member_role'),
        tenantId,
        memberId: member.id,
        roleId: ownerRoleId,
        createdAt: nowIso()
      });
    }

    return {
      tenantId,
      accountId,
      displayName,
      role: 'tenant_owner'
    };
  });

  console.log(JSON.stringify({
    ok: true,
    ...result,
    login: {
      tenantId,
      accountId,
      password
    }
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
