/**
 * Access model:
 *  - roles: kid < guest < user < admin ("role >= minRole" check for plugins)
 *  - scopes: "<domain>:<resource>:<action>" strings, wildcards allowed
 *    ("*" = everything, "devices:*" = all device scopes).
 */
const ROLE_LEVEL = { kid: 0, guest: 1, user: 2, admin: 3 };

// Static scope templates per role. Admin is a full wildcard.
// "user" covers every plugin that declares minRole: user — the template must
// stay in sync with the manifests (cameras/obsidian/ollama/orbit were once
// missing here, which made their tools 403 for every non-admin token).
const ROLE_SCOPES = {
  admin: ['*'],
  user: [
    'devices:*',
    'media:*',
    'data:history:read',
    'cameras:read',
    'obsidian:read',
    'obsidian:write',
    'ollama:read',
    'orbit:read',
    'orbit:write',
  ],
  guest: ['devices:lights:write', 'media:music:play'],
  kid: ['devices:lights:write', 'media:music:play'],
};

function isValidRole(role) {
  return Object.prototype.hasOwnProperty.call(ROLE_LEVEL, role);
}

function roleSatisfies(role, minRole) {
  if (!minRole) return true;
  const level = ROLE_LEVEL[role];
  const min = ROLE_LEVEL[minRole];
  if (level === undefined || min === undefined) return false;
  return level >= min;
}

function scopeMatches(granted, needed) {
  if (granted === '*') return true;
  const g = String(granted).split(':');
  const n = String(needed).split(':');
  for (let i = 0; i < g.length; i++) {
    if (g[i] === '*') return true; // wildcard covers the rest
    if (n[i] === undefined) return false;
    if (g[i] !== n[i]) return false;
  }
  return g.length === n.length;
}

function hasScope(userScopes, needed) {
  if (!needed) return true;
  return (userScopes || []).some((granted) => scopeMatches(granted, needed));
}

function hasAllScopes(userScopes, neededScopes = []) {
  return neededScopes.every((s) => hasScope(userScopes, s));
}

function effectiveScopes(role) {
  return [...(ROLE_SCOPES[role] || [])];
}

/** Scopes requested by a new plugin version that the old one did not cover. */
function diffScopes(oldScopes = [], newScopes = []) {
  return (newScopes || []).filter((s) => !(oldScopes || []).some((o) => scopeMatches(o, s)));
}

module.exports = {
  ROLE_LEVEL,
  ROLE_SCOPES,
  isValidRole,
  roleSatisfies,
  scopeMatches,
  hasScope,
  hasAllScopes,
  effectiveScopes,
  diffScopes,
};
