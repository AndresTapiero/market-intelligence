import { describe, it, expect } from 'vitest';
import { checkTradePrice } from '../js/portfolio-model.js';

describe('checkTradePrice', () => {
  it('el caso real: META 744 acciones a $0.0402 se reconoce como invertido', () => {
    const r = checkTradePrice({ price: 0.0402, qty: 744, refPrice: 625.58, type: 'stock' });
    expect(r.tipo).toBe('invertido');
    expect(r.mensaje).toMatch(/invertidos/);
  });

  it('un precio normal no avisa', () => {
    expect(checkTradePrice({ price: 744.03, qty: 0.0402, refPrice: 625.58, type: 'stock' })).toBeNull();
    expect(checkTradePrice({ price: 640, qty: 0.08, refPrice: 625.58, type: 'stock' })).toBeNull();
  });

  it('un precio muy lejano (sin intercambio) avisa con el porcentaje', () => {
    const r = checkTradePrice({ price: 62.5, qty: 3, refPrice: 625, type: 'etf' });
    expect(r.tipo).toBe('lejos');
    expect(r.mensaje).toMatch(/90% por debajo/);
  });

  it('cripto tolera más movimiento que una acción', () => {
    expect(checkTradePrice({ price: 1.5, qty: 10, refPrice: 1, type: 'crypto' })).toBeNull();
    expect(checkTradePrice({ price: 1.5, qty: 10, refPrice: 1, type: 'stock' })).not.toBeNull();
  });

  it('sin precio de referencia o precio inválido no opina', () => {
    expect(checkTradePrice({ price: 50, qty: 1, refPrice: 0, type: 'stock' })).toBeNull();
    expect(checkTradePrice({ price: 50, qty: 1, refPrice: NaN, type: 'stock' })).toBeNull();
    expect(checkTradePrice({ price: 0, qty: 1, refPrice: 100, type: 'stock' })).toBeNull();
  });

  it('una cantidad grande con precio normal de cripto barata no es un falso positivo', () => {
    expect(checkTradePrice({ price: 0.0013, qty: 873, refPrice: 0.00132, type: 'crypto' })).toBeNull();
  });
});

describe('punto de miles', () => {
  it('59.33 con BTC a ~59,300 se reconoce como 59,330 mal leído y sugiere el corregido', () => {
    const r = checkTradePrice({ price: 59.33, qty: 0.002533, refPrice: 59297, type: 'crypto' });
    expect(r.tipo).toBe('miles');
    expect(r.sugerido).toBeCloseTo(59330, 6);
    expect(r.mensaje).toMatch(/punto de miles/);
  });

  it('un precio lejano que no es múltiplo de 1000 sigue siendo "lejos"', () => {
    expect(checkTradePrice({ price: 120, qty: 1, refPrice: 59297, type: 'crypto' }).tipo).toBe('lejos');
  });
});

import { comprasSospechosas } from '../js/portfolio-model.js';

describe('comprasSospechosas', () => {
  const precios = { btc: 59300, iren: 13.6, meta: 629 };
  const precioDe = t => precios[t];
  const f = (o) => ({ id: 'u-' + o.ticker + o.precio_entrada, fecha: '2026-11-28', ...o });

  it('marca el BTC a $59.33 y sugiere el corregido', () => {
    const r = comprasSospechosas([f({ ticker: 'BTC', precio_entrada: '59.33', numero_acciones: '0.002533' })], precioDe);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ ticker: 'BTC', motivo: 'miles' });
    expect(r[0].sugerido).toBeCloseTo(59330, 6);
  });

  it('marca el META de 744 acciones a $0.0402 como invertido', () => {
    const r = comprasSospechosas([f({ ticker: 'META', precio_entrada: '0.0402', numero_acciones: '744' })], precioDe);
    expect(r[0].motivo).toBe('invertido');
  });

  it('NO marca una compra legítima muy por encima del precio de hoy (IREN a $46 vs $13.6)', () => {
    expect(comprasSospechosas([f({ ticker: 'IREN', precio_entrada: '46.18', numero_acciones: '1.02' })], precioDe)).toEqual([]);
    expect(comprasSospechosas([f({ ticker: 'BTC', precio_entrada: '85319', numero_acciones: '0.016' })], precioDe)).toEqual([]);
  });

  it('un activo sin precio de referencia no se juzga', () => {
    expect(comprasSospechosas([f({ ticker: 'XYZ', precio_entrada: '0.01', numero_acciones: '5' })], precioDe)).toEqual([]);
  });
});
