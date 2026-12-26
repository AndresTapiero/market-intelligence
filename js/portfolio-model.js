// portfolio-model.js — Todo el cálculo financiero, en funciones puras.
//
// Sin DOM, sin `window`, sin Supabase: todo entra por parámetros y sale por
// el valor de retorno. Esa es la razón de existir del archivo — es lo que
// hace el proyecto testeable.

import { parseFechaLocal } from './dates.js';
//
// Antes el bucle "recorrer ASSET_DATA, cruzar con EXISTING_ASSETS y acumular
// valor y coste por categoría" estaba reescrito, con variaciones sutiles, en
// seis sitios: app.js (_renderPortfolioChart, _updateAnalisisTab,
// _updateResumenCards, _updateStickyBar) y portfolio-ui.js (renderPnl,
// renderComp). Seis lugares que podían divergir con cualquier cambio de regla.
//
// analyze.js importa este mismo módulo, así que el reporte mensual y el
// dashboard no pueden discrepar por construcción.

/** Un activo cuenta como acción/ETF si no es cripto. */
export const esEquity = tipo => tipo === 'stock' || tipo === 'etf';

/**
 * Costo promedio ponderado tras una compra. La comisión entra en el costo,
 * no en la cantidad: pagas más por las mismas unidades.
 */
export function weightedCostAvg(prevQty, prevCostAvg, addQty, addPrice, fee = 0) {
  const costoTotal = addQty * addPrice + fee;
  const nuevaQty   = prevQty + addQty;
  if (nuevaQty <= 0) return 0;
  if (prevQty <= 0)  return costoTotal / addQty;
  return (prevQty * prevCostAvg + costoTotal) / nuevaQty;
}

/** P&L de una venta. La comisión se resta del bruto. */
export function sellPnl(qty, price, costAvg, fee = 0) {
  const bruto = qty * price;
  const neto  = bruto - fee;
  const costo = qty * costAvg;
  const pnl   = neto - costo;
  return {
    bruto, neto, costo, pnl,
    pnlPct: costo > 0 ? (pnl / costo) * 100 : 0,
  };
}

/**
 * Reconstruye las posiciones aplicando el journal sobre el baseline.
 *
 * Es idempotente por diseño: `baseline` no se muta y el resultado depende sólo
 * de los argumentos. Llamarla N veces con lo mismo da lo mismo — lo contrario
 * causaba que las cantidades se duplicaran en cada sincronización.
 *
 * @param {object} baseline - clave → {qty, costAvg, type, label}
 * @param {Array}  journal  - filas de inv_journal
 */
export function applyJournal(baseline, journal) {
  const out = {};
  for (const [k, a] of Object.entries(baseline ?? {})) out[k] = { ...a };

  // Orden cronológico: el costo promedio ponderado depende de la secuencia.
  const filas = [...(journal ?? [])].sort(
    (a, b) => new Date(a.fecha ?? 0) - new Date(b.fecha ?? 0)
  );

  for (const row of filas) {
    const ticker = String(row.ticker ?? '').toLowerCase();
    if (!ticker) continue;

    const qty   = parseFloat(row.numero_acciones) || 0;
    const price = parseFloat(row.precio_entrada)  || 0;
    const esVenta = !!row.fecha_venta;

    if (esVenta) {
      // Una venta resta cantidad y NO altera el costo promedio: lo que queda
      // se compró al mismo precio medio que antes.
      if (out[ticker]) out[ticker].qty = Math.max(0, out[ticker].qty - qty);
      continue;
    }

    if (out[ticker]) {
      out[ticker].costAvg = weightedCostAvg(out[ticker].qty, out[ticker].costAvg, qty, price);
      out[ticker].qty     = out[ticker].qty + qty;
    } else {
      out[ticker] = {
        qty, costAvg: price,
        type:  row.tipo || 'crypto',
        label: ticker.toUpperCase(),
        fundamento: '',
      };
    }
  }
  return out;
}

/**
 * Calcula todos los agregados del portafolio de una sola vez.
 *
 * @param {object} holdings - salida de applyJournal
 * @param {object} prices   - clave → precio actual (número)
 * @param {number} cash
 */
