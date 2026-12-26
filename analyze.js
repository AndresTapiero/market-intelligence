#!/usr/bin/env node
/**
 * analyze.js v3 — Nueva arquitectura Supabase-first
 *
 * Flujo:
 *   1. Lee posiciones actuales desde Supabase (inv_journal + portfolio_baseline)
 *   2. Precios y macro desde APIs públicas gratuitas (market-data.js). Si
 *      fallan, aborta SIN llamar a Anthropic.
 *   3. Guarda en Supabase: portfolio_history + portfolio_assets
 *   4. Anthropic (sin búsquedas) redacta el análisis sobre esos datos
 *   5. Regenera tabs/resumen.html; el workflow lo publica
 *
 *   `node analyze.js --prices-only` hace 1-3 y no llama a Anthropic.
 *
 * Secrets requeridos en GitHub Actions:
 *   ANTHROPIC_API_KEY      — clave de Anthropic
 *   SUPABASE_SERVICE_KEY   — service role key (bypass RLS)
 *   PORTFOLIO_USER_ID      — UUID del usuario en Supabase
 */

import Anthropic            from '@anthropic-ai/sdk';
import { createClient }     from '@supabase/supabase-js';
import { buildHoldings } from './js/baseline.js';

// ─── BASELINE: portfolio_baseline (Supabase) con fallback a js/baseline.js ────
// Mismo patrón de resiliencia que el resto del proyecto: si la tabla no
// existe o está vacía (p.ej. no se corrió scripts/migration-baseline-table.sql
// todavía), cae al archivo local sin romper la corrida.
async function getBaselineHoldings(supabase) {
  const { data, error } = await supabase
    .from('portfolio_baseline')
    .select('ticker, qty, cost_avg, type, label')
    .eq('user_id', USER_ID);

  if (error || !data?.length) {
    console.warn('⚠️ portfolio_baseline no disponible — usando js/baseline.js local.');
    return buildHoldings();
  }

  const holdings = {};
  for (const r of data) {
    holdings[r.ticker] = {
      qty: Number(r.qty) || 0,
      costAvg: Number(r.cost_avg) || 0,
      type: r.type,
      label: r.label,
      fundamento: '',
    };
  }
  return holdings;
}
import { writeFileSync, readFileSync } from 'fs';
import { fetchPrices, fetchMacro } from './market-data.js';
import { pathToFileURL }    from 'url';

// ─── CONFIG ──────────────────────────────────────────────────────────────────
const SUPABASE_URL        = 'https://mfixkkqtjyjcigeqhlvz.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const USER_ID             = process.env.PORTFOLIO_USER_ID;

// Sonnet 5 en vez de Opus: el análisis corre una vez al mes y la diferencia de
// coste no compensa aquí. Cambiar a 'claude-opus-5' si la calidad no alcanza.
export const MODEL = 'claude-sonnet-5';

// Activos que reciben análisis narrativo completo (accionables).
// Esto sí es una decisión de estrategia, no un dato — se queda como constante.
const ACCIONABLES = ['btc', 'voo', 'qqq', 'nvda'];
const WATCHLIST   = ['schd', 'vti'];

// La lista de tickers a analizar YA NO es una constante: se deriva de las
// posiciones reales en Supabase (ver deriveKeys). Antes era fija y por eso
// cualquier activo comprado desde la app —META, IREN— nunca recibía precio
// del análisis mensual y se quedaba congelado en su costAvg para siempre.
//
// El baseline de posiciones vive en js/baseline.js, compartido con la app.

/** Tickers con posición abierta, en orden estable (prompt cacheable). */
function deriveKeys(positions) {
  return Object.entries(positions)
    .filter(([, a]) => a.qty > 0)
    .map(([k]) => k)
    .sort();
}

// ─── SCHEMA DE SALIDA ─────────────────────────────────────────────────────────
/**
 * JSON Schema del análisis.
 *
 * Los activos van como LISTA con el ticker dentro de cada elemento, no como un
 * objeto indexado por ticker. Es la única forma que satisface las dos
 * restricciones de la API, que se descubrieron una tras otra:
 *
 *   1. Enumerar un sub-schema por ticker →
 *        400 The compiled grammar is too large [...] Simplify your tool schemas
 *      Con 16 activos son 16 copias del mismo objeto.
 *
 *   2. Un mapa dinámico con additionalProperties: <sub-schema> →
 *        400 For 'object' type, 'additionalProperties: object' is not supported.
 *            Please set 'additionalProperties' to false
 *      Structured outputs exige objetos cerrados.
 *
 * Una lista resuelve ambas: un solo `items` (gramática pequeña, y que no crece
 * al comprar activos nuevos) y todos los objetos cerrados. Se convierte a mapa
 * en código con assetsFromList().
 *
 * `price` sigue siendo number, que es lo que impedía que los precios llegaran al
 * dashboard (ver toNumber y la fase 1).
 *
 * El schema es constante: no depende de los tickers del mes, así que el prefijo
 * de la petición se mantiene estable entre corridas.
 */
