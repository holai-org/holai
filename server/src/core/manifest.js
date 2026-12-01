const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** Validates a plugin manifest. */
function validateManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') return { errors: ['manifest must be an object'] };
  if (typeof manifest.name !== 'string' || !/^[a-z][a-z0-9_]*$/i.test(manifest.name)) {
    errors.push('name is required (letters, digits, underscores)');
  }
  if (!SEMVER.test(manifest.version || '')) {
    errors.push('version must be semver (MAJOR.MINOR.PATCH)');
  }
  if (typeof manifest.description !== 'string' || !manifest.description.trim()) {
    errors.push('description is required (the LLM uses it to pick the tool)');
  }
  if (!manifest.parameters || manifest.parameters.type !== 'object') {
    errors.push('parameters must be a JSON schema object of type "object"');
  }
  const perms = manifest.permissions || {};
  if (!Array.isArray(perms.scopes)) errors.push('permissions.scopes must be an array of scope strings');
  if (perms.minRole && !['kid', 'guest', 'user', 'admin'].includes(perms.minRole)) {
    errors.push('permissions.minRole must be one of kid|guest|user|admin');
  }
  return { errors };
}

module.exports = { validateManifest };
