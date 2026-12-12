// Archivio JSON minimale salvato nella cartella dati dell'app (userData).
const fs = require('fs');
const path = require('path');

const SAVE_DELAY = 1500; // raggruppa tanti piccoli cambiamenti in una sola scrittura

class Store {
  constructor(dir, name, defaults) {
    this.file = path.join(dir, `${name}.json`);
    this.defaults = defaults;
    this.timer = null;
    this.dirty = false;
    this.writing = false;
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

  // Scrittura ritardata e asincrona: non ferma mai la finestra. Il timer non riparte a ogni
  // modifica, così i dati arrivano su disco anche se cambiano di continuo.
  save() {
    this.dirty = true;
    if (!this.timer) this.timer = setTimeout(() => this.write(), SAVE_DELAY);
  }

  async write() {
    this.timer = null;
    if (this.writing) { this.save(); return; }
    if (!this.dirty) return;
    this.dirty = false;
    this.writing = true;
    const tmp = `${this.file}.tmp`;
    try {
      await fs.promises.writeFile(tmp, JSON.stringify(this.data));
      // Se nel frattempo l'app si sta chiudendo, flush() ha già scritto i dati più recenti.
      if (!this.closed) await fs.promises.rename(tmp, this.file);
    } catch (err) {
      console.error('Salvataggio non riuscito', this.file, err);
    } finally {
      this.writing = false;
    }
  }

  // Salvataggio immediato, alla chiusura.
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty && !this.writing) return;
    this.closed = true;
    this.dirty = false;
    try {
      const tmp = `${this.file}.fine.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('Salvataggio non riuscito', this.file, err);
    }
  }
}

module.exports = Store;
