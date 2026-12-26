import { describe, it, expect } from 'vitest';
import { serieEvolucion, tramosResultado, marcasEje } from '../js/portfolio-model.js';

const rep = (report_date, s) => ({ report_date, portfolio_snapshot: s });

describe('serieEvolucion', () => {
  it('descuenta el cash: la distancia entre líneas es el P&L guardado', () => {
    const [p] = serieEvolucion([rep('2026-11-26', { total: 3160, cash: 120, costBase: 3640, pnl: -600 })]);
    expect(p).toMatchObject({ valor: 3040, invertido: 3640, hoy: false });
    expect(p.valor - p.invertido).toBe(-600);
  });
  it('sin costBase lo deduce del pnl; sin ninguno queda null, no cero', () => {
    const s = serieEvolucion([rep('2026-08-26', { total: 1000, cash: 100, pnl: -50 }), rep('2026-09-26', { total: 1000 })]);
    expect(s.map(p => p.invertido)).toEqual([950, null]);
  });
  it('ordena, ignora reportes rotos y el punto de hoy reemplaza al del mismo día', () => {
    const s = serieEvolucion([
      rep('2026-12-26', { total: 10, costBase: 9 }), rep('2026-10-26', { total: 8, costBase: 9 }),
      rep('2026-11-26', { total: 0 }), rep('mala', { total: 5 }), rep('2026-09-26', null),
    ], { fecha: '2026-12-26', valor: 11, invertido: 9 });
    expect(s.map(p => [p.fecha, p.valor, p.hoy])).toEqual([['2026-10-26', 8, false], ['2026-12-26', 11, true]]);
  });
});

describe('tramosResultado', () => {
  const p = (t, valor, invertido) => ({ t, valor, invertido });
  it('parte el área justo donde las líneas se cruzan', () => {
    const tr = tramosResultado([p(0, 110, 100), p(10, 90, 100)]);
    expect(tr.map(x => x.signo)).toEqual([1, -1]);
    expect(tr[0].puntos[1]).toEqual({ t: 5, valor: 100, invertido: 100 });
  });
  it('une tramos seguidos del mismo signo y salta los que no tienen invertido', () => {
    expect(tramosResultado([p(0, 9, 10), p(1, 8, 10), p(2, 7, 10)])).toHaveLength(1);
    expect(tramosResultado([p(0, 9, null), p(1, 8, 10)])).toEqual([]);
  });
});

it('marcasEje da valores redondos dentro del rango', () => {
  expect(marcasEje(2600, 3800, 4)).toEqual([3000, 3500]);
  expect(marcasEje(5, 5)).toEqual([]);
});
