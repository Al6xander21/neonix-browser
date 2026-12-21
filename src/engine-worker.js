// Processo separato (utilityProcess) che costruisce il motore adblock dalle liste già
// scaricate dal processo principale. L'analisi di decine di MB di regole richiede molto
// tempo: farla qui evita che la finestra di Neonix si blocchi.
// (Il download resta nel processo principale: qui il client di rete va in crash con molte
// connessioni insieme.)
const { FiltersEngine } = require('@ghostery/adblocker');

const CONFIG = { enableCompression: true, loadNetworkFilters: true, loadCosmeticFilters: true };

// Domini delle regole "$popup" (il motore le ignora: le usa Neonix per il blocco popup).
function popupHostsFrom(texts) {
  const hosts = new Set();
  for (const text of texts) {
    for (const line of text.split('\n')) {
      const m = /^\|\|([a-z0-9.-]+\.[a-z]{2,})\^?\$([^#\s]+)$/i.exec(line.trim());
      if (!m) continue;
      const opts = m[2].split(',');
      if (opts.includes('popup') && !opts.some((o) => o.startsWith('domain=') || o.startsWith('~') || o === 'badfilter')) {
        hosts.add(m[1].toLowerCase());
      }
    }
  }
  return [...hosts];
}

// Siti interi da non aprire: regole "||sito^" senza percorso, valide su qualsiasi pagina, delle
// liste su pubblicità, popup e truffe. Le eccezioni "@@||sito^" li tolgono.
const PAGE_OK = new Set(['third-party', '3p', 'popup', 'all', 'document', 'doc', 'important']);
function badHostsFrom(texts, strict) {
  const bad = new Set();
  const ok = new Set();
  texts.forEach((text, i) => {
    if (!strict[i]) return;
    for (const raw of text.split('\n')) {
      const m = /^(@@)?\|\|([a-z0-9.-]+\.[a-z]{2,})\^(?:\$([^#\s]+))?$/i.exec(raw.trim());
      if (!m) continue;
      const host = m[2].toLowerCase();
      if (m[1]) { ok.add(host); continue; }
      const opts = m[3] ? m[3].split(',') : [];
      if (opts.every((o) => PAGE_OK.has(o))) bad.add(host);
    }
  });
  for (const h of ok) bad.delete(h);
  return [...bad];
}

process.parentPort.on('message', (event) => {
  const { texts, strict = [], resources } = event.data;
  try {
    const engine = FiltersEngine.parse(texts.join('\n'), CONFIG);
    if (resources) {
      try { engine.updateResources(resources, String(resources.length)); } catch { /* ignora */ }
    }
    process.parentPort.postMessage({ ok: true, engine: engine.serialize(), hosts: { popup: popupHostsFrom(texts), bad: badHostsFrom(texts, strict) } });
  } catch (err) {
    process.parentPort.postMessage({ ok: false, error: String((err && err.message) || err) });
  }
});
