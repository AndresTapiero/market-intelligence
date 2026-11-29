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
