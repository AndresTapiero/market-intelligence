import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const raiz = path.join(import.meta.dirname, '..');
const leer = f => fs.readFileSync(path.join(raiz, f), 'utf8');

// motion.js es un script clásico: se ejecuta con un window/document mínimos.
function cargar({ reducir = false } = {}) {
  const oyentes = {}, cuadros = [], clases = new Set();
  const els = {};
  const document = {
    body: { classList: { toggle: (c, v) => (v ? clases.add(c) : clases.delete(c)), contains: c => clases.has(c) } },
    addEventListener: (t, f) => { oyentes[t] = f; },
    getElementById: id => els[id] ?? null, querySelector: () => null,
  };
  const window = { matchMedia: () => ({ matches: reducir }), switchTab() {} };
  new Function('window', 'document', 'requestAnimationFrame', 'setTimeout', leer('js/motion.js'))(
    window, document, f => cuadros.push(f), () => 0);
  oyentes.DOMContentLoaded();
  const correr = t => cuadros.splice(0).forEach(f => f(t));
  return { els, cuadros, correr, sync: () => oyentes['portfolio-synced'](), partir: window._motion.partir };
}

describe('cifras animadas', () => {
  it('terminan en el texto exacto que escribió la app', () => {
    const m = cargar();
    m.els.resumePnl = { textContent: '-$1,157.30' };
    m.sync(); m.correr(0); m.correr(200);
    expect(m.els.resumePnl.textContent).not.toBe('-$1,157.30');
    expect(m.els.resumePnl.textContent).toMatch(/^-\$[\d,]+\.\d\d$/);
    m.correr(700);
    expect(m.els.resumePnl.textContent).toBe('-$1,157.30');
    expect(m.cuadros).toHaveLength(0);
  });
  it('no pisan un valor nuevo que llega a mitad de camino', () => {
    const m = cargar();
    m.els.resumeTotal = { textContent: '$2,852' };
    m.sync(); m.correr(0); m.correr(100);
    m.els.resumeTotal.textContent = '$3,000';
    m.correr(200);
    expect(m.els.resumeTotal.textContent).toBe('$3,000');
    expect(m.cuadros).toHaveLength(0);
  });
  it('no se repiten si el valor no cambió, ni cruzan de ganancia a pérdida', () => {
    const m = cargar();
    m.els.resumePnl = { textContent: '+$10' };
    m.sync(); m.correr(0); m.correr(700);
    m.sync(); expect(m.cuadros).toHaveLength(0);
    m.els.resumePnl.textContent = '-$10';
    m.sync(); expect(m.cuadros).toHaveLength(0);
  });
  it('con "reducir movimiento" no animan nada; un texto sin número tampoco', () => {
    const r = cargar({ reducir: true });
    r.els.resumeTotal = { textContent: '$2,852' };
    r.sync(); expect(r.cuadros).toHaveLength(0);
    expect(r.partir('$—')).toBeNull();
  });
});

describe('iconos', () => {
  const png = f => { const b = fs.readFileSync(path.join(raiz, f)); return { w: b.readUInt32BE(16), alfa: b[25] === 6 }; };
  it('tamaños del manifest y esquinas: iPhone y Android recortan, deben ser opacos', () => {
    expect(png('icons/icon-192.png').w).toBe(192);
    expect(png('icons/icon-512.png')).toEqual({ w: 512, alfa: true });
    expect(png('icons/icon-maskable-512.png')).toEqual({ w: 512, alfa: false });
    expect(png('icons/apple-touch-icon.png')).toEqual({ w: 180, alfa: false });
  });
});