export function computePortfolio(holdings, prices = {}, cash = 0) {
  const efectivo = Number(cash) || 0;
  const byAsset = [];

  for (const [key, h] of Object.entries(holdings ?? {})) {
    // Un activo sin unidades no existe para ningún agregado.
    if (!h || !(h.qty > 0)) continue;

    const price   = Number(prices[key]);
    const precio  = Number.isFinite(price) && price > 0 ? price : 0;
    const costAvg = Number(h.costAvg) || 0;
    const cost    = h.qty * costAvg;
    const market  = h.qty * precio;
    const pnl     = market - cost;

    byAsset.push({
      key,
      ticker: key.toUpperCase(),
      label:  h.label || key.toUpperCase(),
      type:   h.type,
      qty:    h.qty,
      costAvg, price: precio, cost, market, pnl,
      // Sin costo no hay porcentaje posible: 0 en vez de NaN o Infinity.
      pnlPct: cost > 0 ? (pnl / cost) * 100 : 0,
    });
  }

  byAsset.sort((a, b) => b.market - a.market);

  const acumular = filtro => {
    const items  = byAsset.filter(filtro);
    const market = items.reduce((s, a) => s + a.market, 0);
    const cost   = items.reduce((s, a) => s + a.cost, 0);
    const pnl    = market - cost;
    return { market, cost, pnl, pnlPct: cost > 0 ? (pnl / cost) * 100 : 0, count: items.length };
  };

  const crypto = acumular(a => a.type === 'crypto');
  const stocks = acumular(a => esEquity(a.type));

  const market = crypto.market + stocks.market;
  const cost   = crypto.cost + stocks.cost;
  const pnl    = market - cost;
  const grandTotal = market + efectivo;

  // El porcentaje de asignación es sobre lo INVERTIDO, no sobre el total con
  // cash: unos objetivos que suman 100% serían inalcanzables por definición si
  // el cash entrara en el denominador. El cash se reporta aparte, sobre el
  // gran total, que es como tiene sentido leerlo.
  const valorDe = filtro => byAsset.filter(filtro).reduce((s, a) => s + a.market, 0);
  const pctDe   = v => (market > 0 ? (v / market) * 100 : 0);

  return {
    totals: {
      market, cost, pnl,
      pnlPct: cost > 0 ? (pnl / cost) * 100 : 0,
      cash: efectivo,
      grandTotal,
    },
    byType: { crypto, stocks },
    byAsset,
    ratios: {
      cryptoPct: market > 0 ? (crypto.market / market) * 100 : 0,
      stocksPct: market > 0 ? (stocks.market / market) * 100 : 0,
    },
    // BTC y ETH tienen objetivo propio; `alt` es todo el resto de cripto.
    allocation: {
      btc:   pctDe(valorDe(a => a.key === 'btc')),
      eth:   pctDe(valorDe(a => a.key === 'eth')),
      alt:   pctDe(valorDe(a => a.type === 'crypto' && a.key !== 'btc' && a.key !== 'eth')),
      etf:   pctDe(valorDe(a => a.type === 'etf')),
      stock: pctDe(valorDe(a => a.type === 'stock')),
      cash:  grandTotal > 0 ? (efectivo / grandTotal) * 100 : 0,
    },
  };
}

// ─── ASIGNACIÓN OBJETIVO ──────────────────────────────────────────────────────
// Estrategia: girar hacia renta variable y concentrar la cripto en BTC y ETH.
// Las altcoins quedan en salida gradual (5%), sin forzar ventas.
// Suman 100% porque se miden sobre lo invertido, no sobre el total con cash.
export const ALLOCATION_TARGETS = [
  { key: 'stock', label: 'Acciones indiv.', target: 35, color: '#4d8fff' },
  { key: 'etf',   label: 'ETFs',            target: 25, color: '#00d4a0' },
  { key: 'btc',   label: 'Bitcoin',         target: 25, color: '#f7931a' },
  { key: 'eth',   label: 'Ethereum',        target: 10, color: '#627eea' },
  { key: 'alt',   label: 'Altcoins',        target:  5, color: '#8b6dff' },
];

// ─── DCA ──────────────────────────────────────────────────────────────────────
// La estrategia: $50 en BTC y $50 en acciones cada mes. `dia` es cuándo toca.
export const DCA_TARGETS = [
  { id: 'btc',     label: 'DCA Bitcoin',  icon: '₿',  color: '#f7931a', tickers: ['btc'],               monto: 50, dia: 1  },
  { id: 'stocks',  label: 'DCA Acciones', icon: '📈', color: '#00d4a0', tickers: ['voo', 'qqq'],        monto: 50, dia: 30 },
];

/** Primer día del mes de `fecha`, en horario local. */
const inicioDeMes = fecha => new Date(fecha.getFullYear(), fecha.getMonth(), 1);