export const ANALYSIS_SCHEMA = (() => {
  const assetSchema = {
    type: 'object', additionalProperties: false,
    properties: {
      ticker:   { type: 'string', description: 'Ticker en minusculas, tal como se pidio.' },
      signal:   { type: 'string', enum: ['BUY', 'HOLD', 'WAIT'] },
      context:  { type: 'string', description: 'Solo para los activos accionables: 2 oraciones de analisis en ASCII. En el resto, cadena vacia.' },
    },
    required: ['ticker', 'signal', 'context'],
  };

  const watchSchema = {
    type: 'object', additionalProperties: false,
    properties: {
      ticker:   { type: 'string', description: 'Ticker en minusculas.' },
      signal:   { type: 'string', enum: ['BUY', 'WAIT'] },
      note:     { type: 'string', description: '1 oracion evaluando la entrada, en ASCII.' },
    },
    required: ['ticker', 'signal', 'note'],
  };

  return {
    type: 'object',
    additionalProperties: false,
    // Structured outputs exige que `required` cubra TODAS las properties
    // declaradas. newOpportunities y watchlist pueden venir como lista vacía,
    // pero tienen que venir.
    required: ['analystOpinion', 'riskProfile', 'assets', 'macroNarrative', 'newOpportunities', 'watchlist', 'actions'],
    properties: {
      analystOpinion: { type: 'string', description: '3-4 oraciones ASCII: que funciona, que arrastra, recomendacion del mes.' },
      riskProfile:    { type: 'string' },
      assets: {
        type: 'array',
        description: 'Un elemento por cada ticker solicitado.',
        items: assetSchema,
      },
      macroNarrative: { type: 'string', description: '2 oraciones de contexto macro en ASCII, basadas en los datos dados.' },
      newOpportunities: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            asset:  { type: 'string' },
            reason: { type: 'string', description: 'Por que tiene sentido ahora, 1-2 oraciones ASCII.' },
            risk:   { type: 'string', description: 'Riesgo principal, en ASCII.' },
          },
          required: ['asset', 'reason', 'risk'],
        },
      },
      watchlist: {
        type: 'array',
        description: 'Un elemento por cada ticker de la watchlist.',
        items: watchSchema,
      },
      actions: {
        type: 'array',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            num:  { type: 'string', description: 'Numero de dos digitos, ej "01".' },
            text: { type: 'string', description: 'Accion concreta, en ASCII.' },
          },
          required: ['num', 'text'],
        },
      },
    },
  };
})();

/**
 * Convierte la lista de activos del modelo en el mapa {ticker: datos} que
 * consume el resto del script. El schema obliga a lista (ver ANALYSIS_SCHEMA);
 * el mapa es más cómodo para cruzar contra las posiciones.
 *
 * Normaliza el ticker a minúsculas y descarta duplicados quedándose con el
 * primero, para que un modelo que repita una entrada no pise datos buenos.
 */
function assetsFromList(list) {
  const out = {};
  for (const item of Array.isArray(list) ? list : []) {
    const key = String(item?.ticker ?? '').trim().toLowerCase();
    if (!key) continue;
    if (out[key]) {
      console.warn(`⚠️ ${key.toUpperCase()} repetido en la respuesta — se ignora la copia`);
      continue;
    }
    out[key] = item;
  }
  return out;
}

// ─── CORDURA DE PRECIOS ───────────────────────────────────────────────────────
// Variación máxima admisible frente al reporte anterior. Generosa a propósito:
// el crypto se mueve de verdad. Lo que se busca atajar no es un rally, es un
// precio inventado.
const LIMITE_VARIACION = { crypto: 100, etf: 40, stock: 60 };

/**
 * Descarta precios que no pueden ser ciertos comparándolos con el reporte
 * anterior.
 *
 * Hace falta porque el schema obliga al modelo a devolver un número para CADA
 * activo. Cuando la búsqueda no encuentra un precio —típico en memecoins— el
 * modelo no puede abstenerse, así que lo inventa. En la corrida del 2026-08-20
 * eso multiplicó el portafolio por 2,3: GIGA +1856%, TRUMP +1386%, y VOO
 * cayendo un 8% mientras QQQ subía un 12%, algo imposible entre dos índices
 * amplios de EEUU.
 *
 * Un precio descartado deja al activo con el del mes anterior: degradado pero
 * no corrupto. Si se descarta demasiado, la respuesta entera no es de fiar y
 * se aborta antes de escribir nada.
 */
function sanityCheckPrices(assets, previos, positions) {
  const rechazados = [];
  const revisables = [];

  for (const [key, datos] of Object.entries(assets)) {
    const nuevo    = toNumber(datos?.price);
    const anterior = previos[key];
    if (nuevo === null || nuevo <= 0 || anterior === undefined || anterior <= 0) continue;

    revisables.push(key);
    const variacion = (nuevo / anterior - 1) * 100;
    const limite    = LIMITE_VARIACION[positions[key]?.type] ?? 60;

    if (Math.abs(variacion) > limite) {
      rechazados.push({ key, anterior, nuevo, variacion, limite });
      delete assets[key].price;   // sin precio → no se guarda (ver parsedAssets)
    }
  }

  if (rechazados.length) {
    console.warn(`\n⚠️ ${rechazados.length} precio(s) descartados por variación imposible:`);
    for (const r of rechazados) {
      console.warn(`   ${r.key.toUpperCase().padEnd(9)} $${r.anterior} → $${r.nuevo}  ` +
                   `(${r.variacion >= 0 ? '+' : ''}${r.variacion.toFixed(0)}%, límite ±${r.limite}%)`);
    }
    console.warn('   Conservan el precio del reporte anterior.\n');
  }

  // Si falla más de un tercio, no es un activo raro: es la respuesta entera.
  if (revisables.length >= 3 && rechazados.length > revisables.length / 3) {
    throw new Error(
      `${rechazados.length} de ${revisables.length} precios son inverosímiles — ` +
      `la respuesta no es fiable y no se guarda. Revisa el prompt o las búsquedas.`
    );
  }

  return rechazados;
}

