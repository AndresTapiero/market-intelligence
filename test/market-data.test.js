import { describe, it, expect } from 'vitest';
import {
  parseCoinGeckoMarkets, parseYahooChart, parseTrm, parseFearGreed,
  fetchPrices, fetchMacro,
} from '../market-data.js';

const yahoo = (price, closes) => ({
  chart: { result: [{ meta: { regularMarketPrice: price }, indicators: { quote: [{ close: closes }] } }] },
});

describe('parsers', () => {
  it('CoinGecko: precio y 7d, descarta 0 e ids desconocidos', () => {
    const out = parseCoinGeckoMarkets([
      { id: 'bitcoin', current_price: 80473, price_change_percentage_7d_in_currency: -2.34 },
      { id: 'ethereum', current_price: 0 },
      { id: 'otro', current_price: 5 },
    ], { bitcoin: 'btc', ethereum: 'eth' });
    expect(out).toEqual({ btc: { price: 80473, change7d: '-2.3%', source: 'coingecko' } });
  });

  it('Yahoo: precio actual y variación contra el primer cierre válido', () => {
    expect(parseYahooChart(yahoo(110, [null, 100, 105]))).toEqual({ price: 110, change7d: '+10.0%', source: 'yahoo' });
    expect(parseYahooChart(yahoo(0, [100]))).toBeNull();
    expect(parseYahooChart({ chart: { result: null, error: { code: 'Not Found' } } })).toBeNull();
  });

  it('TRM y Fear & Greed', () => {
    expect(parseTrm([{ valor: '3157.94' }])).toBe(3157.94);
    expect(parseTrm([])).toBeNull();
    expect(parseFearGreed({ data: [{ value: '27', value_classification: 'Fear' }] })).toEqual({ fearGreed: 27, fearGreedLabel: 'Miedo' });
  });
});

// fetch falso: responde según la URL, para probar el orden de respaldo sin red.
const fakeFetch = (routes) => async (url) => {
  const hit = Object.entries(routes).find(([k]) => url.includes(k));
  if (!hit) throw new Error('sin red: ' + url);
  const body = hit[1];
  if (body instanceof Error) throw body;
  return {
    ok: true,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
};

describe('fetchPrices', () => {
  it('cripto por CoinGecko, acciones por Yahoo, query2 si query1 falla', async () => {
    const f = fakeFetch({
      'coins/markets': [{ id: 'bitcoin', current_price: 80000, price_change_percentage_7d_in_currency: 1 }],
      'chart/VOO': yahoo(700, [690]),
      'query1.finance.yahoo.com/v8/finance/chart/QQQ': new Error('HTTP 429'),
      'query2.finance.yahoo.com/v8/finance/chart/QQQ': yahoo(722.31, [722.31]),
    });
    const out = await fetchPrices(['btc', 'voo', 'qqq'], { btc: 'crypto', voo: 'etf', qqq: 'etf' }, f);
    expect(out.btc.price).toBe(80000);
    expect(out.voo).toMatchObject({ price: 700, source: 'yahoo' });
    expect(out.qqq).toMatchObject({ price: 722.31, source: 'yahoo' });
  });

  it('un ticker sin fuente queda fuera, sin tumbar el resto', async () => {
    const f = fakeFetch({
      'coins/markets': [{ id: 'bitcoin', current_price: 80000 }],
      'chart/INTC': new Error('HTTP 500'),
    });
    const out = await fetchPrices(['btc', 'nuevacoin', 'intc'], { btc: 'crypto', nuevacoin: 'crypto', intc: 'stock' }, f);
    expect(Object.keys(out)).toEqual(['btc']);
  });

  it('si CoinGecko cae, no lanza: devuelve lo que haya', async () => {
    const f = fakeFetch({ 'coins/markets': new Error('HTTP 503'), 'chart/VOO': yahoo(700, [700]) });
    const out = await fetchPrices(['btc', 'voo'], { btc: 'crypto', voo: 'etf' }, f);
    expect(out).toEqual({ voo: { price: 700, change7d: '+0.0%', source: 'yahoo' } });
  });
});

describe('fetchMacro', () => {
  it('cada dato es opcional', async () => {
    const f = fakeFetch({
      'datos.gov.co': [{ valor: '3157.94' }],
      'alternative.me': new Error('caído'),
      'api/v3/global': { data: { market_cap_percentage: { btc: 56.43 } } },
    });
    expect(await fetchMacro(f)).toEqual({ usdcop: 3157.94, btcDominance: '56.4%', fearGreed: null, fearGreedLabel: null });
  });
});