/**
 * Estado del DCA del mes en curso, derivado del journal.
 *
 * Antes el tracker mostraba "$50 USD / mes", "Próximo: agosto 1, 2026" y unos
 * contadores "+4 / $200" escritos a mano que nunca se movían. Ahora sale de las
 * compras reales: si este mes ya pusiste los $50, la ficha se marca cumplida.
 *
 * @param {Array}  journal  filas de inv_journal
 * @param {Date}   hoy
 * @param {Array}  targets  por defecto DCA_TARGETS
 */
export function dcaStatus(journal, hoy = new Date(), targets = DCA_TARGETS) {
  const desde = inicioDeMes(hoy);

  const delMes = (journal ?? []).filter(row => {
    if (row.fecha_venta) return false;            // las ventas no cuentan como DCA
    const f = parseFechaLocal(row.fecha);
    return !Number.isNaN(+f) && f >= desde && f <= hoy;
  });

  return targets.map(t => {
    const invertido = delMes
      .filter(r => t.tickers.includes(String(r.ticker ?? '').toLowerCase()))
      .reduce((s, r) => {
        const monto = parseFloat(r.inversion_monto);
        if (Number.isFinite(monto)) return s + monto;
        // Fallback si falta inversion_monto: cantidad × precio
        return s + (parseFloat(r.numero_acciones) || 0) * (parseFloat(r.precio_entrada) || 0);
      }, 0);

    const completo = invertido >= t.monto;
    return {
      ...t,
      invertido,
      completo,
      falta: Math.max(0, t.monto - invertido),
      // Parcial: puso algo pero no lo suficiente.
      parcial: invertido > 0 && !completo,
      proxima: proximaFecha(t.dia, hoy, completo),
    };
  });
}

/**
 * Próxima fecha en que toca un DCA.
 *
 * Si ya está cumplido este mes, apunta al mes siguiente. `dia` se recorta al
 * último día real del mes, para que "día 30" funcione en febrero.
 */
export function proximaFecha(dia, hoy = new Date(), yaCumplido = false) {
  const candidato = mes => {
    const ultimo = new Date(hoy.getFullYear(), mes + 1, 0).getDate();
    return new Date(hoy.getFullYear(), mes, Math.min(dia, ultimo));
  };

  let f = candidato(hoy.getMonth());
  if (yaCumplido || f < new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate())) {
    f = candidato(hoy.getMonth() + 1);
  }
  return f;
}

/**
 * Eventos futuros ordenados: los del DCA (calculados aquí) más los de mercado
 * que trae el análisis mensual.
 *
 * @param {Array} dca            salida de dcaStatus
 * @param {Array} eventosMercado [{ fecha: 'YYYY-MM-DD', tipo, texto }]
 * @param {Date}  hoy
 * @param {number} limite
 */
export function upcomingEvents(dca = [], eventosMercado = [], hoy = new Date(), limite = 5) {
  const hoySinHora = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());

  const deDca = dca.map(t => ({
    fecha: t.proxima,
    tipo:  'dca',
    texto: `${t.label} $${t.monto}`,
    color: t.color,
  }));

  const deMercado = (eventosMercado ?? [])
    .map(e => {
      const f = new Date(e.fecha + 'T00:00:00');
      return Number.isNaN(+f) ? null : { fecha: f, tipo: e.tipo || 'evento', texto: e.texto, color: null };
    })
    .filter(Boolean);

  return [...deDca, ...deMercado]
    .filter(e => e.fecha >= hoySinHora)
    .sort((a, b) => a.fecha - b.fecha)
    .slice(0, limite);
}

// ─── HISTORIAL MENSUAL ────────────────────────────────────────────────────────
/**
 * Convierte los reportes crudos de portfolio_history en filas listas para
 * mostrar: un mes, su P&L de ese momento, y cuánto cambió desde el mes
 * anterior.
 *
 * El dato ya se guarda en cada reporte desde siempre (`pnl`, `pnlPct` en
 * portfolio_snapshot) — analyze.js los calcula cada mes y nunca se
 * mostraron en ningún lado. No hay que tocar Supabase para tener esto: sólo
 * leer lo que ya está.
 *
 * `pnl`/`pnlPct` aquí es SIEMPRE contra el costo base (lo mismo que muestra
 * el card "Resultado P&L" del Resumen), no la variación del total entre
 * meses — eso confundiría ganancia real con dinero nuevo metido por DCA.
 *
 * @param {Array} historicalReports - salida de loadHistoricalReports(),
 *   se asume ordenado por report_date DESCENDENTE (más reciente primero).
 */
