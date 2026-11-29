// Sondeo de fuentes de precios desde el runner de GitHub Actions.
// Solo lee: sin secretos, sin Supabase, sin Anthropic. Siempre termina en 0
// y escribe el resultado en probe-result.json (se sube como artifact).
import { writeFileSync } from 'fs';

const UA = 'Mozilla/5.0 (market-intelligence)';
const EQ = ['VOO', 'QQQ', 'NVDA', 'META', 'IREN', 'INTC', 'SCHD', 'VTI'];

const fuentes = [
  ...EQ.flatMap(s => [
    { nombre: `yahoo-q1 ${s}`, url: `https://query1.finance.yahoo.com/v8/finance/chart/${s}?range=7d&interval=1d`,
      parse: j => j?.chart?.result?.[0]?.meta?.regularMarketPrice },
    { nombre: `yahoo-q2 ${s}`, url: `https://query2.finance.yahoo.com/v8/finance/chart/${s}?range=7d&interval=1d`,
      parse: j => j?.chart?.result?.[0]?.meta?.regularMarketPrice },
    { nombre: `stooq-csv ${s}`, url: `https://stooq.com/q/l/?s=${s.toLowerCase()}.us&f=sd2t2ohlcv&h&e=csv`,
      parse: t => Number(String(t).trim().split('\n')[1]?.split(',')[6]) },
    { nombre: `stooq-daily ${s}`, url: `https://stooq.com/q/d/l/?s=${s.toLowerCase()}.us&i=d`,
      parse: t => Number(String(t).trim().split('\n').at(-1)?.split(',')[4]) },
  ]),
  { nombre: 'coingecko markets', url: 'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=bitcoin,ethereum,gigachad-2,official-trump&price_change_percentage=7d',
    parse: j => j?.map(r => `${r.id}=${r.current_price}`).join(' ') },
  { nombre: 'coingecko simple', url: 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd',
    parse: j => `btc=${j?.bitcoin?.usd}` },
  { nombre: 'coincap', url: 'https://api.coincap.io/v2/assets/bitcoin', parse: j => j?.data?.priceUsd },
  { nombre: 'binance BTCUSDT', url: 'https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT', parse: j => j?.price },
  { nombre: 'binance.us BTCUSD', url: 'https://api.binance.us/api/v3/ticker/price?symbol=BTCUSD', parse: j => j?.price },
  { nombre: 'kraken BTC', url: 'https://api.kraken.com/0/public/Ticker?pair=XBTUSD', parse: j => j?.result?.XXBTZUSD?.c?.[0] },
  { nombre: 'coinbase BTC', url: 'https://api.coinbase.com/v2/prices/BTC-USD/spot', parse: j => j?.data?.amount },
  { nombre: 'fear&greed', url: 'https://api.alternative.me/fng/?limit=1', parse: j => j?.data?.[0]?.value },
  { nombre: 'TRM datos.gov.co', url: 'https://www.datos.gov.co/resource/32sa-8pi3.json?$order=vigenciadesde%20DESC&$limit=1', parse: j => j?.[0]?.valor },
  { nombre: 'coingecko global', url: 'https://api.coingecko.com/api/v3/global', parse: j => j?.data?.market_cap_percentage?.btc },
];

const resultados = [];
for (const f of fuentes) {
  const t0 = Date.now();
  const r = { nombre: f.nombre, estado: null, precio: null, ms: null, error: null };
  try {
    const res = await fetch(f.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    r.estado = res.status;
    const cuerpo = await res.text();
    try {
      const valor = f.parse(f.nombre.startsWith('stooq') ? cuerpo : JSON.parse(cuerpo));
      r.precio = valor === undefined || Number.isNaN(valor) ? null : valor;
    } catch { r.error = 'parse: ' + cuerpo.slice(0, 80).replace(/\s+/g, ' '); }
  } catch (e) { r.error = e.cause?.code ?? e.message; }
  r.ms = Date.now() - t0;
  resultados.push(r);
  console.log(`${(r.estado ?? 'ERR').toString().padEnd(4)} ${String(r.precio ?? '—').padEnd(48)} ${f.nombre}${r.error ? '  [' + r.error + ']' : ''}`);
  await new Promise(r => setTimeout(r, 1500));
}

const ok = n => resultados.filter(r => r.nombre.startsWith(n) && r.precio !== null).length;
console.log('\nResumen por fuente (símbolos con precio de 8):');
for (const n of ['yahoo-q1', 'yahoo-q2', 'stooq-csv', 'stooq-daily']) console.log(`  ${n.padEnd(12)} ${ok(n)}/${EQ.length}`);

writeFileSync('probe-result.json', JSON.stringify({ fecha: new Date().toISOString(), resultados }, null, 2));
