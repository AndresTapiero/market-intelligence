import { describe, it, expect } from 'vitest';
import { hoyLocal, parseFechaLocal, fmtFecha, fmtFechaCorta } from '../js/dates.js';
import { dcaStatus } from '../js/portfolio-model.js';

describe('fechas de calendario', () => {
  it('hoyLocal usa el día local, no el UTC', () => {
    // 29-nov 03:41 UTC es 28-nov 22:41 en Colombia: el día local es el 28.
    const d = new Date(2026, 10, 28, 22, 41);
    expect(hoyLocal(d)).toBe('2026-11-28');
  });

  it('parseFechaLocal lee AAAA-MM-DD como medianoche local, sin retroceder un día', () => {
    const f = parseFechaLocal('2026-08-13');
    expect([f.getFullYear(), f.getMonth(), f.getDate(), f.getHours()]).toEqual([2026, 7, 13, 0]);
  });

  it('fmtFecha muestra el día guardado y tolera valores inválidos', () => {
    expect(fmtFecha('2026-08-13', { day: 'numeric', month: 'numeric' })).toBe('13/8');
    expect(fmtFecha(null)).toBe('');
    expect(fmtFecha('basura')).toBe('');
  });
});

describe('DCA y el día 1 del mes', () => {
  const compra = (fecha) => ({ ticker: 'BTC', inversion_monto: 50, numero_acciones: 1, precio_entrada: 50, fecha, fecha_venta: null });
  const hoy = new Date(2026, 10, 15);

  it('una compra fechada el día 1 cuenta en ese mes (antes se perdía)', () => {
    const [btc] = dcaStatus([compra('2026-11-01')], hoy);
    expect(btc.invertido).toBe(50);
    expect(btc.completo).toBe(true);
  });

  it('una compra del último día del mes anterior no cuenta', () => {
    const [btc] = dcaStatus([compra('2026-10-31')], hoy);
    expect(btc.invertido).toBe(0);
  });
});

describe('fmtFechaCorta', () => {
  const hoy = new Date(2026, 10, 28);
  it('sin año si es de este año', () => {
    expect(fmtFechaCorta('2026-11-27', hoy)).toBe('27 nov');
  });
  it('con año si es de otro', () => {
    expect(fmtFechaCorta('2025-01-28', hoy)).toBe('28 ene 2025');
  });
  it('lee AAAA-MM-DD como día local, sin retroceder', () => {
    expect(fmtFechaCorta('2026-10-01', hoy)).toBe('1 oct');
  });
  it('vacío si no es válida', () => {
    expect(fmtFechaCorta(null, hoy)).toBe('');
  });
});
