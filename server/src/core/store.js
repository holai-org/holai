const fs = require('fs');
const path = require('path');

/** Tiny JSON-file store with atomic writes (tmp file + rename). */
class JsonStore {
  constructor(file, defaults = {}) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!fs.existsSync(file)) this.persist(defaults);
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      this.data = defaults;
      this.persist(defaults);
    }
  }

  get(key, fallback) {
    const value = this.data[key];
    return value === undefined ? fallback : value;
  }

  set(key, value) {
    this.data[key] = value;
    this.persist();
    return value;
  }

  persist(data = this.data) {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { JsonStore };
