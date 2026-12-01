/**
 * check-alerts.mjs
 * Revisa caídas grandes con precios frescos y escribe alert-body.md si hay
 * alguna. No llama a Anthropic: cuesta cero saldo. Solo LEE Supabase.
 *
 * Salidas (GITHUB_OUTPUT): hay_alertas=true|false, claves=btc,eth,...
 * Umbrales y reglas: alertasDeCaidas() en js/portfolio-model.js.
 */
import { createClient } from '@supabase/supabase-js';
import { appendFileSync, writeFileSync } from 'node:fs';
import { getPositions } from '../analyze.js';
import { fetchPrices } from '../market-data.js';
import { alertasDeCaidas } from '../js/portfolio-model.js';

const SUPABASE_URL = 'https://mfixkkqtjyjcigeqhlvz.supabase.co';
const key = process.env.SUPABASE_SERVICE_KEY;
const userId = process.env.PORTFOLIO_USER_ID;
if (!key || !userId) throw new Error('Faltan SUPABASE_SERVICE_KEY / PORTFOLIO_USER_ID');

const salida = (k, v) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);

const supabase = createClient(SUPABASE_URL, key, { auth: { persistSession: false } });
const positions = await getPositions(supabase);
const activos = Object.keys(positions).filter(k => positions[k].qty > 0);
const types = Object.fromEntries(activos.map(k => [k, positions[k].type]));
const precios = await fetchPrices(activos, types);

const sinPrecio = activos.filter(k => !precios[k]);
const byAsset = activos.filter(k => precios[k]).map(k => ({
  key: k, type: positions[k].type, market: positions[k].qty * precios[k].price,
}));
const change = Object.fromEntries(Object.entries(precios).map(([k, v]) => [k, v.change7d]));

const { data: ult } = await supabase.from('portfolio_history').select('portfolio_snapshot')
  .eq('user_id', userId).order('report_date', { ascending: false }).limit(1);
const cash = Number((await supabase.from('portfolio_cash').select('amount').eq('user_id', userId).maybeSingle()).data?.amount) || 0;

// Sin reportDate: aquí los precios son de hoy, no aplica el aviso de "reporte viejo".
const alertas = alertasDeCaidas({
  byAsset, change,
  total: byAsset.reduce((s, a) => s + a.market, 0) + cash,
  totalAnterior: ult?.[0]?.portfolio_snapshot?.total,
});

console.log(`Activos revisados: ${byAsset.length}/${activos.length}` + (sinPrecio.length ? ` · sin precio: ${sinPrecio.join(', ')}` : ''));
alertas.forEach(a => console.log(`[${a.nivel}] ${a.texto}`));

// Si la mitad de los precios falla, no se puede afirmar que "no hay alertas".
const confiable = activos.length === 0 || byAsset.length >= activos.length / 2;
salida('confiable', confiable);
salida('hay_alertas', alertas.length > 0);
salida('claves', alertas.map(a => a.clave).sort().join(','));

if (alertas.length) {
  const fecha = new Date().toISOString().slice(0, 10);
  writeFileSync('alert-body.md',
    `## Alerta de mercado · ${fecha}\n\n` +
    alertas.map(a => `- ${a.nivel === 'fuerte' ? '🔴' : '🟡'} ${a.texto}`).join('\n') +
    `\n\n_Revisión automática con precios de hoy (CoinGecko y Yahoo). Sin costo de API. ` +
    `Umbrales: cripto −15%/−25% en 7 días, acciones y ETF −8%/−15%, portafolio −10%/−20% frente al último reporte._\n` +
    `<!-- claves: ${alertas.map(a => a.clave).sort().join(',')} -->\n`);
}
