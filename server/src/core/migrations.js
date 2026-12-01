const fs = require('fs');
const path = require('path');

const MIGRATION_RE = /^(\d+)_.+\.js$/;

function stateFileFor(pluginDir) {
  return path.join(pluginDir, '.plugin-state.json');
}

function readState(pluginDir) {
  const file = stateFileFor(pluginDir);
  if (!fs.existsSync(file)) return { appliedMigrations: [], state: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { appliedMigrations: parsed.appliedMigrations || [], state: parsed.state || {} };
  } catch {
    return { appliedMigrations: [], state: {} };
  }
}

function writeState(pluginDir, appliedMigrations, state) {
  fs.writeFileSync(
    stateFileFor(pluginDir),
    JSON.stringify({ appliedMigrations, state, updatedAt: new Date().toISOString() }, null, 2)
  );
}

/** Applied + pending migrations of a plugin directory. */
function listPluginMigrations(pluginDir) {
  const migrationsDir = path.join(pluginDir, 'migrations');
  if (!fs.existsSync(migrationsDir)) return [];
  const { appliedMigrations } = readState(pluginDir);
  return fs
    .readdirSync(migrationsDir)
    .filter((f) => MIGRATION_RE.test(f))
    .sort()
    .map((file) => ({ file, applied: appliedMigrations.includes(file) }));
}

/**
 * Runs pending migrations in order. On failure the `down()` step of every
 * migration applied in this run is executed in reverse and an error is thrown
 * — the caller keeps the previous plugin version active.
 */
async function runPendingMigrations(pluginDir, logger = console) {
  const migrationsDir = path.join(pluginDir, 'migrations');
  if (!fs.existsSync(migrationsDir)) return { applied: [], state: readState(pluginDir).state };

  let { appliedMigrations, state } = readState(pluginDir);
  const files = fs.readdirSync(migrationsDir).filter((f) => MIGRATION_RE.test(f)).sort();
  const executedNow = [];
  try {
    for (const file of files) {
      if (appliedMigrations.includes(file)) continue;
      const full = path.join(migrationsDir, file);
      delete require.cache[require.resolve(full)];
      const mod = require(full);
      logger.log(`[migrations] applying ${path.basename(pluginDir)}/${file}`);
      if (typeof mod.up === 'function') state = (await mod.up({ ...state })) || state;
      appliedMigrations.push(file);
      executedNow.push({ file, mod });
      writeState(pluginDir, appliedMigrations, state);
    }
  } catch (err) {
    for (const { mod } of [...executedNow].reverse()) {
      if (typeof mod.down === 'function') {
        try { state = (await mod.down({ ...state })) || state; } catch { /* best effort */ }
      }
    }
    const rolledBack = new Set(executedNow.map((e) => e.file));
    writeState(pluginDir, appliedMigrations.filter((f) => !rolledBack.has(f)), state);
    throw new Error(`plugin migration failed: ${err.message}`);
  }
  return { applied: executedNow.map((e) => e.file), state };
}

module.exports = { listPluginMigrations, runPendingMigrations };
