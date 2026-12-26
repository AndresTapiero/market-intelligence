import { describe, it, expect } from 'vitest';
import { impactoCompra, cantidadPorMonto, efectoEnCash, categoriaDe } from '../js/portfolio-model.js';

const holdings = { btc: { qty: 1, costAvg: 100, type: 'crypto' }, voo: { qty: 3, costAvg: 100, type: 'etf' }, sol: { qty: 1, costAvg: 10, type: 'crypto' } };
const base = { holdings, prices: { btc: 100, voo: 100, sol: 0 }, cash: 120, journal: [], hoy: new Date(2026, 11, 26, 12) };
const compra = (key, monto, extra = {}) => impactoCompra({ ...base, ...extra, compra: { key, type: 'crypto', qty: monto / 100, price: 100, fee: 0, fecha: '2026-12-26', ...extra.compra } });

describe('impactoCompra', () => {
  it('avisa cuánto falta en vez de dejar el cash en cero', () => {
    expect(compra('btc', 670)).toMatchObject({ total: 670, falta: 550, cashDespues: -550 });
    expect(compra('btc', 50)).toMatchObject({ falta: 0, cashDespues: 70 });
  });
  it('mide la asignación antes y después, sin tocar las posiciones', () => {
    const r = compra('btc', 100);
    expect([r.asignacion.antes, r.asignacion.despues, r.asignacion.objetivo]).toEqual([25, 40, 25]);
    expect(holdings.btc.qty).toBe(1);
  });
  it('avisa si va contra el plan', () => {
    expect(compra('doge', 10).avisos[0]).toMatch(/altcoins nuevas/);
    expect(compra('sol', 10).avisos[0]).toMatch(/sin añadir/);
    const voo = [{ ticker: 'voo', fecha: '2026-12-02', inversion_monto: 50 }];
    expect(compra('voo', 10, { journal: voo }).avisos[0]).toMatch(/ETFs ya pesa 75%/);
    expect(compra('voo', 50).avisos).toEqual([]);   // es el DCA del mes
    expect(compra('btc', 10).avisos).toEqual([]);
  });
  it('distingue DCA completo, parcial, adicional y de otro mes', () => {
    const estado = (monto, journal = [], fecha = '2026-12-26') => compra('btc', monto, { journal, compra: { fecha } }).dca.estado;
    const hecho = [{ ticker: 'BTC', fecha: '2026-12-01', inversion_monto: 50 }];
    expect([estado(50), estado(20), estado(50, hecho), estado(50, [], '2026-11-20')]).toEqual(['completa', 'parcial', 'extra', 'otro-mes']);
    expect(compra('sol', 10).dca).toBeNull();
  });
});

it('cantidadPorMonto', () => {
  expect(cantidadPorMonto(50, 59300) * 59300).toBeCloseTo(50, 4);
  expect(cantidadPorMonto(50, 0)).toBe(0);
});
it('efectoEnCash: la compra resta con comisión, la venta suma el neto', () => {
  expect(efectoEnCash({ inversion_monto: '50.15', numero_acciones: 1 })).toBe(-50.15);
  expect(efectoEnCash({ fecha_venta: '2026-12-01', inversion_monto: 100, comision: 1 })).toBe(99);
  expect(efectoEnCash({ fecha_venta: '2026-12-01', inversion_monto: 100, monto_neto: 98 })).toBe(98);
});
it('categoriaDe', () => {
  expect([categoriaDe('BTC', 'crypto'), categoriaDe('sol', 'crypto'), categoriaDe('voo', 'etf')]).toEqual(['btc', 'alt', 'etf']);
});
