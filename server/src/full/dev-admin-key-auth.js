'use strict';

function matchesAdminLogin(input, config) {
  const supplied = String(input.adminKey || '').trim();
  if (!config.adminKey || ['production', 'staging'].includes(config.nodeEnv)) return false;
  return supplied === config.adminKey || (!supplied && input.password === config.adminKey);
}

function issuerIdentity(request, _url, config) {
  const supplied = String(request.headers['x-admin-key'] || '').trim();
  if (!supplied || !config.adminKey || ['production', 'staging'].includes(config.nodeEnv)) return null;
  if (supplied !== config.adminKey) return null;
  return {
    accountId: 'admin-key',
    tenantId: '',
    memberId: '',
    displayName: '本地管理员',
    permissions: ['*'],
    allTenants: true,
    authType: 'admin_key'
  };
}

async function login(input, deps) {
  const {
    cleanText,
    createAdminSessionInStore,
    createId,
    ensureDefaults,
    nowIso,
    updateBusinessState
  } = deps;
  const tenantId = cleanText(input.tenantId || 'default', 80) || 'default';
  const accountId = cleanText(input.accountId || 'admin', 120) || 'admin';
  const displayName = cleanText(input.displayName || '系统管理员', 120) || '系统管理员';
  return updateBusinessState((store) => {
    ensureDefaults(store, tenantId);
    let member = store.tenantMembers.find(
      (item) => item.tenantId === tenantId && item.accountId === accountId
    );
    if (!member) {
      member = {
        id: createId('member'),
        tenantId,
        accountId,
        displayName,
        status: 'active',
        passwordHash: '',
        passwordUpdatedAt: '',
        createdBy: accountId,
        updatedBy: accountId,
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
      store.tenantMembers.push(member);
      store.memberRoles.push({
        id: createId('member_role'),
        tenantId,
        memberId: member.id,
        roleId: `${tenantId}:tenant_owner`,
        createdAt: nowIso()
      });
    }
    return { ...createAdminSessionInStore(store, member, { tenantId }), demoAuth: true };
  });
}

module.exports = { issuerIdentity, login, matchesAdminLogin };