export function monthlyHistory(historicalReports = []) {
  const filas = (historicalReports ?? [])
    .map(r => {
      const s = r?.portfolio_snapshot;
      const total = Number(s?.total);
      if (!s || !Number.isFinite(total)) return null;

      const pnl    = Number(s.pnl);
      const pnlPct = Number(s.pnlPct);

      return {
        reportDate:  r.report_date,
        total,
        cash:        Number(s.cash) || 0,
        totalCrypto: Number(s.totalCrypto) || 0,
        totalStocks: Number(s.totalStocks) || 0,
        pnl:         Number.isFinite(pnl) ? pnl : null,
        pnlPct:      Number.isFinite(pnlPct) ? pnlPct : null,
      };
    })
    .filter(Boolean);

  // Más reciente primero, sin asumir el orden de entrada.
  filas.sort((a, b) => new Date(b.reportDate) - new Date(a.reportDate));

  // Cambio de valor total respecto al mes anterior (el de la fila de abajo,
  // que es más viejo). Aparte del P&L contra costo — sirve para ver de un
  // vistazo si el portafolio creció o se contrajo mes a mes, con DCA incluido.
  for (let i = 0; i < filas.length; i++) {
    const anterior = filas[i + 1];
    filas[i].deltaVsMesAnterior = anterior ? filas[i].total - anterior.total : null;
  }

  return filas;
}

/** Mapa clave → precio a partir de la lista de metadatos de mercado. */
export function pricesFromAssetData(assetData = []) {
  const out = {};
  for (const a of assetData) {
    const p = Number(a?.price);
    if (a?.ticker && Number.isFinite(p) && p > 0) out[a.ticker.toLowerCase()] = p;
  }
  return out;
}

// ─── VALIDACIÓN DE UNA COMPRA/VENTA ───────────────────────────────────────────
/**
 * ¿El precio digitado es creíble frente al último precio conocido del activo?
 * Devuelve null si lo es, o { tipo, desvio, mensaje } para pedir confirmación.
 *
 * Nació del META de octubre de 2026: se registraron 744 acciones a $0.0402 en
 * vez de 0.0402 a $744 — cantidad y precio intercambiados. El monto
 * ($29.91) era correcto, así que validar el monto no lo atrapaba, y el
 * portafolio saltó a $565.000. Por eso se compara contra el precio del
 * activo, y se reconoce el intercambio de forma explícita.
 *
 * Solo advierte, no bloquea: entre reportes un precio real puede moverse
 * mucho, y bloquear impediría registrar una compra verdadera.
 */
export function checkTradePrice({ price, qty, refPrice, type }) {
  if (!(refPrice > 0) || !(price > 0)) return null;

  const limite = type === 'crypto' ? 0.6 : 0.35;
  const desvio = price / refPrice - 1;
  if (Math.abs(desvio) <= limite) return null;

  const fmt = v => '$' + (v >= 1 ? v.toFixed(2) : v.toPrecision(3));
  const pct = Math.round(Math.abs(desvio) * 100);

  if (qty > 0 && Math.abs(qty / refPrice - 1) <= limite) {
    return {
      tipo: 'invertido', desvio,
      mensaje: `Parece que la cantidad y el precio están invertidos: precio ${fmt(price)}, ` +
               `cantidad ${qty}, y el activo cotiza cerca de ${fmt(refPrice)}. ¿Registrar así de todos modos?`,
    };
  }
  // 59.330 con punto de miles lo lee el campo numérico como 59.33. Es el error
  // más probable cuando el precio queda ~1000 veces por debajo del real.
  if (Math.abs(price * 1000 / refPrice - 1) <= limite) {
    return {
      tipo: 'miles', desvio, sugerido: price * 1000,
      mensaje: `El precio ${fmt(price)} es unas 1000 veces menor que el del activo (${fmt(refPrice)}). ` +
               `¿Quisiste escribir ${fmt(price * 1000)}? El punto de miles se lee como decimal.`,
    };
  }
  return {
    tipo: 'lejos', desvio,
    mensaje: `El precio ${fmt(price)} está ${pct}% ${desvio > 0 ? 'por encima' : 'por debajo'} ` +
             `del último precio conocido (${fmt(refPrice)}). ¿Es correcto?`,
  };
}

/**
 * Compras YA guardadas cuyo precio es de otro orden de magnitud que el del
 * activo (más de 8 veces arriba o abajo). Banda ancha a propósito: una compra
 * legítima puede estar muy lejos del precio de hoy (IREN a $46 cotiza a $13.6,
 * 3.4×), y avisar de eso sería ruido. Lo que se busca es $59.33 en vez de
 * $59,330, no una compra que salió mal.
 *
 * @param {Array}    filas      filas de inv_journal (solo compras)
 * @param {Function} precioDe   ticker en minúscula → último precio conocido
 */
