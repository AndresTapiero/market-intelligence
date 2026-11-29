import { describe, it, expect } from 'vitest';
import { editBuyFields, buyRowToForm } from '../js/portfolio-model.js';

describe('editBuyFields', () => {
  it('calcula total y precio efectivo igual que recordBuy', () => {
    const { fields } = editBuyFields({ qty: 0.0402, price: 744.03, commission: 0, fecha: '2026-10-13' });
    expect(fields.numero_acciones).toBe(0.0402);
    expect(fields.inversion_monto).toBeCloseTo(29.9100, 3);
    expect(editBuyFields({ qty: 0.04, price: 622.5, commission: 0.09, fecha: '2026-10-13' }).fields.inversion_monto).toBe(24.99);
    expect(fields.precio_entrada).toBeCloseTo(744.03, 6);
    expect(fields.comision).toBeNull();
    expect(fields.fecha).toBe('2026-10-13');
  });

  it('con comisión, el precio guardado es el efectivo', () => {
    const { fields } = editBuyFields({ qty: 2, price: 100, commission: 1, fecha: '2026-11-03' });
    expect(fields.inversion_monto).toBe(201);
    expect(fields.precio_entrada).toBe(100.5);
    expect(fields.comision).toBe(1);
  });

  it('rechaza cantidad o precio inválidos, comisión negativa y fechas imposibles', () => {
    expect(editBuyFields({ qty: 0, price: 10, fecha: '2026-11-03' }).error).toMatch(/mayores que cero/);
    expect(editBuyFields({ qty: 1, price: NaN, fecha: '2026-11-03' }).error).toMatch(/mayores que cero/);
    expect(editBuyFields({ qty: 1, price: 1, commission: -1, fecha: '2026-11-03' }).error).toMatch(/negativa/);
    expect(editBuyFields({ qty: 1, price: 1, fecha: '2026-02-31' }).error).toMatch(/fecha/);
    expect(editBuyFields({ qty: 1, price: 1, fecha: '' }).error).toMatch(/fecha/);
  });
});

describe('buyRowToForm', () => {
  it('es la inversa de editBuyFields: abrir y guardar sin tocar no cambia nada', () => {
    const original = editBuyFields({ qty: 1.23, price: 24.4, commission: 0.5, fecha: '2026-11-03' }).fields;
    const form = buyRowToForm({ ...original, fecha: '2026-11-03' });
    expect(form).toMatchObject({ fecha: '2026-11-03', qty: 1.23, price: 24.4, commission: 0.5 });
    const otra = editBuyFields({ qty: form.qty, price: form.price, commission: form.commission, fecha: form.fecha }).fields;
    expect(otra.inversion_monto).toBeCloseTo(original.inversion_monto, 6);
  });

  it('sin comisión muestra el precio guardado, no uno derivado del monto redondeado', () => {
    const f = buyRowToForm({ numero_acciones: '0.0402', precio_entrada: '744.0300', inversion_monto: '29.91', comision: null, fecha: '2026-10-14' });
    expect(f.price).toBe(744.03);
  });

  it('una fila sin inversion_monto cae al precio de entrada', () => {
    expect(buyRowToForm({ numero_acciones: '2', precio_entrada: '50', fecha: '2026-01-05' }).price).toBe(50);
  });
});
