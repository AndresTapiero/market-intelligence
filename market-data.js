/**
 * market-data.js
 * Precios y macro desde APIs públicas gratuitas, por código.
 *
 * Antes el precio lo buscaba el modelo con web_search. Falló en agosto y en
 * noviembre de 2026 por la misma razón de fondo: el dato crítico dependía de
 * que una búsqueda devolviera un número. En noviembre el tope de búsquedas se
 * agotó antes de extraerlo y el modelo devolvió 0 en los 10 activos, después
 * de cobrar 161k tokens. Aquí el precio no pasa por el modelo: si una fuente
 * falla, se sabe ANTES de gastar un centavo en la API.
 *
 * Fuentes (sin key):
 *   cripto        CoinGecko /coins/markets (precio + variación 7d)
 *   acciones/ETF  Yahoo chart API (query1, query2 de respaldo)
 *   TRM           Superfinanciera en datos.gov.co
 *   Fear & Greed  alternative.me
 *   Dominancia    CoinGecko /global
 */

// Ticker de la app → id de CoinGecko. Un ticker cripto que no esté aquí no
// tumba la corrida: conserva el precio anterior y se avisa.
export const COINGECKO_IDS = {
  btc: 'bitcoin', eth: 'ethereum', sol: 'solana', tao: 'bittensor',
  uni: 'uniswap', bnb: 'binancecoin', sui: 'sui', sei: 'sei-network',
  ena: 'ethena', avax: 'avalanche-2', giga: 'gigachad-2', trump: 'official-trump',
  spx6900: 'spx6900', xrp: 'ripple',
};

const UA = { 'User-Agent': 'Mozilla/5.0 (market-intelligence)' };
const RETRY_MS = process.env.VITEST ? 0 : 10000;

async function getJSON(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const fmtPct = n => Number.isFinite(n) ? `${n >= 0 ? '+' : ''}${n.toFixed(1)}%` : '—';
const positivo = n => Number.isFinite(n) && n > 0;

// ─── Parsers puros (testeables sin red) ──────────────────────────────────────

export function parseCoinGeckoMarkets(rows, idToTicker) {
  const out = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    const ticker = idToTicker[r?.id];
    const price  = Number(r?.current_price);
    if (!ticker || !positivo(price)) continue;
    out[ticker] = { price, change7d: fmtPct(Number(r.price_change_percentage_7d_in_currency)), source: 'coingecko' };
  }
  return out;
}

export function parseYahooChart(json) {
  const r = json?.chart?.result?.[0];
  const price = Number(r?.meta?.regularMarketPrice);
  if (!positivo(price)) return null;
  const closes = (r?.indicators?.quote?.[0]?.close ?? []).filter(positivo);
  const base = closes[0];
  return { price, change7d: base ? fmtPct((price / base - 1) * 100) : '—', source: 'yahoo' };
}

export function parseTrm(rows) {
  const v = Number(Array.isArray(rows) ? rows[0]?.valor : NaN);
  return positivo(v) ? v : null;
}

const FNG_ES = {
  'Extreme Fear': 'Miedo extremo', 'Fear': 'Miedo', 'Neutral': 'Neutral',
  'Greed': 'Codicia', 'Extreme Greed': 'Codicia extrema',
};
export function parseFearGreed(json) {
  const d = json?.data?.[0];
  const value = Number(d?.value);
  if (!Number.isFinite(value)) return null;
  return { fearGreed: value, fearGreedLabel: FNG_ES[d.value_classification] ?? d.value_classification ?? '' };
}

// ─── Fetchers ────────────────────────────────────────────────────────────────

async function fetchCrypto(tickers, fetchImpl) {
  const idToTicker = {};
  for (const t of tickers) if (COINGECKO_IDS[t]) idToTicker[COINGECKO_IDS[t]] = t;
  const ids = Object.keys(idToTicker);
  if (!ids.length) return {};
  const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids.join(',')}&price_change_percentage=7d`;
  // Un solo pedido trae todas las cripto: si cae, caen todas. Se reintenta
  // con espera (el plan gratuito responde 429 cuando se le pide rápido).
  for (let intento = 1; intento <= 3; intento++) {
    try {
      return parseCoinGeckoMarkets(await getJSON(url, fetchImpl), idToTicker);
    } catch (err) {
      console.warn(`⚠️ CoinGecko falló (intento ${intento}/3): ${err.message}`);
      if (intento < 3) await new Promise(r => setTimeout(r, RETRY_MS * intento));
    }
  }
  return {};
}

// Dos servidores de la misma API de Yahoo. Stooq se probó como respaldo pero
// su endpoint CSV dejó de existir (nov-2026). Si ambos fallan, quien llama
// arrastra el precio anterior; si faltan TODOS los accionables, aborta antes
// de gastar en la API.
const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];

async function fetchEquity(ticker, fetchImpl) {
  const sym = ticker.toUpperCase();
  for (const host of YAHOO_HOSTS) {
    try {
      const q = parseYahooChart(await getJSON(
        `https://${host}/v8/finance/chart/${sym}?range=7d&interval=1d`, fetchImpl));
      if (q) return q;
    } catch (err) {
      console.warn(`⚠️ ${host} falló para ${sym}: ${err.message}`);
    }
  }
  return null;
}

/**
 * Precios de los tickers pedidos. Devuelve solo los encontrados con precio > 0;
 * los que falten los decide quien llama (arrastrar el precio anterior).
 */
export async function fetchPrices(tickers, types, fetchImpl = fetch) {
  const cripto  = tickers.filter(t => types[t] === 'crypto');
  const equity  = tickers.filter(t => types[t] !== 'crypto');

  const [c, ...e] = await Promise.all([
    fetchCrypto(cripto, fetchImpl),
    ...equity.map(t => fetchEquity(t, fetchImpl)),
  ]);

  const out = { ...c };
  equity.forEach((t, i) => { if (e[i]) out[t] = e[i]; });
  return out;
}

/** Macro sin modelo. Cada dato es opcional: si una fuente falla, queda null. */
export async function fetchMacro(fetchImpl = fetch) {
  const intento = async (fn) => { try { return await fn(); } catch (err) { console.warn(`⚠️ macro: ${err.message}`); return null; } };

  const [trm, fng, global] = await Promise.all([
    intento(async () => parseTrm(await getJSON(
      'https://www.datos.gov.co/resource/32sa-8pi3.json?$order=vigenciadesde%20DESC&$limit=1', fetchImpl))),
    intento(async () => parseFearGreed(await getJSON('https://api.alternative.me/fng/?limit=1', fetchImpl))),
    intento(async () => getJSON('https://api.coingecko.com/api/v3/global', fetchImpl)),
  ]);

  const dom = Number(global?.data?.market_cap_percentage?.btc);
  return {
    usdcop:         trm,
    btcDominance:   Number.isFinite(dom) ? `${dom.toFixed(1)}%` : null,
    fearGreed:      fng?.fearGreed ?? null,
    fearGreedLabel: fng?.fearGreedLabel ?? null,
  };
}
