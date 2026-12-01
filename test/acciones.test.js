import { describe, it, expect } from 'vitest';
import { planDeAcciones, dcaStatus } from '../js/portfolio-model.js';

const acc = [
  { num: '01', text: 'Mantener el DCA mensual de 50 USD en BTC.' },
  { num: '02', text: 'Asignar los 50 USD mensuales de acciones a QQQ.' },
  { num: '03', text: 'No abrir posiciones nuevas en SCHD.' },
  { num: '04', text: 'Revisar GIGA solo como seguimiento.' },
];
const hoy = new Date(2026, 10, 15);
const compra = (t, m) => ({ ticker: t, inversion_monto: m, numero_acciones: 1, precio_entrada: m, fecha: '2026-11-05', fecha_venta: null });

describe('planDeAcciones', () => {
  it('clasifica y cruza el DCA con las compras del mes', () => {
    const p = planDeAcciones(acc, dcaStatus([compra('btc', 50)], hoy));
    const btc = p.find(a => a.num === '01');
    expect(btc.estado.completo).toBe(true);
    expect(p.find(a => a.num === '02').estado.completo).toBe(false);
    expect(p.find(a => a.num === '03').grupo).toBe('evitar');
    expect(p.find(a => a.num === '04').grupo).toBe('seguir');
  });
  it('las hechas van al final', () => {
    const p = planDeAcciones(acc, dcaStatus([compra('btc', 50)], hoy));
    expect(p[p.length - 1].num).toBe('01');
  });
  it('sin acciones devuelve lista vacía', () => {
    expect(planDeAcciones(undefined)).toEqual([]);
  });
});
