/**
 * demo-data.js
 * Datos ficticios del modo demo. Nada de esto es real.
 *
 * Las fechas se calculan desde HOY (hace N días), así el DCA del mes y la
 * gráfica siempre salen con sentido. Los ids son UUID, como en la base real:
 * un id numérico escondió el fallo del botón de editar.
 *
 * Incluye a propósito casos que hay que poder ver:
 *   - una compra hecha "de noche" (guardada con el día siguiente),
 *   - una compra con el precio mal escrito ($59.33 en vez de $59,330),
 *   - una venta, para el historial de ventas.
 */

import { hoyLocal } from './dates.js';

export const USUARIO_DEMO = { id: 'demo-user', email: 'demo@marketintel.local' };

const PRECIOS = {
  btc: 59300, eth: 1645, sol: 70.5, uni: 4.7,
  voo: 669.8, qqq: 651, nvda: 150.5, meta: 629, iren: 13.6,
};

const BASELINE = [
  ['btc',  0.0163,  85300, 'crypto', 'Bitcoin',  '₿', '#f7931a'],
  ['eth',  0.1736,  2538.58, 'crypto', 'Ethereum', 'Ξ', '#627eea'],
  ['sol',  4.179,   173.74, 'crypto', 'Solana',   '◎', '#9945ff'],
  ['uni',  30.68,   8.92,   'crypto', 'Uniswap',  'U', '#ff007a'],
  ['voo',  0.36947, 508.99, 'etf',    'VOO',      'V', '#00d4a0'],
  ['qqq',  0.15618, 533.7,  'etf',    'QQQ',      'Q', '#4d8fff'],
  ['nvda', 0,       0,      'stock',  'NVIDIA',   'N', '#76b900'],
  ['meta', 0,       0,      'stock',  'META',     'M', '#0081fb'],
  ['iren', 0,       0,      'stock',  'IREN',     'I', '#ff6b35'],
];

const CONTEXTO = {
  btc:  'BTC corrige tras el rally; el DCA mensual sigue siendo la forma disciplinada de acumular.',
  voo:  'VOO se mantiene cerca de maximos; sigue siendo la base diversificada del DCA de acciones.',
  qqq:  'QQQ retrocede junto a tecnologia; el aporte mensual compra mas unidades a menor precio.',
  nvda: 'NVDA consolida despues de un tramo fuerte; sin decision nueva este mes.',
};

function restarDias(hoy, n) {
  const d = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - n);
  return hoyLocal(d);
}