export function comprasSospechosas(filas, precioDe) {
  const salida = [];
  for (const f of filas ?? []) {
    const precio = parseFloat(f.precio_entrada);
    const qty = parseFloat(f.numero_acciones);
    const ref = Number(precioDe(String(f.ticker ?? '').toLowerCase()));
    if (!(precio > 0) || !(ref > 0)) continue;

    const razon = precio / ref;
    if (razon <= 8 && razon >= 1 / 8) continue;

    let sugerido = null, motivo = 'lejos';
    if (qty > 0 && Math.abs(qty / ref - 1) <= 0.6) { motivo = 'invertido'; }
    else if (Math.abs(precio * 1000 / ref - 1) <= 0.6) { motivo = 'miles'; sugerido = precio * 1000; }

    salida.push({ id: f.id, ticker: String(f.ticker).toUpperCase(), fecha: f.fecha, precio, qty, ref, motivo, sugerido });
  }
  return salida;
}

// ─── EDICIÓN DE UNA COMPRA ────────────────────────────────────────────────────
/**
 * Campos de inv_journal para una compra editada. Misma regla que recordBuy:
 * el costo total es cantidad × precio + comisión y precio_entrada es el precio
 * EFECTIVO (total / cantidad), que es lo que usa el costo promedio.
 * Devuelve { fields } o { error }.
 */
export function editBuyFields({ qty, price, commission = 0, fecha }) {
  const q = Number(qty);
  const p = Number(price);
  const c = Number(commission) || 0;
  if (!(q > 0) || !(p > 0)) return { error: 'La cantidad y el precio deben ser mayores que cero.' };
  if (c < 0) return { error: 'La comisión no puede ser negativa.' };

  const f = parseFechaLocal(fecha);
  const [y, m, d] = String(fecha ?? '').split('-').map(Number);
  if (Number.isNaN(+f) || f.getFullYear() !== y || f.getMonth() + 1 !== m || f.getDate() !== d) {
    return { error: 'La fecha no es válida.' };
  }

  const total = Math.round((q * p + c) * 1e8) / 1e8;   // sin ruido de coma flotante
  return {
    fields: {
      fecha: String(fecha).slice(0, 10),
      numero_acciones: q,
      precio_entrada: total / q,
      inversion_monto: total,
      comision: c > 0 ? c : null,
    },
  };
}

/** Fila de inv_journal → valores del formulario de edición (inversa de editBuyFields). */
export function buyRowToForm(row) {
  const qty = parseFloat(row?.numero_acciones) || 0;
  const monto = parseFloat(row?.inversion_monto);
  const commission = parseFloat(row?.comision) || 0;
  const entrada = parseFloat(row?.precio_entrada) || 0;
  // Sin comisión, precio_entrada ya ES el precio digitado. Derivarlo del monto
  // (redondeado a centavos) daría 744.029851 donde se escribió 744.03.
  const price = commission === 0 && entrada > 0
    ? entrada
    : qty > 0 && Number.isFinite(monto) ? (monto - commission) / qty : entrada;
  return { fecha: String(row?.fecha ?? '').slice(0, 10), qty, price: +price.toFixed(6), commission };
}

/**
 * Acciones recomendadas del último reporte, ordenadas por lo que hay que hacer.
 * Grupos: 'hacer' (acción concreta), 'evitar' (reglas de "no..."), 'seguir'
 * (revisar/mantener). Las de DCA llevan el estado real del mes (hecho,
 * parcial, pendiente) sacado de las compras, así la lista cambia sola al
 * registrar una compra o al llegar un reporte nuevo.
 */
export function planDeAcciones(actions, dca = []) {
  const quitar = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const items = (actions ?? []).map((a, i) => {
    const texto = String(a?.text ?? '').trim();
    const t = quitar(texto);
    let grupo = 'hacer';
    if (/^(no |evitar|nunca)/.test(t) || /\bno (abrir|comprar|vender)\b/.test(t)) grupo = 'evitar';
    else if (/^(revisar|mantener|vigilar|seguir)/.test(t)) grupo = 'seguir';
    let estado = null;
    if (grupo !== 'evitar' && /\bdca\b|mensual|asignar|ejecutar|comprar|\busd\b/.test(t)) {
      const objetivo = /\bbtc\b|bitcoin/.test(t) ? 'btc' : /\b(qqq|voo|acciones)\b/.test(t) ? 'stocks' : null;
      const d = dca.find(x => x.id === objetivo);
      if (d) estado = { id: d.id, completo: d.completo, parcial: d.parcial, invertido: d.invertido, falta: d.falta, monto: d.monto };
    }
    if (estado) grupo = 'hacer'; // el DCA pendiente siempre es de hacer, aunque diga "mantener"
    return { num: a?.num ?? String(i + 1).padStart(2, '0'), texto, grupo, estado };
  }).filter(x => x.texto);
  const orden = { hacer: 0, evitar: 1, seguir: 2 };
  return items.sort((a, b) => (a.estado?.completo ? 1 : 0) - (b.estado?.completo ? 1 : 0) || orden[a.grupo] - orden[b.grupo]);
}

