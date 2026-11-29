// "Blocca elemento": selettore visuale eseguito nella pagina. Restituisce un selettore CSS
// per l'elemento cliccato, oppure null se l'utente annulla (Esc o clic destro).
const PICKER_CODE = `(() => new Promise((resolve) => {
  if (window.__neonixPicker) { resolve(null); return; }
  window.__neonixPicker = true;
  const Z = 2147483647;
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;z-index:' + Z + ';pointer-events:none;border:2px solid #00f0ff;background:rgba(0,240,255,.14);'
    + 'box-shadow:0 0 0 1px rgba(0,0,0,.4),0 0 14px rgba(0,240,255,.55);border-radius:4px;transition:all 60ms ease-out;left:-9999px;top:-9999px';
  const tip = document.createElement('div');
  tip.style.cssText = 'position:fixed;z-index:' + Z + ';left:50%;top:14px;transform:translateX(-50%);pointer-events:none;'
    + 'background:#13131c;color:#ececf6;font:600 13px "Segoe UI",system-ui,sans-serif;padding:9px 16px;border-radius:12px;'
    + 'border:1px solid rgba(0,240,255,.6);box-shadow:0 10px 30px rgba(0,0,0,.5),0 0 14px rgba(0,240,255,.35)';
  tip.textContent = 'Neonix · clicca l\\u2019elemento da bloccare  —  Esc per annullare';
  const label = document.createElement('div');
  label.style.cssText = 'position:fixed;z-index:' + Z + ';pointer-events:none;background:#00f0ff;color:#06060a;'
    + 'font:600 11px "Segoe UI",system-ui,sans-serif;padding:2px 6px;border-radius:4px;left:-9999px;top:-9999px;max-width:60vw;overflow:hidden;white-space:nowrap;text-overflow:ellipsis';
  document.documentElement.append(box, tip, label);

  // Classi che sembrano generate automaticamente (cambiano a ogni visita): meglio evitarle.
  const stable = (c) => c && c.length < 40 && !/\\d{3,}|^[a-z]{0,2}\\d|[_-][a-z0-9]{6,}$|^css-|^sc-|^jsx-/i.test(c);
  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^\\w-]/g, '\\\\$&'));
  const part = (el) => {
    if (el.id && stable(el.id) && document.querySelectorAll('#' + esc(el.id)).length === 1) return '#' + esc(el.id);
    let s = el.tagName.toLowerCase();
    const cls = [...el.classList].filter(stable).slice(0, 3);
    if (cls.length) s += cls.map((c) => '.' + esc(c)).join('');
    return s;
  };
  const selectorFor = (target) => {
    const parts = [];
    let el = target;
    while (el && el.nodeType === 1 && el !== document.documentElement && el !== document.body && parts.length < 5) {
      const p = part(el);
      parts.unshift(p);
      const sel = parts.join(' > ');
      try { if (p.startsWith('#') || document.querySelectorAll(sel).length === 1) return sel; } catch (e) {}
      el = el.parentElement;
    }
    return parts.join(' > ');
  };

  let current = null;
  const move = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === box || el === tip || el === label || el === document.documentElement || el === document.body) return;
    current = el;
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    label.textContent = part(el);
    Object.assign(label.style, { left: Math.max(4, r.left) + 'px', top: Math.max(4, r.top - 22) + 'px' });
  };
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
  const finish = (value) => {
    removeEventListener('mousemove', move, true);
    removeEventListener('click', click, true);
    removeEventListener('mousedown', stop, true);
    removeEventListener('mouseup', stop, true);
    removeEventListener('contextmenu', cancel, true);
    removeEventListener('keydown', key, true);
    box.remove(); tip.remove(); label.remove();
    window.__neonixPicker = false;
    resolve(value);
  };
  const click = (e) => {
    stop(e);
    if (!current) { finish(null); return; }
    const sel = selectorFor(current);
    try { document.querySelector(sel); finish(sel); } catch (err) { finish(null); }
  };
  const cancel = (e) => { stop(e); finish(null); };
  const key = (e) => { if (e.key === 'Escape') { stop(e); finish(null); } };
  addEventListener('mousemove', move, true);
  addEventListener('click', click, true);
  addEventListener('mousedown', stop, true);
  addEventListener('mouseup', stop, true);
  addEventListener('contextmenu', cancel, true);
  addEventListener('keydown', key, true);
}))()`;

module.exports = { PICKER_CODE };