/**
 * Datos del reporte anterior por activo. Sirven para dos cosas: contrastar los
 * precios nuevos (sanityCheckPrices) y arrastrar los de los activos que hoy
 * ninguna fuente devolvió.
 */
async function fetchPreviousAssets(supabase) {
  const { data: prev } = await supabase
    .from('portfolio_history')
    .select('id')
    .eq('user_id', USER_ID)
    .order('report_date', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!prev) return {};

  const { data: rows } = await supabase
    .from('portfolio_assets')
    .select('asset_key, price_num, change_7d, signal, context')
    .eq('report_id', prev.id);

  const out = {};
  for (const r of rows ?? []) {
    const p = Number(r.price_num);
    if (!Number.isFinite(p) || p <= 0) continue;
    out[r.asset_key.toLowerCase()] = {
      price: p, change_7d: r.change_7d, signal: r.signal, context: r.context,
    };
  }
  return out;
}

/** Solo los precios, que es lo que compara sanityCheckPrices. */
function pricesOf(previousAssets) {
  return Object.fromEntries(Object.entries(previousAssets).map(([k, v]) => [k, v.price]));
}

/**
 * Comprueba que el modelo devolvió los activos pedidos.
 *
 * Reemplaza la garantía que daba enumerar los tickers en el schema, que hubo
 * que quitar porque la gramática compilada se pasaba de tamaño. Avisa por cada
 * ticker ausente en vez de tumbar la corrida entera: perder el precio de un
 * activo un mes es molesto, perder el reporte completo lo es más.
 */
function validateAssets(assets, keys) {
  const faltan = keys.filter(k => !assets[k]);
  if (faltan.length) {
    console.warn(`⚠️ El modelo no devolvió: ${faltan.join(', ').toUpperCase()}`);
  }
  const sobran = Object.keys(assets).filter(k => !keys.includes(k));
  if (sobran.length) {
    console.warn(`⚠️ Activos no solicitados, se ignoran: ${sobran.join(', ').toUpperCase()}`);
  }
  if (faltan.length === keys.length) {
    throw new Error('El modelo no devolvió ningún activo de los solicitados');
  }
  const sinContexto = keys.filter(k => ACCIONABLES.includes(k) && assets[k] && !assets[k].context);
  if (sinContexto.length) {
    console.warn(`⚠️ Sin análisis narrativo: ${sinContexto.join(', ').toUpperCase()}`);
  }
}

// ─── LLAMADA A LA API ─────────────────────────────────────────────────────────
/** Reintenta sólo lo que tiene sentido reintentar: rate limits y 5xx. */
async function callWithRetry(fn, attempts = 3) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      const retryable = err instanceof Anthropic.RateLimitError
        || (err instanceof Anthropic.APIError && err.status >= 500);
      if (!retryable || i === attempts - 1) throw err;
      const wait = 2 ** i * 5000;
      console.warn(`⚠️ ${err.status ?? '?'} de Anthropic — reintento en ${wait / 1000}s`);
      await new Promise(r => setTimeout(r, wait));
    }
  }
}

/**
 * Ejecuta el análisis manejando `stop_reason`.
 *
 * web_search corre en el servidor de Anthropic y puede devolver `pause_turn`
 * para que continúes la conversación. Antes eso no se manejaba: llegaba una
 * respuesta parcial y un parser tolerante la remendaba cerrando llaves a mano.
 */
async function runAnalysis(anthropic, params) {
  let messages = params.messages;

  for (let turn = 0; turn < 5; turn++) {
    // Streaming, no create(): con max_tokens alto el SDK rechaza la peticion
    // no-streaming porque podria pasar de 10 minutos de reloj. La respuesta
    // completa se recoge con finalMessage(), asi que el resto del flujo no
    // cambia — aqui no interesan los eventos intermedios, solo no expirar.
    const response = await callWithRetry(async () => {
      const stream = anthropic.messages.stream({ ...params, messages });
      return await stream.finalMessage();
    });

    switch (response.stop_reason) {
      case 'pause_turn':
        messages = [...messages, { role: 'assistant', content: response.content }];
        console.log(`   … búsqueda en curso, reanudando (turno ${turn + 2})`);
        continue;
      case 'max_tokens':
        throw new Error('Respuesta truncada por max_tokens — súbelo o reduce el alcance del prompt');
      case 'refusal':
        throw new Error(`El modelo rechazó la petición: ${response.stop_details?.explanation ?? 'sin detalle'}`);
      default:
        return response;
    }
  }
  throw new Error('Demasiados pause_turn consecutivos — la búsqueda no converge');
}

/**
 * Saca el JSON del análisis de la respuesta. Con web_search la respuesta
 * intercala texto suelto ("voy a buscar…") con las búsquedas, y las citas
 * pueden partir un texto en varios bloques. Antes se tomaba el PRIMER bloque
 * de texto, que puede ser ese preámbulo y no el JSON. El JSON va al final:
 * se unen los bloques de texto posteriores a la última búsqueda.
 */
