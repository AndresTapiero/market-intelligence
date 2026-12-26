import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scoreSalud, dcaStatus, ALLOCATION_TARGETS } from '../js/portfolio-model.js';
import { computeSnapshot } from '../analyze.js';

const ideal = Object.fromEntries(ALLOCATION_TARGETS.map(t => [t.key, t.target]));
const p = (pnlPct, allocation = ideal, market = 100) => ({ totals: { market, pnlPct }, allocation });
const compra = (ticker, monto, fecha) => ({ ticker, inversion_monto: monto, fecha, fecha_venta: null });
const dia = d => new Date(2026, 11, d, 12);

describe('scoreSalud', () => {
  it('10 con asignación ideal, sin pérdida y DCA al día', () => {
    const d = dcaStatus([compra('btc', 50, '2026-12-01'), compra('voo', 50, '2026-12-02')], dia(30));
    expect(scoreSalud(p(5), d, dia(30))).toMatchObject({ nota: 10, nivel: 'bueno' });
  });
  it('baja con la pérdida y con el desbalance', () => {
    expect(scoreSalud(p(-26)).nota).toBeCloseTo(7.8, 1);         // (4 + 1.44) / 7
    const soloAlt = { stock: 0, etf: 0, btc: 0, eth: 0, alt: 100 };
    expect(scoreSalud(p(-60, soloAlt))).toMatchObject({ nota: 0, nivel: 'bajo' });
  });
  it('un DCA que aún no toca no castiga; uno vencido sí', () => {
    const conBtc = [compra('btc', 50, '2026-12-01')];
    expect(scoreSalud(p(0), dcaStatus(conBtc, dia(15)), dia(15)).nota).toBe(10);
    expect(scoreSalud(p(0), dcaStatus(conBtc, dia(30)), dia(30)).nota).toBe(8.5);
  });
  it('sin posiciones no hay nota', () => {
    expect(scoreSalud(p(0, ideal, 0))).toBeNull();
  });
});

it('el reporte guarda el precio de las candidatas solo si es de hoy', () => {
  const s = computeSnapshot({}, { assets: { schd: { price: 31.2, change7d: '+1%', refreshed: true }, vti: { price: 300, refreshed: false } } }, 0);
  expect(s.watchPrices).toEqual({ schd: { price: 31.2, change7d: '+1%' } });
});

it('las pestañas no traen cifras escritas a mano (montos ni porcentajes)', () => {
  for (const t of ['resumen', 'activos', 'transacciones']) {
    const html = fs.readFileSync(path.join(import.meta.dirname, '..', 'tabs', t + '.html'), 'utf8')
      .replace(/<!--[\s\S]*?-->/g, m => (m.startsWith('<!--REPORT') || m.startsWith('<!--/REPORT') ? m : ''))
      .replace(/<!--REPORT:(\w+)-->[\s\S]*?<!--\/REPORT:\1-->/g, '');
    const textos = [...html.matchAll(/>([^<]+)</g)].map(m => m[1].trim());
    expect(textos.filter(x => /[$+-]\s?[\d,.]*[1-9][\d,.]*|[1-9]\d*%|\d\.\d/.test(x) && /[1-9]/.test(x))).toEqual([]);
  }
});