/**
 * Alertas de caídas y de datos viejos, calculadas por código (no por el modelo).
 * Cada alerta dice qué dice el plan, para guiar y no solo alarmar: el perfil
 * prohíbe vender con pérdida y manda mantener el DCA.
 *
 * Umbrales: cripto es más volátil que acciones/ETF, así que tiene los suyos.
 *   cripto 7d: aviso ≤ -15 %, fuerte ≤ -25 %   |   acciones/ETF 7d: ≤ -8 %, ≤ -15 %
 *   portafolio vs reporte anterior: aviso ≤ -10 %, fuerte ≤ -20 %
 *   reporte con más de 35 días: aviso de datos viejos
 *
 * @param {{byAsset:Array, total:number, totalAnterior:number, change:Object,
 *          reportDate:string, hoy?:Date}} d
 */
export function alertasDeCaidas({ byAsset = [], total, totalAnterior, change = {}, reportDate, hoy = new Date() }) {
  const alertas = [];
  const pct = v => parseFloat(String(v ?? '').replace('%', '').replace('+', ''));
  const regla = 'El plan: no vender con pérdida y mantener el DCA.';

  for (const a of byAsset) {
    const c = pct(change[a.key]);
    if (!Number.isFinite(c) || a.market <= 0) continue;
    const cripto = a.type === 'crypto';
    const [aviso, fuerte] = cripto ? [-15, -25] : [-8, -15];
    if (c <= aviso) {
      alertas.push({ nivel: c <= fuerte ? 'fuerte' : 'aviso', clave: a.key,
        texto: `${String(a.key).toUpperCase()} cae ${c.toFixed(1)}% en 7 días. ${regla}` });
    }
  }

  const t = Number(total), ant = Number(totalAnterior);
  if (t > 0 && ant > 0) {
    const v = (t / ant - 1) * 100;
    if (v <= -10) {
      alertas.push({ nivel: v <= -20 ? 'fuerte' : 'aviso', clave: 'portafolio',
        texto: `El portafolio está ${v.toFixed(1)}% frente al reporte anterior. ${regla}` });
    }
  }

  const f = parseFechaLocal(reportDate);
  if (!Number.isNaN(+f)) {
    const dias = Math.floor((hoy - f) / 86400000);
    if (dias > 35) {
      alertas.push({ nivel: 'aviso', clave: 'reporte',
        texto: `El último reporte tiene ${dias} días: los cambios de 7 días y las alertas pueden no reflejar el mercado de hoy.` });
    }
  }
  return alertas.sort((a, b) => (a.nivel === 'fuerte' ? 0 : 1) - (b.nivel === 'fuerte' ? 0 : 1));
}

/** Categorías por debajo de su objetivo, de mayor a menor brecha (pp). */
export function brechasDeAsignacion(allocation, minimo = 0) {
  return ALLOCATION_TARGETS
    .map(t => ({ ...t, actual: allocation?.[t.key] ?? 0, diff: t.target - (allocation?.[t.key] ?? 0) }))
    .filter(t => t.diff > minimo)
    .sort((a, b) => b.diff - a.diff);
}

/**
 * Serie de la gráfica de evolución: valor de los activos y capital invertido
 * en cada reporte, más el punto de hoy. Las dos SIN cash, para que la distancia
 * entre ellas sea exactamente el P&L de la tarjeta. La gráfica anterior usaba
 * el total y mostraba "% desde inicio": mezclaba aportes con rendimiento.
 *
 * `invertido` es null si el reporte no permite saberlo (no se inventa).
 *
 * @param {Array} reports  salida de loadHistoricalReports()
 * @param {{fecha:string, valor:number, invertido:number}} [ahora]
 * @returns {Array<{fecha:string,t:number,valor:number,invertido:?number,hoy:boolean}>}
 */