export function extractAnalysisJSON(content = []) {
  let ultimaHerramienta = -1;
  content.forEach((b, i) => { if (b.type !== 'text' && b.type !== 'thinking' && b.type !== 'redacted_thinking') ultimaHerramienta = i; });

  const texto = content.slice(ultimaHerramienta + 1)
    .filter(b => b.type === 'text')
    .map(b => b.text)
    .join('')
    .trim();
  if (!texto) throw new Error('Respuesta sin bloque de texto después de las búsquedas');

  try {
    return JSON.parse(texto);
  } catch {
    // Último recurso: el objeto JSON más externo dentro del texto.
    const ini = texto.indexOf('{');
    const fin = texto.lastIndexOf('}');
    if (ini !== -1 && fin > ini) {
      try { return JSON.parse(texto.slice(ini, fin + 1)); } catch { /* cae al error de abajo */ }
    }
    throw new Error(`La respuesta no es JSON válido. Empieza con: ${texto.slice(0, 200)}`);
  }
}

// ─── PARSEO DE PRECIOS ────────────────────────────────────────────────────────
/**
 * Convierte a número lo que devuelva el modelo para un precio.
 *   "$63,736.05" → 63736.05    "63,736.05" → 63736.05
 *   206.83       → 206.83      "N/A" | "" | null → null
 *
 * Existe porque `parseFloat` es una trampa aquí: sobre "$63,736.05" da NaN,
 * y sobre "63,736.05" da 63 — se detiene en la coma. Guardar ese 63 como
 * precio de BTC arrasaría la valoración del portafolio sin lanzar un error.
 * Por eso se limpian los separadores ANTES de parsear, y se devuelve null
 * en vez de un número dudoso.
 */
function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string')  return null;
  const cleaned = v.replace(/[^0-9.\-]/g, '');
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** La TRM ahora llega como número (schema): se formatea al renderizar. */
function fmtTRM(v) {
  const n = toNumber(v);
  return n === null
    ? '—'
    : '$' + n.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' COP';
}

// ─── POSICIONES DESDE SUPABASE ────────────────────────────────────────────────
export async function getPositions(supabase) {
  const { data, error } = await supabase
    .from('inv_journal')
    .select('ticker, tipo, numero_acciones, precio_entrada, fecha_venta, fecha')
    .eq('user_id', USER_ID)
    .order('fecha', { ascending: true });

  if (error) throw new Error(`Error leyendo inv_journal: ${error.message}`);

  const computed = await getBaselineHoldings(supabase);

  (data || []).forEach(row => {
    const ticker = row.ticker.toLowerCase();
    const qty    = parseFloat(row.numero_acciones) || 0;
    const price  = parseFloat(row.precio_entrada)  || 0;
    const isSell = !!row.fecha_venta;

    if (isSell) {
      if (computed[ticker]) computed[ticker].qty = Math.max(0, computed[ticker].qty - qty);
    } else {
      if (computed[ticker]) {
        const nq = computed[ticker].qty + qty;
        computed[ticker].costAvg = nq > 0
          ? (computed[ticker].qty * computed[ticker].costAvg + qty * price) / nq
          : price;
        computed[ticker].qty = nq;
      } else {
        // Ticker fuera del baseline: el tipo sale de la columna `tipo`
        // (fase 0), no de un fallback a 'crypto' que clasificaba mal.
        computed[ticker] = {
          qty, costAvg: price,
          type:  row.tipo || 'crypto',
          label: ticker.toUpperCase(),
        };
      }
    }
  });

  return computed;
}

// ─── PROMPT PARA ANTHROPIC ───────────────────────────────────────────────────
function buildPrompt(positions, cash, keys, assets, macro) {
  const today = new Date().toLocaleDateString('es-CO', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });

  const fmt = n => n < 1 ? n.toFixed(6) : n.toFixed(2);
  const filas = keys.map(k => {
    const a = assets[k];
    const pos = positions[k];
    const precio = a
      ? `$${fmt(a.price)} (7d ${a.change7d ?? '—'})${a.refreshed ? '' : ' [precio del mes pasado]'}`
      : 'sin precio';
    return `- ${k.toUpperCase()}: qty ${pos.qty.toFixed(6)}, costAvg $${fmt(pos.costAvg)}, hoy ${precio}`;
  }).join('\n');

  const watch = WATCHLIST.map(k => assets[k]
    ? `- ${k.toUpperCase()}: $${fmt(assets[k].price)} (7d ${assets[k].change7d ?? '—'})`
    : `- ${k.toUpperCase()}: sin precio`).join('\n');

  const accionablesActivos = keys.filter(k => ACCIONABLES.includes(k)).join(', ').toUpperCase();

  // Precios y macro ya vienen verificados por código (market-data.js). El
  // modelo NO busca nada: solo interpreta. Así no puede devolver un precio en
  // 0 ni inventado, y la llamada cuesta una fracción (sin páginas web).
  return `Eres el analista financiero personal de Andres Tapiero. Hoy es ${today}.

Estos son los datos REALES de hoy, ya verificados. No los cambies ni busques otros.

PORTAFOLIO:
${filas}
Cash disponible en Hapi: $${cash} USD

WATCHLIST:
${watch}

MACRO:
- TRM USD/COP: ${macro.usdcop ?? 'sin dato'}
- Tasa FED: ${macro.fedrate ? `${macro.fedrate} (ultimo dato conocido, no verificado hoy)` : 'sin dato'}
- Dominancia BTC: ${macro.btcDominance ?? 'sin dato'}
- Fear & Greed: ${macro.fearGreed ?? 'sin dato'} ${macro.fearGreedLabel ?? ''}

REGLAS DEL INVERSIONISTA:
- DCA mensual: $50 BTC + $50 acciones (VOO/QQQ)
- No comprar altcoins nuevas
- No vender crypto con perdida
- Prioridad: eliminar deuda de tarjeta antes de nuevas posiciones
- Altcoins en HOLD permanente: sin analisis narrativo
- Perfil: moderado-agresivo (volatilidad crypto aceptada, disciplina DCA)

"assets" es una lista con EXACTAMENTE ${keys.length} elementos, uno por ticker, en minusculas:
${keys.join(', ')}
"context" solo en los accionables (${accionablesActivos.toLowerCase() || 'ninguno'}): 2 oraciones basadas en los
datos de arriba. En el resto, cadena vacia.
"watchlist" lleva un elemento por cada ticker de la watchlist.
No cites precios, fechas ni eventos que no esten en estos datos.
Usa solo ASCII en todos los textos.`;
}