/** Todas las tablas que usa la app, listas para el cliente demo. */
export function crearDatosDemo(hoy = new Date()) {
  const u = USUARIO_DEMO.id;
  const dia = n => restarDias(hoy, n);

  const portfolio_baseline = BASELINE.map(([ticker, qty, cost_avg, type, label, icon, color]) => ({
    user_id: u, ticker, qty, cost_avg, type, label, icon, color, seed_price: PRECIOS[ticker],
  }));

  const compra = (n, fecha, ticker, tipo, qty, precio, extra = {}) => ({
    id: `de300000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    user_id: u, fecha, ticker: ticker.toUpperCase(), tipo,
    categoria: tipo === 'crypto' ? 'satelite' : 'core',
    numero_acciones: qty, precio_entrada: precio,
    inversion_monto: +(qty * precio).toFixed(2), comision: null, fecha_venta: null,
    ...extra,
  });

  const inv_journal = [
    compra(1,  '2025-01-28', 'nvda', 'stock',  1.10855, 119.11),
    compra(2,  dia(100), 'meta', 'stock',  0.2047,  586.94),
    compra(3,  dia(100), 'iren', 'stock',  1.19,    42.61),
    compra(4,  dia(100), 'qqq',  'etf',    0.056,   714.68),
    compra(5,  dia(55),  'meta', 'stock',  0.076,   651.97),
    compra(6,  dia(55),  'iren', 'stock',  1.02,    46.18),
    compra(7,  dia(55),  'qqq',  'etf',    0.066,   719.27),
    compra(8,  dia(33),  'btc',  'crypto', 0.00064, 78680),
    // DCA de BTC de este mes. Guardada "de noche": un día después de la real.
    compra(9,  dia(2),   'btc',  'crypto', 0.00085, 59100),
    // Precio mal escrito: $59.33 en vez de $59,330 (monto $0.15 en vez de ~$150).
    compra(10, dia(1),   'btc',  'crypto', 0.002533, 59.33),
    // Venta completa de una posición que ya no está en el baseline.
    {
      id: 'de300000-0000-4000-8000-000000000011', user_id: u,
      fecha: '2025-06-08', ticker: 'TSLA', tipo: 'stock', categoria: 'core',
      numero_acciones: 0.12903, precio_entrada: 302.24, inversion_monto: 39,
      precio_salida: 327.35, comision: 0.17, monto_neto: 42.07, ganancia_perdida_pct: 8.3,
      fecha_venta: dia(90), razon_venta: 'Toma de ganancias', tesis_inversion: null,
    },
  ];

  const filaHistorial = (n, haceDias, total, cripto, acciones, costBase) => {
    return {
      id: `de300000-0000-4000-9000-${String(n).padStart(12, '0')}`,
      user_id: u,
      report_date: dia(haceDias),
      portfolio_snapshot: {
        total, totalCrypto: cripto, totalStocks: acciones, cash: 120, costBase,
        pnl: +(total - 120 - costBase).toFixed(2),
        pnlPct: +(((total - 120 - costBase) / costBase) * 100).toFixed(2),
        analystOpinion: n === 4
          ? 'Portafolio con cripto en correccion y acciones estables. Mantener el DCA y no vender en perdida.'
          : '',
        riskProfile: 'Moderado-Agresivo',
        macro: {
          usdcop: 3498.46, fedrate: '4.25%-4.50%', btcDominance: '57.7%',
          fearGreed: 31, fearGreedLabel: 'Miedo',
          narrative: 'Mercado cauteloso por expectativas de tasas; los datos de ejemplo no reflejan el mercado real.',
        },
        actions: n === 4
          ? [{ num: '01', text: 'Ejecutar el DCA mensual de 50 USD en BTC.' },
             { num: '02', text: 'Asignar los 50 USD de acciones a QQQ este mes.' }]
          : [],
        newOpportunities: [], upcomingEvents: [],
        watchlist: [
          { ticker: 'schd', signal: 'WAIT', note: 'Dato de ejemplo: esperar una correccion antes de entrar.' },
          { ticker: 'vti', signal: 'BUY', note: 'Dato de ejemplo: mercado total de EE. UU. en un solo ETF.' },
        ],
        watchPrices: { schd: { price: 31.2, change7d: '-0.8%' } },
      },
    };
  };

  const portfolio_history = [
    filaHistorial(1, 95, 3380, 2150, 1110, 3150),
    filaHistorial(2, 65, 3520, 2290, 1110, 3270),
    filaHistorial(3, 35, 3240, 2010, 1110, 3480),
    filaHistorial(4, 4,  3160, 1890, 1150, 3640),
  ];
  const ultimo = portfolio_history[3];

  const portfolio_assets = Object.entries(PRECIOS).map(([asset_key, price]) => ({
    id: `de300000-0000-4000-a000-${asset_key.padEnd(12, '0')}`,
    report_id: ultimo.id, asset_key,
    price: '$' + price, price_num: price,
    change_7d: asset_key === 'btc' ? '-1.5%' : '+0.4%',
    signal: ['btc', 'qqq'].includes(asset_key) ? 'BUY' : 'HOLD',
    context: CONTEXTO[asset_key] ?? null,
  }));

  return {
    portfolio_baseline,
    portfolio_cash: [{ user_id: u, amount: 120 }],
    inv_journal,
    portfolio_history,
    portfolio_assets,
  };
}