export function serieEvolucion(reports = [], ahora = null) {
  const num = v => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const porFecha = new Map();
  for (const r of reports ?? []) {
    const s = r?.portfolio_snapshot;
    const fecha = String(r?.report_date ?? '').slice(0, 10);
    const t = +parseFechaLocal(fecha);
    const total = num(s?.total);
    if (Number.isNaN(t) || !(total > 0)) continue;
    const valor = total - (num(s.cash) || 0);
    if (!(valor > 0)) continue;
    let inv = num(s.costBase);
    if (!(inv > 0)) inv = valor - num(s.pnl);   // reportes viejos sin costBase
    porFecha.set(fecha, { fecha, t, valor, invertido: inv > 0 ? inv : null, hoy: false });
  }
  if (ahora && ahora.valor > 0) {
    porFecha.set(ahora.fecha, {
      fecha: ahora.fecha, t: +parseFechaLocal(ahora.fecha), valor: ahora.valor,
      invertido: ahora.invertido > 0 ? ahora.invertido : null, hoy: true,
    });
  }
  return [...porFecha.values()].sort((a, b) => a.t - b.t);
}

/**
 * Tramos entre las dos líneas, partidos donde se cruzan, para pintar ganancia
 * y pérdida por separado. Cada tramo: { signo: 1|-1, puntos: [{t, valor, invertido}] }.
 */
export function tramosResultado(serie = []) {
  const tramos = [];
  const agregar = (signo, a, b) => {
    const ult = tramos[tramos.length - 1];
    if (ult && ult.signo === signo && ult.puntos[ult.puntos.length - 1] === a) ult.puntos.push(b);
    else tramos.push({ signo, puntos: [a, b] });
  };
  for (let i = 1; i < serie.length; i++) {
    const a = serie[i - 1], b = serie[i];
    if (a.invertido === null || b.invertido === null) continue;
    const da = a.valor - a.invertido, db = b.valor - b.invertido;
    if (da * db < 0) {
      const f = da / (da - db);
      const v = a.valor + (b.valor - a.valor) * f;
      const cruce = { t: a.t + (b.t - a.t) * f, valor: v, invertido: v };
      agregar(Math.sign(da), a, cruce);
      agregar(Math.sign(db), cruce, b);
    } else {
      agregar(Math.sign(da || db) || 1, a, b);
    }
  }
  return tramos;
}

/** Marcas "redondas" (1, 2, 2.5, 5 × 10ⁿ) dentro de [min, max]. */
export function marcasEje(min, max, n = 4) {
  const bruto = (max - min) / n;
  if (!(bruto > 0)) return [];
  const mag = 10 ** Math.floor(Math.log10(bruto));
  const paso = [1, 2, 2.5, 5, 10].map(m => m * mag).find(p => p >= bruto);
  const out = [];
  for (let k = Math.ceil(min / paso); k * paso <= max; k++) out.push(k * paso);
  return out;
}

/**
 * Score de salud (0–10) con reglas a la vista. Antes era un "9.5 Saludable"
 * escrito en el HTML que nunca cambiaba.
 *
 *   Balance   4 pts  pierde todo si 50 pp del portafolio están fuera del
 *                    objetivo de asignación (ALLOCATION_TARGETS)
 *   Resultado 3 pts  completos sin pérdida; 0 con -50 % o peor
 *   DCA       3 pts  proporcional a lo aportado. Solo cuentan los que ya
 *                    tocaban este mes: no se castiga uno que aún no vence.
 *
 * Si ningún DCA ha vencido, la nota se calcula sobre los otros 7 puntos.
 * @returns {null|{nota:number, nivel:string, partes:Array}} null sin posiciones
 */
export function scoreSalud(portfolio, dca = [], hoy = new Date()) {
  const { totals, allocation } = portfolio ?? {};
  if (!(totals?.market > 0)) return null;
  const limitar = x => Math.max(0, Math.min(1, x));

  const fuera = ALLOCATION_TARGETS.reduce((s, t) => s + Math.abs((allocation?.[t.key] ?? 0) - t.target), 0) / 2;
  const partes = [
    { id: 'balance', max: 4, puntos: 4 * limitar(1 - fuera / 50), fuera },
    { id: 'resultado', max: 3, puntos: 3 * limitar(1 + Math.min(0, totals.pnlPct) / 50), pnlPct: totals.pnlPct },
  ];

  const ultimoDia = new Date(hoy.getFullYear(), hoy.getMonth() + 1, 0).getDate();
  const vencidos = dca.filter(d => d.completo || hoy.getDate() >= Math.min(d.dia, ultimoDia));
  if (vencidos.length) {
    const avance = vencidos.reduce((s, d) => s + limitar(d.invertido / d.monto), 0) / vencidos.length;
    partes.push({ id: 'dca', max: 3, puntos: 3 * avance });
  }

  const max = partes.reduce((s, p) => s + p.max, 0);
  const nota = Math.round((partes.reduce((s, p) => s + p.puntos, 0) / max) * 100) / 10;
  return { nota, nivel: nota >= 7.5 ? 'bueno' : nota >= 5 ? 'medio' : 'bajo', partes };
}