// ─── CALCULAR SNAPSHOT DEL PORTAFOLIO ────────────────────────────────────────
export function computeSnapshot(positions, analysisData, cash) {
  const marketData = analysisData.assets ?? {};
  let totalCrypto = 0, totalStocks = 0, costBase = 0;

  Object.entries(positions).forEach(([key, pos]) => {
    if (pos.qty <= 0) return;
    const price = toNumber(marketData[key]?.price) ?? 0;
    const val   = pos.qty * price;
    const cost     = pos.qty * pos.costAvg;
    if (pos.type === 'crypto') totalCrypto += val;
    else                       totalStocks += val;
    costBase += cost;
  });

  const assets = totalCrypto + totalStocks;
  const total  = assets + (cash || 0);
  const pnl    = assets - costBase;

  return {
    total:        +total.toFixed(2),
    totalCrypto:  +totalCrypto.toFixed(2),
    totalStocks:  +totalStocks.toFixed(2),
    cash:         cash || 0,
    costBase:     +costBase.toFixed(2),
    pnl:          +pnl.toFixed(2),
    pnlPct:       costBase > 0 ? +(pnl / costBase * 100).toFixed(2) : 0,
    analystOpinion:   analysisData.analystOpinion   || '',
    riskProfile:      analysisData.riskProfile      || 'Moderado-Agresivo',
    macro:            analysisData.macro             || {},
    actions:          analysisData.actions           || [],
    newOpportunities: analysisData.newOpportunities || [],
    watchlist:        analysisData.watchlist         || {},
    // Precio de las candidatas: no son posiciones, así que no van a portfolio_assets.
    watchPrices:      Object.fromEntries(WATCHLIST.filter(k => toNumber(marketData[k]?.price) > 0 && marketData[k].refreshed)
      .map(k => [k, { price: toNumber(marketData[k].price), change7d: marketData[k].change7d ?? null }])),
    upcomingEvents:   analysisData.upcomingEvents    || [],
  };
}

// ─── GENERAR tabs/resumen.html ────────────────────────────────────────────────
// tabs/resumen.html es un cascarón que la app llena en el navegador (totales,
// gráfica de evolución, historial mensual, indicadores). El script NO lo
// regenera entero —antes lo hacía y cada corrida borraba la gráfica y todos
// los ids que usa app.js—: sólo reemplaza lo que es del reporte, entre
// marcadores <!--REPORT:x-->…<!--/REPORT:x-->, más la fecha del encabezado.
const REPORT_SECTIONS = ['analyst', 'decisions', 'opps'];

export function spliceResumen(shell, sections, { today, monthYear }) {
  let out = shell;

  for (const name of REPORT_SECTIONS) {
    const re = new RegExp(`<!--REPORT:${name}-->[\\s\\S]*?<!--/REPORT:${name}-->`);
    if (!re.test(out)) {
      throw new Error(`tabs/resumen.html no tiene el marcador REPORT:${name} — no se toca el archivo para no romper la página.`);
    }
    out = out.replace(re, () => `<!--REPORT:${name}-->\n${sections[name].trim()}\n<!--/REPORT:${name}-->`);
  }

  const dateRe  = /<div class="header-sub" id="reportDateLine">[^<]*<\/div>/;
  const badgeRe = /<div class="week-badge">[^<]*<\/div>/;
  if (!dateRe.test(out) || !badgeRe.test(out)) {
    throw new Error('tabs/resumen.html no tiene reportDateLine/week-badge en el encabezado.');
  }
  return out
    .replace(dateRe,  () => `<div class="header-sub" id="reportDateLine">Reporte de inversiones · ${today}</div>`)
    .replace(badgeRe, () => `<div class="week-badge">${monthYear}</div>`);
}

