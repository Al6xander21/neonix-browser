// Archivio JSON minimale salvato nella cartella dati dell'app (userData).
const fs = require('fs');
const path = require('path');

class Store {
  constructor(dir, name, defaults) {
    this.file = path.join(dir, `${name}.json`);
    this.defaults = defaults;
    this.timer = null;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = Array.isArray(defaults) ? raw : { ...defaults, ...raw };
    } catch {
      this.data = structuredClone(defaults);
    }
  }

  get() {
    return this.data;
  }

  set(data) {
    this.data = data;
    this.save();
  }

  // Salvataggio ritardato per non scrivere su disco a ogni piccolo cambiamento.
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  }

  flush() {
    clearTimeout(this.timer);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('Salvataggio non riuscito', this.file, err);
    }
  }
}

module.exports = Store;
