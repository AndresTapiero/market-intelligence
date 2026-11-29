import { describe, it, expect } from 'vitest';
import { checkCoverage, ANALYSIS_SCHEMA } from '../analyze.js';
import { fetchPrices } from '../market-data.js';

const positions = {
  btc: { type: 'crypto' }, eth: { type: 'crypto' }, sol: { type: 'crypto' }, uni: { type: 'crypto' },
  voo: { type: 'etf' }, qqq: { type: 'etf' }, nvda: { type: 'stock' }, meta: { type: 'stock' },
};
const keys = Object.keys(positions);
const p = (...ks) => Object.fromEntries(ks.map(k => [k, { price: 10 }]));

describe('checkCoverage', () => {
  it('pasa con todo fresco', () => {
    expect(checkCoverage(keys, positions, p(...keys))).toBeNull();
  });

  it('Yahoo bloqueado: BTC llega pero las acciones no → aborta', () => {
    expect(checkCoverage(keys, positions, p('btc', 'eth', 'sol', 'uni'))).toMatch(/VOO, QQQ, NVDA/);
  });

  it('CoinGecko caído: sin cripto → aborta aunque las acciones lleguen', () => {
    expect(checkCoverage(keys, positions, p('voo', 'qqq', 'nvda', 'meta'))).toMatch(/BTC/);
  });

  it('accionables ok pero menos de la mitad de una clase → aborta', () => {
    expect(checkCoverage(keys, positions, p('btc', 'voo', 'qqq', 'nvda', 'meta'))).toMatch(/1\/4 precios de cripto/);
  });

  it('un precio 0 no cuenta como fresco', () => {
    expect(checkCoverage(keys, positions, { ...p(...keys), nvda: { price: 0 } })).toMatch(/NVDA/);
  });
});

describe('CoinGecko', () => {
  it('reintenta tras un 429 antes de rendirse', async () => {
    let llamadas = 0;
    const f = async () => {
      llamadas++;
      if (llamadas === 1) return { ok: false, status: 429 };
      return { ok: true, json: async () => [{ id: 'bitcoin', current_price: 80000 }] };
    };
    const out = await fetchPrices(['btc'], { btc: 'crypto' }, f);
    expect(out.btc.price).toBe(80000);
    expect(llamadas).toBe(2);
  });
});

// Structured outputs rechaza un objeto sin additionalProperties:false o con
// alguna propiedad fuera de `required` (ambos rechazos ya pasaron en 2026).
function revisarObjetos(schema, ruta = 'root', errores = []) {
  if (schema?.type === 'object') {
    if (schema.additionalProperties !== false) errores.push(`${ruta}: additionalProperties no es false`);
    const props = Object.keys(schema.properties ?? {}).sort();
    const req = [...(schema.required ?? [])].sort();
    if (JSON.stringify(props) !== JSON.stringify(req)) errores.push(`${ruta}: required ${req} ≠ properties ${props}`);
    for (const [k, v] of Object.entries(schema.properties ?? {})) revisarObjetos(v, `${ruta}.${k}`, errores);
  }
  if (schema?.type === 'array') revisarObjetos(schema.items, `${ruta}[]`, errores);
  return errores;
}

describe('ANALYSIS_SCHEMA', () => {
  it('cumple las reglas de structured outputs en todos los niveles', () => {
    expect(revisarObjetos(ANALYSIS_SCHEMA)).toEqual([]);
  });

  it('ya no pide precios ni macro numérica al modelo', () => {
    const s = JSON.stringify(ANALYSIS_SCHEMA);
    expect(s).not.toContain('"price"');
    expect(s).not.toContain('"usdcop"');
  });
});