function generateResumenHTML(snapshot, shell) {
  const today     = new Date().toLocaleDateString('es-CO', { weekday:'long', year:'numeric', month:'long', day:'numeric' });
  const monthYear = new Date().toLocaleDateString('es-CO', { month:'long', year:'numeric' });

  const actionsHTML = (snapshot.actions || []).map(a =>
    `<div class="decision-item"><span class="decision-num">${a.num}</span><span>${a.text}</span></div>`
  ).join('\n    ');

  const oppsHTML = (snapshot.newOpportunities || []).map(o => `
  <div class="opp-card">
    <div class="opp-asset">${o.asset}</div>
    <div class="opp-reason">${o.reason}</div>
    <div class="opp-risk">⚠ ${o.risk}</div>
  </div>`).join('');

  const sections = {
    analyst: `<article class="analyst-card">
  <div class="analyst-header">
    <div class="analyst-avatar">📊</div>
    <div>
      <div class="analyst-name">Tu Asesor Financiero</div>
      <div class="analyst-title">Analisis mensual de tu portafolio · Renta Variable &amp; Activos Digitales</div>
      <div class="risk-badge">Perfil de riesgo: ${snapshot.riskProfile}<span class="info-icon" data-tooltip-key="risk_profile">ⓘ</span></div>
    </div>
  </div>
  <div class="analyst-opinion">${snapshot.analystOpinion || 'Sin analisis disponible.'}</div>
</article>`,
    decisions: `<h2 class="section-title">Decisiones para este mes</h2>
<div class="decision-card mb">
  <div class="decision-header"><div class="decision-dot"></div><div class="decision-title">Acciones recomendadas</div></div>
  <div class="decision-body">
    ${actionsHTML || '<div class="decision-empty">Continúa el plan: DCA sin cambios.</div>'}
  </div>
</div>`,
    opps: `<h2 class="section-title">Oportunidades de inversión sugeridas</h2>
<div class="opp-grid mb">${oppsHTML || '<div style="color:var(--text-muted)">Sin oportunidades identificadas este mes.</div>'}</div>`,
  };

  return spliceResumen(shell, sections, { today, monthYear });
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────
/**
 * ¿Hay suficientes precios de HOY para que valga la pena guardar y pagar?
 * Devuelve el motivo del rechazo, o null si alcanza. Exige los accionables
 * frescos y al menos la mitad de cada clase (cripto / acciones-ETF): si una
 * fuente entera cae —Yahoo bloqueando el runner, un 429 de CoinGecko— la
 * corrida se detiene en vez de pagar un análisis sobre precios del mes pasado.
 */
export function checkCoverage(activeKeys, positions, precios) {
  const fresco = k => precios[k]?.price > 0;
  const faltanAcc = ACCIONABLES.filter(k => activeKeys.includes(k) && !fresco(k));
  if (faltanAcc.length) return `Sin precio de hoy para ${faltanAcc.join(', ').toUpperCase()}`;

  const clases = { cripto: k => positions[k]?.type === 'crypto', 'acciones/ETF': k => positions[k]?.type !== 'crypto' };
  for (const [nombre, es] of Object.entries(clases)) {
    const total = activeKeys.filter(es);
    const ok = total.filter(fresco);
    if (total.length && ok.length < total.length / 2) {
      return `Solo ${ok.length}/${total.length} precios de ${nombre} hoy`;
    }
  }
  return null;
}

// `--prices-only`: guarda precios y macro del mes sin llamar a Anthropic.
// Sirve para probar las fuentes desde el runner sin gastar saldo.
const PRICES_ONLY = process.argv.includes('--prices-only');

const CAMPOS_NARRATIVA = ['analystOpinion', 'riskProfile', 'actions', 'newOpportunities', 'watchlist', 'upcomingEvents'];

/**
 * Del historial reciente saca (a) la macro más reciente y (b) la narrativa más
 * reciente que NO esté vacía. Un reporte de "solo precios" o uno cuya
 * redacción falló guarda esos campos vacíos; mirar solo el último reporte
 * propagaría el vacío. Pura: la consulta va en fetchPreviousSnapshot.
 */
export function pickCarryOver(snapshots) {
  const lista = (snapshots ?? []).filter(Boolean);
  const macro = lista.map(s => s.macro).find(m => m && Object.keys(m).length) ?? {};
  const conTexto = lista.find(s => typeof s.analystOpinion === 'string' && s.analystOpinion.trim());
  const narrativa = conTexto
    ? Object.fromEntries(CAMPOS_NARRATIVA.filter(k => conTexto[k] !== undefined).map(k => [k, conTexto[k]]))
    : {};
  return { macro, narrativa };
}

/** Macro y narrativa del historial: respaldo de lo que hoy no se pueda consultar o redactar. */
async function fetchPreviousSnapshot(supabase) {
  const { data } = await supabase
    .from('portfolio_history')
    .select('portfolio_snapshot')
    .eq('user_id', USER_ID)
    .order('report_date', { ascending: false })
    .limit(6);
  return pickCarryOver((data ?? []).map(r => r.portfolio_snapshot));
}

/**
 * Upsert del reporte del día y sus activos. Idempotente: la segunda llamada
 * (con la narrativa) reescribe la primera (solo precios) sin duplicar.
 */
async function saveReport(supabase, reportDate, snapshot, assets, activeKeys) {
  const { data: histRow, error: histErr } = await supabase
    .from('portfolio_history')
    .upsert(
      { user_id: USER_ID, report_date: reportDate, portfolio_snapshot: snapshot },
      { onConflict: 'user_id,report_date' }
    )
    .select('id')
    .single();
  if (histErr) throw new Error(`portfolio_history: ${histErr.message}`);

  const assetRows = activeKeys
    .filter(key => toNumber(assets[key]?.price) > 0)
    .map(key => ({
      report_id: histRow.id,
      asset_key: key,
      price:     String(assets[key].price),
      price_num: toNumber(assets[key].price),
      change_7d: assets[key].change7d || null,
      signal:    assets[key].signal   || 'HOLD',
      context:   assets[key].context  || null,
    }));

  const { error: assetsErr } = await supabase
    .from('portfolio_assets')
    .upsert(assetRows, { onConflict: 'report_id,asset_key' });
  if (assetsErr) throw new Error(`portfolio_assets: ${assetsErr.message}`);

  console.log(`✅ Reporte ${reportDate} guardado (id ${histRow.id}, ${assetRows.length} activos)`);
  return histRow.id;
}

async function main() {
  console.log('\n🔍 Market Intelligence v3 — Iniciando análisis...');
  console.log(`📅 ${new Date().toLocaleString('es-CO')}\n`);

  if (!SUPABASE_SERVICE_KEY) throw new Error('SUPABASE_SERVICE_KEY no configurado');
  if (!USER_ID)              throw new Error('PORTFOLIO_USER_ID no configurado');

  const supabase  = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
    auth: { persistSession: false },
  });

  // 1. Cash actual desde portfolio_cash — el único almacén.
  // Antes se leía de portfolio_history.portfolio_snapshot.cash, que sólo
  // escribe este mismo script: cada reporte arrastraba el cash del anterior
  // y nunca reflejaba los ajustes hechos desde la app.
  const { data: cashRow, error: cashErr } = await supabase
    .from('portfolio_cash')
    .select('amount')
    .eq('user_id', USER_ID)
    .maybeSingle();

  if (cashErr) {
    throw new Error(
      `No se pudo leer portfolio_cash: ${cashErr.message}. ` +
      `¿Corriste scripts/migration-cash-table.sql?`
    );
  }
  if (!cashRow) {
    throw new Error(
      'portfolio_cash no tiene fila para este usuario. ' +
      'Siembra el cash real antes de correr el análisis (ver la migración).'
    );
  }

  const cash = Number(cashRow.amount);
  if (!Number.isFinite(cash)) throw new Error(`Cash inválido en portfolio_cash: ${cashRow.amount}`);
  console.log(`💵 Cash disponible: $${cash}`);

  // 2. Posiciones actuales desde inv_journal
  console.log('📂 Leyendo posiciones desde Supabase...');
  const positions  = await getPositions(supabase);
  const activeKeys = deriveKeys(positions);
  if (!activeKeys.length) throw new Error('No hay posiciones abiertas que analizar');
  console.log(`   ${activeKeys.length} activos con posición abierta: ${activeKeys.join(', ').toUpperCase()}`);

  // Datos del mes pasado: contrastan los precios nuevos y cubren los que falten.
  const previousAssets = await fetchPreviousAssets(supabase);
  const previousPrices = pricesOf(previousAssets);
  const { macro: previousMacro, narrativa: previousNarrativa } = await fetchPreviousSnapshot(supabase);

  // 3. Precios y macro por código — gratis. Si esto falla, se aborta ANTES de
  // gastar un centavo en Anthropic.
  console.log('📈 Precios desde APIs públicas (CoinGecko, Yahoo, datos.gov.co)...');
  const types = Object.fromEntries(activeKeys.map(k => [k, positions[k].type]));
  for (const w of WATCHLIST) types[w] = 'etf';
  const consultados = await fetchPrices([...activeKeys, ...WATCHLIST], types);
  const faltan = activeKeys.filter(k => !consultados[k]);
  console.log(`   ${activeKeys.length - faltan.length}/${activeKeys.length} precios frescos` +
              (faltan.length ? ` · sin precio hoy (se arrastra el anterior): ${faltan.join(', ').toUpperCase()}` : ''));

  sanityCheckPrices(consultados, previousPrices, positions);

  const cobertura = checkCoverage(activeKeys, positions, consultados);
  if (cobertura) {
    throw new Error(`${cobertura} — se aborta sin guardar y sin llamar a la API.`);
  }

  const assets = {};
  for (const key of [...activeKeys, ...WATCHLIST]) {
    const nuevo  = consultados[key];
    const previo = previousAssets[key];
    if (nuevo?.price > 0) {
      assets[key] = { price: nuevo.price, change7d: nuevo.change7d, refreshed: true,
                      signal: previo?.signal, context: previo?.context };
    } else if (previo) {
      assets[key] = { price: previo.price, change7d: previo.change_7d, refreshed: false,
                      signal: previo.signal, context: previo.context };
    }
  }

  const macroHoy = await fetchMacro();
  const macro = {
    usdcop:         macroHoy.usdcop         ?? previousMacro.usdcop ?? null,
    fedrate:        previousMacro.fedrate   ?? null,   // sin API gratuita fiable: se arrastra
    btcDominance:   macroHoy.btcDominance   ?? previousMacro.btcDominance ?? null,
    fearGreed:      macroHoy.fearGreed      ?? previousMacro.fearGreed ?? null,
    fearGreedLabel: macroHoy.fearGreedLabel ?? previousMacro.fearGreedLabel ?? null,
    narrative:      previousMacro.narrative ?? '',
  };
  console.log(`   TRM ${macro.usdcop ?? '—'} · F&G ${macro.fearGreed ?? '—'} · Dom. BTC ${macro.btcDominance ?? '—'}`);

  // 4. Guardar YA los datos del mes. Si la narrativa falla después, el
  // reporte con precios reales queda guardado igual.
  // Fecha de Colombia, no UTC: una corrida manual de noche caía en el día siguiente.
  const reportDate = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
  let analysisData = { ...previousNarrativa, assets, macro };
  let snapshot = computeSnapshot(positions, analysisData, cash);
  console.log(`   💰 Total: $${snapshot.total.toFixed(0)} · P&L: ${snapshot.pnl >= 0 ? '+' : ''}$${snapshot.pnl.toFixed(0)} (${snapshot.pnlPct >= 0 ? '+' : ''}${snapshot.pnlPct.toFixed(1)}%)`);
  await saveReport(supabase, reportDate, snapshot, assets, activeKeys);

  if (PRICES_ONLY) {
    console.log('\n✅ Solo precios: reporte guardado sin llamar a la API de Anthropic.\n');
    return;
  }

  // 5. Narrativa: el modelo interpreta datos ya verificados, sin búsquedas.
  console.log('🧠 Redactando el análisis (sin búsquedas web)...');
  const anthropic = new Anthropic();
  const response = await runAnalysis(anthropic, {
    model:      MODEL,
    max_tokens: 16000,
    thinking:   { type: 'adaptive' },
    output_config: {
      effort: 'medium',
      format: { type: 'json_schema', schema: ANALYSIS_SCHEMA },
    },
    messages: [{ role: 'user', content: buildPrompt(positions, cash, activeKeys, assets, macro) }],
  });

  const u = response.usage;
  console.log(`💸 tokens — entrada ${u.input_tokens} · salida ${u.output_tokens}`);
  // Se guarda antes de procesar: si algo falla, la respuesta pagada queda
  // como artifact del workflow.
  writeFileSync('analysis-raw.json', JSON.stringify(response, null, 2), 'utf8');

  const narrativa = extractAnalysisJSON(response.content);
  const porTicker = assetsFromList(narrativa.assets);
  validateAssets(porTicker, activeKeys);
  for (const key of activeKeys) {
    if (!assets[key] || !porTicker[key]) continue;
    assets[key].signal  = porTicker[key].signal  || assets[key].signal;
    assets[key].context = porTicker[key].context || '';
  }
  macro.narrative = narrativa.macroNarrative || macro.narrative;

  analysisData = { ...narrativa, assets, macro };
  snapshot = computeSnapshot(positions, analysisData, cash);
  await saveReport(supabase, reportDate, snapshot, assets, activeKeys);
  console.log('✅ Narrativa guardada');

  // 6. Regenerar tabs/resumen.html
  const resumenHTML = generateResumenHTML(snapshot, readFileSync('tabs/resumen.html', 'utf8'));
  writeFileSync('tabs/resumen.html', resumenHTML, 'utf8');
  console.log('✅ tabs/resumen.html actualizado');

  // 7. Imprimir resumen de señales
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  SEÑALES DEL MERCADO');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  const emoji = { BUY:'🟢', HOLD:'🟡', WAIT:'🔴' };
  activeKeys.forEach(key => {
    const d = assets[key];
    if (d) {
      const e = emoji[d.signal] || '⚪';
      // `price` es number desde que lo impone el schema: hay que formatearlo
      // antes de alinear. Antes era string y se hacia padEnd directamente.
      const precio = typeof d.price === 'number'
        ? '$' + d.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: d.price < 1 ? 6 : 2 })
        : String(d.price ?? '—');
      console.log(`  ${e} ${key.toUpperCase().padEnd(9)} ${precio.padEnd(14)} ${String(d.change7d ?? '—').padEnd(9)} ${d.signal || 'HOLD'}`);
    }
  });
  if (analysisData.macro) {
    console.log(`\n  USD/COP: ${fmtTRM(analysisData.macro.usdcop)}`);
    console.log(`  Fear & Greed: ${analysisData.macro.fearGreed} — ${analysisData.macro.fearGreedLabel}`);
    console.log(`  BTC Dominance: ${analysisData.macro.btcDominance} · FED: ${analysisData.macro.fedrate}`);
  }
  console.log('\n  ACCIONES DEL MES:');
  (analysisData.actions || []).forEach(a => console.log(`  ${a.num}. ${a.text}`));

  // La publicacion de tabs/resumen.html la hace el workflow, no este script:
  // mezclar analisis y despliegue escondia el fallo del push en un catch que
  // solo avisaba.
  console.log('\n🌐 El dashboard carga el análisis desde Supabase al hacer login\n');

  console.log('✅ Análisis completado\n');
}

// Sólo ejecuta si se invoca directamente (`node analyze.js`), no al importarlo.
// Así el dry-run y los tests pueden leer MODEL y las funciones puras sin
// disparar un análisis real.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error('\n❌ Error fatal:', err.message);
    process.exit(1);
  });
}
