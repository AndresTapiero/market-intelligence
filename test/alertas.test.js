import { describe, it, expect } from 'vitest';
import { alertasDeCaidas } from '../js/portfolio-model.js';

const hoy = new Date(2026, 10, 30);
const base = { byAsset: [
  { key: 'btc', type: 'crypto', market: 100 }, { key: 'qqq', type: 'etf', market: 100 },
], total: 3000, totalAnterior: 3000, reportDate: '2026-11-26', hoy };

describe('alertasDeCaidas', () => {
  it('sin caídas ni datos viejos no alerta', () => {
    expect(alertasDeCaidas({ ...base, change: { btc: '-3%', qqq: '+1%' } })).toEqual([]);
  });
  it('umbrales distintos para cripto y acciones', () => {
    const a = alertasDeCaidas({ ...base, change: { btc: '-10%', qqq: '-10%' } });
    expect(a.map(x => x.clave)).toEqual(['qqq']);          // -10 en cripto no alerta
  });
  it('cripto -26% es fuerte y menciona el plan', () => {
    const [a] = alertasDeCaidas({ ...base, change: { btc: '-26%' } });
    expect(a.nivel).toBe('fuerte');
    expect(a.texto).toMatch(/no vender con pérdida/);
  });
  it('portafolio -12% vs mes anterior', () => {
    const a = alertasDeCaidas({ ...base, total: 2640, change: {} });
    expect(a[0]).toMatchObject({ clave: 'portafolio', nivel: 'aviso' });
  });
  it('reporte de hace más de 35 días avisa de datos viejos', () => {
    const a = alertasDeCaidas({ ...base, reportDate: '2026-10-01', change: {} });
    expect(a[0].clave).toBe('reporte');
  });
  it('ignora activos sin posición y cambios ilegibles', () => {
    expect(alertasDeCaidas({ byAsset: [{ key: 'x', type: 'crypto', market: 0 }], change: { x: '-50%' }, hoy })).toEqual([]);
    expect(alertasDeCaidas({ ...base, change: { btc: '—' } })).toEqual([]);
  });
});