/** Categoría de ALLOCATION_TARGETS a la que pertenece un activo. */
export function categoriaDe(key, type) {
  const k = String(key).toLowerCase();
  if (k === 'btc' || k === 'eth') return k;
  return type === 'etf' || type === 'stock' ? type : 'alt';
}

/** Cantidad que se compra con un monto (sin comisión). 0 si falta algún dato. */
export const cantidadPorMonto = (monto, precio) =>
  (monto > 0 && precio > 0 ? Math.round((monto / precio) * 1e10) / 1e10 : 0);

/**
 * Qué cambia si se registra esta compra: cash, asignación, DCA del mes y
 * reglas del plan. No decide nada: es lo que se muestra antes de confirmar.
 *
 * @param {object} compra {key, type, qty, price, fee, fecha}
 */
export function impactoCompra({ holdings = {}, prices = {}, cash = 0, journal = [], compra, hoy = new Date() }) {
  const { type, qty, price, fee = 0, fecha } = compra;
  const key = String(compra.key).toLowerCase();
  const total = qty * price + fee;
  const previo = holdings[key];
  const tipo = previo?.type ?? type;
  const p = prices[key] > 0 ? prices : { ...prices, [key]: price };
  const despues = {
    ...holdings,
    [key]: {
      ...previo, type: tipo, qty: (previo?.qty || 0) + qty,
      costAvg: weightedCostAvg(previo?.qty || 0, previo?.costAvg || 0, qty, price, fee),
    },
  };

  const cat = categoriaDe(key, tipo);
  const meta = ALLOCATION_TARGETS.find(t => t.key === cat);
  const asignacion = {
    label: meta.label, objetivo: meta.target,
    antes: computePortfolio(holdings, p).allocation[cat],
    despues: computePortfolio(despues, p).allocation[cat],
  };

  const avisos = [];
  if (cat === 'alt') {
    avisos.push(previo?.qty > 0
      ? 'Tu plan mantiene las altcoins sin añadir más.'
      : 'Tu plan dice no comprar altcoins nuevas.');
  }

  // El DCA solo aplica si el activo es del plan y la compra cae en este mes.
  let dca = null;
  const objetivo = DCA_TARGETS.find(t => t.tickers.includes(key));
  if (objetivo) {
    const estado = filas => dcaStatus(filas, hoy, [objetivo])[0];
    const a = estado(journal);
    const d = estado([...journal, { ticker: key, fecha, inversion_monto: total }]);
    dca = { label: objetivo.label, monto: objetivo.monto, invertido: d.invertido,
            estado: d.invertido === a.invertido ? 'otro-mes' : a.completo ? 'extra' : d.completo ? 'completa' : 'parcial' };
  }

  // El DCA del mes es parte del plan aunque la categoría ya esté pasada.
  const esDca = dca?.estado === 'completa' || dca?.estado === 'parcial';
  if (cat !== 'alt' && !esDca && asignacion.antes > meta.target) {
    avisos.push(`${meta.label} ya pesa ${asignacion.antes.toFixed(0)}% y tu objetivo es ${meta.target}%.`);
  }

  return {
    total, asignacion, avisos, dca,
    cantidadTotal: despues[key].qty, costoPromedio: despues[key].costAvg,
    cashDespues: cash - total, falta: Math.max(0, Math.round((total - cash) * 100) / 100),
  };
}

/** Lo que un movimiento guardado movió en el cash: compra negativa, venta positiva. */
export function efectoEnCash(row) {
  const qty = parseFloat(row?.numero_acciones) || 0;
  const monto = parseFloat(row?.inversion_monto);
  if (!row?.fecha_venta) return -(Number.isFinite(monto) ? monto : qty * (parseFloat(row?.precio_entrada) || 0));
  const neto = parseFloat(row.monto_neto);
  if (Number.isFinite(neto)) return neto;
  const bruto = Number.isFinite(monto) ? monto : qty * (parseFloat(row.precio_salida) || 0);
  return bruto - (parseFloat(row.comision) || 0);
}
