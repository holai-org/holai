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
  if (manifest.events !== undefined) {
    // optional: the bus events the plugin publishes — the scenarios editor
    // prefills its "Event type" field from these declarations
    const okVal = (v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
    const okValuesFrom = (v) => v && typeof v === 'object' && !Array.isArray(v)
      && typeof v.tool === 'string' && v.tool.trim()
      && (v.args === undefined || (v.args && typeof v.args === 'object' && !Array.isArray(v.args)))
      && (v.list === undefined || typeof v.list === 'string')
      && (v.pick === undefined || typeof v.pick === 'string');
    const okType = (e) =>
      (typeof e === 'string' && e.trim()) ||
      (e && typeof e === 'object' && !Array.isArray(e)
        && typeof e.type === 'string' && e.type.trim()
        && (e.label === undefined || typeof e.label === 'string')
        && (e.fields === undefined || (Array.isArray(e.fields) && e.fields.every((f) =>
          (typeof f === 'string' && f.trim()) ||
          (f && typeof f === 'object' && !Array.isArray(f)
            && typeof f.path === 'string' && f.path.trim()
            && (f.label === undefined || typeof f.label === 'string')
            && (f.values === undefined || (Array.isArray(f.values) && f.values.every(okVal)))
            && (f.valuesFrom === undefined || okValuesFrom(f.valuesFrom)))))));
    if (!Array.isArray(manifest.events) || !manifest.events.every(okType)) {
      errors.push('events must be an array of "type" strings or {type, label?, fields?} objects (fields: "path" strings or {path, label?, values? or valuesFrom?: {tool, args?, list?, pick?}})');
    }
  }
  return { errors };
}

module.exports = { validateManifest };
