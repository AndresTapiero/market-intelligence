/**
 * app.js
 * Facade Pattern - Orquestador principal
 * Coordina todos los servicios y expone interfaz simple al HTML
 */

import { SUPABASE_CONFIG } from './config.js';
import { BaselineService } from './baseline-service.js';
import { computePortfolio, pricesFromAssetData, dcaStatus, upcomingEvents, ALLOCATION_TARGETS, monthlyHistory, planDeAcciones, alertasDeCaidas, brechasDeAsignacion, serieEvolucion, scoreSalud, checkTradePrice, efectoEnCash, comprasSospechosas, editBuyFields, buyRowToForm } from './portfolio-model.js';
import { dibujarEvolucion } from './evolution-chart.js';
import { iniciarCompra, leerCompra, calcularImpacto, pintar as pintarCompra } from './buy-modal.js';
import { fmtUSD, fmtSigned, fmtPrice, fmtPct, signClass } from './format.js';
import { AuthService } from './auth-service.js';
import { PortfolioHistoryService } from './portfolio-history-service.js';
import { TransactionService } from './transaction-service.js';
import { CashService } from './cash-service.js';
import { UIManager } from './ui-manager.js';
import { hoyLocal, fmtFecha, fmtFechaCorta } from './dates.js';

// Los globals arrancan vacíos y se pueblan en afterLogin(), cuando ya hay
// sesión y se puede leer portfolio_baseline. Antes se poblaban aquí mismo,
// de forma síncrona, porque el baseline era un archivo de código
// (js/baseline.js); ahora es una lectura a Supabase, así que no puede serlo.
// No hay problema de timing: nada lee estos globals antes de que
// afterLogin() sincronice el portafolio, ni siquiera la pantalla de login.
window.EXISTING_ASSETS = {};
window.ASSET_DATA      = [];
window.ASSET_COLORS    = {};

class InvestmentApp {
  constructor() {
    this.supabase = null;
    this.authService = null;
    this.portfolioHistoryService = null;
    this.transactionService = null;
    this.cashService = null;
    this.uiManager = null;
    this.baselineService = null;
    this._baseline = null;
  }

  /**
   * Inicializa la aplicación
   */
  async initialize() {
    try {
      // Modo demo (?demo=1): cliente en memoria con datos de ejemplo. El cliente
      // real NO se crea, así que ninguna escritura puede llegar a Supabase.
      if (new URLSearchParams(window.location.search).get('demo') === '1') {
        const { crearClienteDemo } = await import('./demo-client.js');
        this.supabase = crearClienteDemo();
        window.MODO_DEMO = true;
        document.body.classList.add('modo-demo');
        const banner = document.getElementById('demo-banner');
        if (banner) banner.hidden = false;
      } else {
        const { createClient } = window.supabase;
        this.supabase = createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey);
      }

      // Crear servicios (Dependency Injection)
      this.authService = new AuthService(this.supabase);
      this.portfolioHistoryService = new PortfolioHistoryService(this.supabase, this.authService);
      this.transactionService = new TransactionService(this.supabase, this.authService);
      this.cashService = new CashService(this.supabase, this.authService);
      this.baselineService = new BaselineService(this.supabase, this.authService);
      this.uiManager = new UIManager(this.authService);

      console.log('✅ Supabase inicializado');

      // Intentar obtener sesión existente
      const session = await this.authService.getSession();
      if (session) {
        await this.afterLogin();
      } else {
        const puerta = document.getElementById('login-gate');
        puerta.classList.remove('cargando');
        puerta.style.display = 'flex';
        document.getElementById('login-email').focus();
      }
    } catch (err) {
      console.error('❌ Error inicializando app:', err.message);
      document.getElementById('login-gate')?.classList.remove('cargando');
    }
  }

  async afterLogin() {
    // La pantalla de apertura tapa la carga: antes se veían el formulario de
    // login y unos totales de relleno hasta que llegaban los datos reales.
    document.getElementById('login-gate').classList.add('cargando');
    // Con la red muy lenta no se retiene la app más de 8 s.
    const tope = setTimeout(() => this._cerrarApertura(), 8000);
    try {
      await this._cargarTodo();
    } finally {
      clearTimeout(tope);
      this._cerrarApertura();
    }
  }

  _cerrarApertura() {
    if (window.cerrarApertura) window.cerrarApertura();
    else document.getElementById('login-gate').style.display = 'none';
  }

  async _cargarTodo() {
    this._historicalReports = await this.portfolioHistoryService.loadHistoricalReports();
    this.uiManager.updateAuthStatus();

    // El baseline se carga antes del sync: éste necesita un baseline puro
    // para clonar en cada corrida (ver _syncPortfolioFromSupabase).
    this._baseline = await this.baselineService.load();
    window.EXISTING_ASSETS = this._baseline.holdings;
    window.ASSET_DATA      = this._baseline.assetData;
    window.ASSET_COLORS    = this._baseline.colors;

    // El cash se carga ANTES del primer render: los totales lo incluyen.
    await this._loadCash();

    await this._syncPortfolioFromSupabase();
  }

  /**
   * Carga el cash desde portfolio_cash. Si la tabla aún no existe o no hay
   * fila, cae al snapshot del último reporte para no arrancar en cero
   * (compatibilidad mientras se corre la migración).
   */
  async _loadCash() {
    const stored = await this.cashService.get();

    if (stored !== null) {
      window.CURRENT_CASH = stored;
    } else {
      const last = this._historicalReports?.[0]?.portfolio_snapshot?.cash;
      if (typeof last === 'number') {
        window.CURRENT_CASH = last;
        console.warn(`⚠️ Sin fila en portfolio_cash — usando el cash del último reporte ($${last}). Corre scripts/migration-cash-table.sql y guarda el cash real desde la app.`);
      }
    }

    if (typeof window.updateCashDisplayPublic === 'function') window.updateCashDisplayPublic();
  }

  async _syncPortfolioFromSupabase() {
    // Show sync loader
    const loader = document.getElementById('syncLoader');
    if (loader) loader.classList.add('visible');

    try {
      const user = this.authService.getCurrentUser();
      if (!user) return;

      // 1. Cargar precios y señales desde portfolio_assets (último reporte)
      await this._loadLatestAssetData();

      // 2. Cargar todas las transacciones en orden cronológico
      const { data, error } = await this.supabase
        .from('inv_journal')
        .select('ticker, tipo, numero_acciones, precio_entrada, precio_salida, inversion_monto, comision, monto_neto, ganancia_perdida_pct, fecha_venta, razon_venta, tesis_inversion, fecha')
        .eq('user_id', user.id)
        .order('fecha', { ascending: true });

      if (error) throw error;
      // Guardado para el estado del DCA, los eventos y el filtro de meses.
      this._journal = data || [];
      if (!data?.length) return;

      // SIEMPRE desde el baseline puro, nunca desde window.EXISTING_ASSETS.
      // Ese objeto ya contiene el journal aplicado de la sincronización
      // anterior, así que clonarlo volvía a sumarlo encima: cada ↺, cada
      // compra y cada venta duplicaban las cantidades (IREN 1.18 → 2.36 →
      // 3.54 sin comprar nada). Partir del baseline hace el sync idempotente.
      const computed = structuredClone(this._baseline.holdings);

      // Aplicar transacciones sobre el baseline clonado
      data.forEach(row => {
        const ticker = row.ticker.toLowerCase();
        const qty    = parseFloat(row.numero_acciones) || 0;
        const price  = parseFloat(row.precio_entrada)  || 0;
        const isSell = !!row.fecha_venta;

        if (isSell) {
          if (computed[ticker]) {
            computed[ticker].qty = Math.max(0, computed[ticker].qty - qty);
          }
        } else {
          if (computed[ticker]) {
            const prev   = computed[ticker];
            const newQty = prev.qty + qty;
            computed[ticker].costAvg = newQty > 0
              ? (prev.qty * prev.costAvg + qty * price) / newQty
              : price;
            computed[ticker].qty = newQty;
          } else {
            const assetMeta = window.ASSET_DATA?.find(a => a.ticker === row.ticker);
            computed[ticker] = {
              qty, costAvg: price,
              type:  row.tipo || assetMeta?.type || 'crypto',
              label: assetMeta?.label || row.ticker,
              fundamento: ''
            };
          }
        }
      });

      // REEMPLAZAR (no mutar) — garantiza que cualquier lectura de window.EXISTING_ASSETS
      // obtenga el objeto actualizado incluso si hay referencias estales
      window.EXISTING_ASSETS = computed;

      // Auto-registrar en ASSET_DATA cualquier ticker que exista en Supabase pero no
      // en el arreglo estático de data.js — así un activo nuevo se renderiza en
      // Activos/Composición sin necesidad de editar código a mano.
      Object.entries(computed).forEach(([key, holding]) => {
        if (holding.qty <= 0) return;
        const tickerUp = key.toUpperCase();
        let meta = window.ASSET_DATA?.find(a => a.ticker === tickerUp);
        if (!meta) {
          meta = {
            ticker: tickerUp, label: holding.label || tickerUp, icon: (holding.label || tickerUp)[0].toUpperCase(),
            type: holding.type, signal: 'hold', price: holding.costAvg, change: '0%',
            costAvg: holding.costAvg, current: holding.costAvg, invested: 0, actual: 0, delta: '0',
            context: '—', class: 'asset-' + key
          };
          window.ASSET_DATA?.push(meta);
        } else {
          meta.type = holding.type;
        }
      });

      console.log('✅ Portafolio sincronizado desde Supabase');
      window.populateAssetSelects?.();
      this._recomputeModel();
      this._rerenderPortfolio();
      this._updateStickyBar();
      this._updateResumenCards();
      this._updateAnalisisTab();
      this._renderPortfolioChart();
      this._renderMonthlyHistory();
      this._renderDca();
      this._renderAcciones();
      this._renderOportunidades();
      this._renderAnalista();
      this._renderAlertas();
      this._renderSeguimiento();
      this._renderEvents();
      this._renderMonthFilter();
      await this._loadBuyHistory();
      document.dispatchEvent(new CustomEvent('portfolio-synced'));

      // Cargar historial de ventas
      const sells = data.filter(r => !!r.fecha_venta);
      if (sells.length) {
        window.SELL_HISTORY = sells.reverse().map(r => {
          const qty    = r.numero_acciones || 0;
          const price  = r.precio_salida   || 0;
          const costAvg = r.precio_entrada  || 0;
          const gross  = r.inversion_monto  || qty * price;
          const comm   = r.comision         || 0;
          const net    = r.monto_neto       || gross - comm;
          const pnl    = net - qty * costAvg;
          const pnlPct = r.ganancia_perdida_pct ?? (costAvg > 0 ? pnl / (qty * costAvg) * 100 : 0);
          return {
            key: r.ticker.toLowerCase(), ticker: r.ticker,
            qty, price, costAvg, gross, commission: comm, net, pnl, pnlPct,
            date: r.fecha_venta
              ? fmtFecha(r.fecha_venta)
              : '—',
            reason: r.razon_venta || ''
          };
        });
        console.log(`✅ ${window.SELL_HISTORY.length} ventas cargadas`);
        window.renderSellHistory?.();
      }
    } catch (err) {
      console.warn('⚠️ Error sincronizando portafolio:', err.message);
    } finally {
      // Hide sync loader
      const loaderEl = document.getElementById('syncLoader');
      if (loaderEl) loaderEl.classList.remove('visible');
    }
  }

  async _loadLatestAssetData() {
    try {
      const user = this.authService.getCurrentUser();
      if (!user) return;

      // Obtener el último reporte
      const { data: reports } = await this.supabase
        .from('portfolio_history')
        .select('id, report_date, portfolio_snapshot')
        .eq('user_id', user.id)
        .order('report_date', { ascending: false })
        .limit(1);

      if (!reports?.length) return;
      const report = reports[0];

      // El cash ya NO se lee aquí — lo carga afterLogin() desde portfolio_cash,
      // antes del primer render. Esta función sólo trae datos de mercado.

      // Obtener activos del último reporte.
      // price_num sólo existe tras correr scripts/migration-price-numeric.sql.
      // Si aún no está, Supabase rechaza la consulta entera — así que se
      // reintenta sin esa columna para no perder también señales y contexto.
      let assets = null;
      {
        const full = await this.supabase
          .from('portfolio_assets')
          .select('asset_key, price, price_num, change_7d, signal, context')
          .eq('report_id', report.id);

        if (full.error) {
          console.warn('⚠️ Falta la columna price_num — corre scripts/migration-price-numeric.sql. Los precios seguirán saliendo de data.js.');
          const legacy = await this.supabase
            .from('portfolio_assets')
            .select('asset_key, price, change_7d, signal, context')
            .eq('report_id', report.id);
          if (legacy.error) throw legacy.error;
          assets = legacy.data;
        } else {
          assets = full.data;
        }
      }

      if (!assets?.length) return;

      // Actualizar ASSET_DATA con precios y señales de Supabase
      const metaMap = {};
      (window.ASSET_DATA || []).forEach(a => { metaMap[a.ticker.toLowerCase()] = a; });

      // El precio viene de price_num (numérico). NO usar parseFloat sobre la
      // columna `price`: es texto tipo "$63,736.05" y parseFloat devuelve NaN
      // (o peor, 63 si falta el $), lo que hacía que se descartara el precio
      // del reporte en silencio y se mostrara el hardcodeado de data.js.
      let applied = 0;
      assets.forEach(row => {
        const key  = row.asset_key.toLowerCase();
        const meta = metaMap[key];
        if (!meta) return;

        const price = row.price_num === null || row.price_num === undefined
          ? null
          : Number(row.price_num);

        if (price !== null && Number.isFinite(price) && price > 0) {
          meta.price = price;
          meta.priceDate = report.report_date;
          applied++;
        } else if (row.price) {
          console.warn(`⚠️ ${key.toUpperCase()}: precio no numérico en Supabase (${JSON.stringify(row.price)}) — se mantiene el de data.js. Corre scripts/migration-price-numeric.sql.`);
        }

        if (row.change_7d) meta.change  = row.change_7d;
        if (row.signal)    meta.signal  = row.signal;
        if (row.context)   meta.context = row.context;
      });

      console.log(`✅ Reporte ${report.report_date}: ${applied}/${assets.length} precios aplicados`);

      // Update report date line in resumen tab
      const el = document.getElementById('reportDateLine');
      if (el) {
        el.textContent = 'Reporte de inversiones · ' + fmtFecha(report.report_date, { weekday:'long', year:'numeric', month:'long', day:'numeric' });
      }
    } catch (err) {
      console.warn('⚠️ Error cargando asset data:', err.message);
    }
  }

  /**
   * Historial mensual: una fila por reporte, con su P&L de ese momento y el
   * cambio de valor total contra el mes anterior.
   *
   * El dato (pnl, pnlPct) se guarda en cada reporte desde que existe
   * analyze.js — nunca se había mostrado en ningún lado. Lee de
   * this._historicalReports, que ya está en memoria desde el login: no
   * dispara ninguna llamada nueva a Supabase.
   */
  _renderMonthlyHistory() {
    const cont = document.getElementById('monthHistory');
    if (!cont) return;

    const filas = monthlyHistory(this._historicalReports);
    cont.innerHTML = '';

    if (!filas.length) {
      cont.innerHTML = '<div class="month-history-empty">Sin historial todavía. Se llena con el análisis mensual.</div>';
      return;
    }

    const titulo = document.createElement('div');
    titulo.className = 'month-history-titulo';
    titulo.textContent = 'Reportes · total con cash y resultado';
    cont.appendChild(titulo);

    for (const f of filas) {
      const fecha = new Date(f.reportDate + 'T00:00:00').toLocaleDateString('es-CO', {
        month: 'long', year: 'numeric',
      });

      const row = document.createElement('div');
      row.className = 'month-row';

      const pnlHtml = f.pnl !== null
        ? `<span class="mono num ${signClass(f.pnl)}">${fmtSigned(f.pnl)}</span> <span class="mono num small ${signClass(f.pnl)}">${fmtPct(f.pnlPct)}</span>`
        : '<span class="text-muted">—</span>';

      const deltaHtml = f.deltaVsMesAnterior !== null
        ? `<span class="month-row-delta ${signClass(f.deltaVsMesAnterior)}">${f.deltaVsMesAnterior >= 0 ? '▲' : '▼'} ${fmtUSD(Math.abs(f.deltaVsMesAnterior))} vs mes anterior</span>`
        : '<span class="month-row-delta text-muted">primer reporte</span>';

      row.innerHTML =
        `<div class="month-row-dot ${signClass(f.pnl ?? 0)}"></div>` +
        `<div class="month-row-body">` +
          `<div class="month-row-date"></div>` +
          `<div class="month-row-sub">${deltaHtml}</div>` +
        `</div>` +
        `<div class="month-row-nums">` +
          `<div class="month-row-total mono num">${fmtUSD(f.total)}</div>` +
          `<div class="month-row-pnl">${pnlHtml}</div>` +
        `</div>`;

      // La fecha viene de toLocaleDateString, no del modelo — pero se
      // inserta por textContent de todas formas, por hábito y por si
      // report_date algún día trae algo que no sea una fecha limpia.
      const dateEl = row.querySelector('.month-row-date');
      dateEl.textContent = fecha.charAt(0).toUpperCase() + fecha.slice(1);

      cont.appendChild(row);
    }
  }

  /**
   * Calcula y actualiza los valores de la sticky bar dinámicamente
   */
  _renderPortfolioChart() {
    try {
      const wrap = document.getElementById('chartSvgWrap');
      if (!wrap) return;
      const { totals } = window.PORTFOLIO || this._recomputeModel();
      const serie = serieEvolucion(this._historicalReports, {
        fecha: hoyLocal(), valor: totals.market, invertido: totals.cost,
      });

      const cvEl = document.getElementById('chartCurrentVal');
      const grEl = document.getElementById('chartGrowth');
      if (cvEl && totals.market > 0) cvEl.textContent = fmtUSD(totals.market);
      if (grEl) {
        // El mismo P&L de la tarjeta: no "% desde inicio", que mezclaba aportes.
        grEl.textContent = totals.cost > 0
          ? `${fmtSigned(totals.pnl)} (${fmtPct(totals.pnlPct)}) frente a ${fmtUSD(totals.cost)} invertidos`
          : '';
        grEl.className = 'chart-growth num ' + signClass(totals.pnl);
      }

      if (serie.length < 2) {
        wrap.innerHTML = '<span class="chart-vacia">Sin historial — la gráfica se llena con los reportes mensuales.</span>';
        return;
      }

      // Se anima solo si cambiaron los DATOS (no al girar el celular). Al cargar
      // se pinta dos veces seguidas: la segunda no debe cortar la primera.
      const firma = JSON.stringify(serie);
      if (this._chartFirma !== firma) { this._chartFirma = firma; this._chartDesde = Date.now(); }
      wrap.classList.toggle('chart-dibuja', Date.now() - this._chartDesde < 1500);
      clearTimeout(this._chartFin);
      this._chartFin = setTimeout(() => wrap.classList.remove('chart-dibuja'), 1600);
      dibujarEvolucion(wrap, serie);
    } catch(err) {
      console.warn('⚠️ Error renderizando gráfica:', err.message);
    }
  }

  _updateAnalisisTab() {
    try {
      const p = window.PORTFOLIO || this._recomputeModel();
      const { allocation, byType, totals } = p;
      if (totals.grandTotal <= 0) return;

      // Una fila por objetivo, generada desde ALLOCATION_TARGETS.
      const filas = document.getElementById('allocRows');
      if (filas) {
        filas.innerHTML = '';
        for (const t of ALLOCATION_TARGETS) {
          const actual = allocation[t.key] ?? 0;
          const diff   = actual - t.target;
          const fila = document.createElement('div');
          fila.className = 'alloc-row';
          fila.innerHTML =
            `<div class="alloc-label"><span class="comp-dot" style="background:${t.color}"></span>${t.label}</div>` +
            `<div class="alloc-bars"><div class="alloc-bar-track">` +
              `<div class="alloc-bar-actual" style="width:${Math.min(actual, 100).toFixed(1)}%;background:${t.color}"></div>` +
              `<div class="alloc-bar-target" style="left:${t.target}%"></div>` +
            `</div></div>` +
            `<div class="alloc-nums mono num"><span>${actual.toFixed(1)}%</span> <span class="text-muted">/ ${t.target}%</span></div>` +
            // Por encima del objetivo no es "bueno": significa que no toca comprar.
            `<div class="alloc-gap mono num ${diff >= 0 ? 'neg' : 'pos'}">${diff >= 0 ? '-' : '+'}${Math.abs(diff).toFixed(1)}pp</div>`;
          filas.appendChild(fila);
        }
      }

      // Hint: la categoría más por debajo de su objetivo.
      const prioritaria = brechasDeAsignacion(allocation).map(b => ({ name: b.label, diff: b.diff }))[0];
      const hintEl = document.getElementById('allocHint');
      if (hintEl && prioritaria) {
        hintEl.innerHTML = '💡 Tu próxima inversión debería priorizar <strong>' +
          prioritaria.name + '</strong> (' + prioritaria.diff.toFixed(1) + ' pp por debajo del objetivo).';
      } else if (hintEl) {
        hintEl.textContent = '✅ Portafolio alineado con los objetivos de asignación.';
      }

      // Widget de conversión a pesos
      if (window.COP_DATA) {
        window.COP_DATA.totalUsd  = totals.market;
        window.COP_DATA.cryptoUsd = byType.crypto.market;
        window.COP_DATA.stocksUsd = byType.stocks.market;
        window.COP_DATA.cashUsd   = totals.cash;
        if (typeof window.initCopWidget === 'function') window.initCopWidget();
      }

      this._renderMacro();
    } catch (err) {
      console.warn('⚠️ Error actualizando análisis:', err.message);
    }
  }

  /**
   * Contexto macro desde el último reporte.
   *
   * Estaba escrito a mano en tabs/analisis.html: TRM $3,230.44, FED 4.25%,
   * dominancia 56.4%, Fear & Greed 27 — congelados desde que se escribió el
   * archivo, aunque analyze.js los trae frescos a Supabase cada mes.
   */
  _renderMacro() {
    // El macro puede venir en portfolio_snapshot.macro (lo que escribe
    // analyze.js hoy) o en la columna macro_data de reportes antiguos. Y si el
    // último reporte no lo trae, se busca en los anteriores antes de rendirse.
    const macro = (this._historicalReports || [])
      .map(r => r?.portfolio_snapshot?.macro || r?.macro_data)
      .find(m => m && Object.keys(m).length);

    const grid = document.querySelector('#tab-analisis .macro-grid');
    const nEl  = document.getElementById('macroNarrative');

    if (!macro) {
      // Cuatro cajas con "—" parecen un fallo. Sin dato, mejor una sola frase
      // que explique cuándo aparecerá.
      if (grid) grid.style.display = 'none';
      if (nEl) {
        nEl.textContent = 'El contexto macro aparece con el análisis mensual, que corre el día 26 ' +
                          'o cuando lo lances a mano desde GitHub Actions.';
      }
      return;
    }
    if (grid) grid.style.display = '';

    const set = (id, text) => { const el = document.getElementById(id); if (el && text) el.textContent = text; };

    const trm = Number(macro.usdcop);
    if (Number.isFinite(trm) && trm > 0) {
      set('macroUsdCop', '$' + trm.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' COP');
      // El simulador de pesos usaba una TRM fija en ui-utils.js.
      if (window.COP_DATA) window.COP_DATA.baseRate = trm;
    }
    set('macroFedRate',   macro.fedrate);
    set('macroBtcDom',    macro.btcDominance);
    set('macroFearGreed', macro.fearGreed != null ? String(macro.fearGreed) : null);
    set('macroFearLabel', macro.fearGreedLabel);
    set('macroNarrative', macro.narrative);
  }

  _updateResumenCards() {
    try {
      const P = window.PORTFOLIO || this._recomputeModel();
      const { totals, byType, byAsset } = P;

      // Los cambios porcentuales del reporte (change) siguen viniendo de
      // ASSET_DATA: son metadatos de mercado, no cálculo de portafolio.
      const meta = {};
      (window.ASSET_DATA || []).forEach(a => { meta[a.ticker.toLowerCase()] = a; });
      const entrada = a => ({
        ticker: a.ticker, label: a.label, val: a.market, cost: a.cost,
        pnlPct: a.pnlPct, change: meta[a.key]?.change || '—',
      });

      const stockResults  = byAsset.filter(a => a.type !== 'crypto').map(entrada);
      const cryptoResults = byAsset.filter(a => a.type === 'crypto').map(entrada);

      const totalCrypto = byType.crypto.market, costCrypto = byType.crypto.cost;
      const totalStocks = byType.stocks.market, costStocks = byType.stocks.cost;
      const totalMarket = totals.market;
      const totalCost   = totals.cost;
      const pnl         = totals.pnl;
      const pnlPct      = totals.pnlPct;
      const cryptoPnlPct = byType.crypto.pnlPct;
      const stocksPnlPct = byType.stocks.pnlPct;
      const cash         = totals.cash;

      const fmtD  = n => fmtUSD(n);
      const cls   = n => signClass(n);
      const set   = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
      const setClass = (id, c) => { const el = document.getElementById(id); if (el) el.className = c; };

      // Totals bar
      set('resumeCostBase',       fmtD(totalCost));
      const _trm = window.COP_DATA && window.COP_DATA.baseRate;
      if (_trm) set('resumeCostBaseCop', '≈ $' + Math.round(totalCost * _trm).toLocaleString('es-CO') + ' COP');
      set('resumeCryptoCost',     fmtD(costCrypto));
      set('resumeStocksCost',     fmtD(costStocks));
      set('resumeMarket',         fmtD(totalMarket));
      set('resumeCryptoMarket',   fmtD(totalCrypto));
      set('resumeStocksMarket',   fmtD(totalStocks));
      set('resumePnl',            (pnl >= 0 ? '+' : '-') + fmtD(pnl));
      setClass('resumePnl',       'total-value num ' + cls(pnl));
      set('resumePnlPct',         fmtPct(pnlPct) + ' sobre capital');
      setClass('resumePnlPct',    'total-sub ' + cls(pnl));
      set('resumeCryptoPnlPct',   'Crypto ' + fmtPct(cryptoPnlPct));
      setClass('resumeCryptoPnlPct', cls(cryptoPnlPct));
      set('resumeStocksPnlPct',   'Acc. ' + fmtPct(stocksPnlPct));
      setClass('resumeStocksPnlPct', cls(stocksPnlPct));
      set('resumeTotal',          fmtD(totalMarket + cash));
      set('resumeCash',           fmtD(cash));

      // Ratio bars
      const cryptoRatio = totalMarket > 0 ? Math.round(totalCrypto / totalMarket * 100) : 0;
      const stocksRatio = 100 - cryptoRatio;
      const rc = document.getElementById('ratioCrypto'), rs = document.getElementById('ratioStocks');
      if (rc) { rc.style.width = cryptoRatio + '%'; const lbl = rc.querySelector('.ratio-label'); if (lbl) lbl.textContent = 'Crypto ' + cryptoRatio + '%'; }
      if (rs) { rs.style.width = stocksRatio + '%'; const lbl = rs.querySelector('.ratio-label'); if (lbl) lbl.textContent = 'Acc. '    + stocksRatio + '%'; }

      this._renderScore(P);

      // BTC break-even: cuánto le falta al precio para alcanzar el costo medio.
      const btc = byAsset.find(a => a.key === 'btc');
      if (btc && btc.price > 0) {
        const bePct = ((btc.costAvg - btc.price) / btc.price) * 100;
        const beEl  = document.getElementById('btcBreakevenPct');
        if (beEl) {
          beEl.textContent = (bePct > 0 ? '+' : '') + bePct.toFixed(1) + '%';
          beEl.style.color = bePct > 0 ? 'var(--orange)' : 'var(--green)';
        }
        set('btcBreakevenCost',  fmtUSD(btc.costAvg));
        set('btcBreakevenPrice', fmtPrice(btc.price));
        set('btcBreakevenSub',   (bePct > 0 ? 'Falta ' : 'Superado por ') + Math.abs(bePct).toFixed(1) + '% para break-even');
      }

      // Mejor/Peor acción
      const fillCard = (tickerId, changeId, subId, asset, colorCls) => {
        set(tickerId, asset.ticker);
        const chEl = document.getElementById(changeId);
        if (chEl) { chEl.textContent = asset.change; chEl.style.color = asset.pnlPct >= 0 ? 'var(--green)' : 'var(--red)'; }
        set(subId, `${asset.label} · ${fmtD(asset.val)} · P&L ${fmtPct(asset.pnlPct)}`);
      };
      if (stockResults.length) {
        const sorted = [...stockResults].sort((a,b) => b.pnlPct - a.pnlPct);
        fillCard('bestStockTicker',  'bestStockChange',  'bestStockSub',  sorted[0]);
        fillCard('worstStockTicker', 'worstStockChange', 'worstStockSub', sorted[sorted.length-1]);
      }
      if (cryptoResults.length) {
        const sorted = [...cryptoResults].sort((a,b) => b.pnlPct - a.pnlPct);
        fillCard('bestCryptoTicker',  'bestCryptoChange',  'bestCryptoSub',  sorted[0]);
        fillCard('worstCryptoTicker', 'worstCryptoChange', 'worstCryptoSub', sorted[sorted.length-1]);
      }
    } catch (err) {
      console.warn('⚠️ Error actualizando resumen cards:', err.message);
    }
  }

  _updateStickyBar() {
    try {
      const p = window.PORTFOLIO || this._recomputeModel();
      const { totals } = p;

      const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };

      set('stickyTotal', fmtUSD(totals.grandTotal));

      const pnlEl = document.getElementById('stickyPnl');
      if (pnlEl) {
        pnlEl.textContent = fmtSigned(totals.pnl);
        pnlEl.className   = 'sticky-stat-val num ' + signClass(totals.pnl);
      }

      const btc = p.byAsset.find(a => a.key === 'btc');
      if (btc) set('stickyBtc', fmtPrice(btc.price));

      // "vs mes" mostraba +1.5% fijo: ningún código escribía nunca en ese
      // elemento. Ahora se compara contra el total del reporte anterior, y si
      // no hay con qué comparar se dice, en vez de inventar un número.
      const anterior = Number(this._historicalReports?.[0]?.portfolio_snapshot?.total);
      const vsEl = document.getElementById('stickyVsMes');
      if (vsEl) {
        if (Number.isFinite(anterior) && anterior > 0) {
          const variacion = (totals.grandTotal / anterior - 1) * 100;
          vsEl.textContent = fmtPct(variacion);
          vsEl.className   = 'sticky-stat-val num ' + signClass(variacion);
        } else {
          vsEl.textContent = '—';
          vsEl.className   = 'sticky-stat-val num';
        }
      }

      // Cards del tab Resumen, si ya están cargados
      set('resumeTotal', fmtUSD(totals.grandTotal));
      set('resumeCash',  fmtUSD(totals.cash));
    } catch (err) {
      console.warn('⚠️ Error actualizando sticky bar:', err.message);
    }
  }

  /**
   * Carga la bitácora de compras desde inv_journal (solo filas sin fecha_venta)
   */
  async _loadBuyHistory() {
    const container = document.getElementById('logScroll');
    if (!container) return;

    try {
      const user = this.authService.getCurrentUser();
      if (!user) return;

      const { data, error } = await this.supabase
        .from('inv_journal')
        .select('id, ticker, numero_acciones, precio_entrada, inversion_monto, comision, fecha')
        .eq('user_id', user.id)
        .is('fecha_venta', null)
        .order('fecha', { ascending: false });

      if (error) throw error;

      container.innerHTML = '';
      this._buyRows = new Map((data || []).map(r => [String(r.id), r]));

      if (!data || !data.length) {
        container.innerHTML = '<div class="log-empty" style="padding:14px 0;text-align:center;font-size:11px">Sin compras registradas.</div>';
        return;
      }

      const colors = window.ASSET_COLORS || {};
      const emptyEl = document.getElementById('logEmpty');

      data.forEach(row => {
        const ticker = (row.ticker || '').toUpperCase();
        const key = ticker.toLowerCase();
        const color = colors[key] || 'var(--text)';
        const qty = parseFloat(row.numero_acciones) || 0;
        const price = parseFloat(row.precio_entrada) || 0;
        const amount = parseFloat(row.inversion_monto) || qty * price;
        const dateStr = row.fecha
          ? fmtFechaCorta(row.fecha)
          : '—';
        const monthKey = row.fecha ? row.fecha.substring(0, 7) : 'all';
        const idAttr = String(row.id).replace(/["&<>]/g, '');

        const div = document.createElement('div');
        div.className = 'log-row';
        div.dataset.month = monthKey;
        div.innerHTML = `
          <div class="log-date mono">${dateStr}</div>
          <div class="log-asset"><span class="mono" style="color:${color}">${ticker}</span></div>
          <div class="log-qty mono">+${qty % 1 === 0 ? qty.toLocaleString('en-US') : qty.toLocaleString('en-US', { maximumFractionDigits: 6 })}</div>
          <div class="log-price mono">$${price.toLocaleString('en-US', { minimumFractionDigits: price < 1 ? 4 : 2, maximumFractionDigits: price < 1 ? 6 : 2 })}</div>
          <div class="log-amount mono pos">$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          <div class="log-actions" style="display:flex;gap:2px"><button class="log-del-btn log-edit-btn" data-id="${idAttr}" title="Editar" aria-label="Editar compra" onclick="window.openEditBuy(this.dataset.id)"><svg class="ico" aria-hidden="true"><use href="#i-edit"/></svg></button><button class="log-del-btn" data-id="${idAttr}" title="Eliminar" aria-label="Eliminar compra" onclick="window.deleteTransaction(this.dataset.id)"><svg class="ico" aria-hidden="true"><use href="#i-trash"/></svg></button></div>
        `;
        container.appendChild(div);
      });

      this._renderCompraAlertas();

      // Apply current month filter
      const filterEl = document.getElementById('logMonthFilter');
      if (filterEl && typeof window.filterLogByMonth === 'function') {
        window.filterLogByMonth(filterEl.value);
      }

      // Note: enable deletes by creating RLS policy in Supabase if needed:
      // CREATE POLICY "Delete own entries" ON inv_journal FOR DELETE USING (auth.uid() = user_id);
    } catch (err) {
      console.warn('⚠️ Error cargando bitácora de compras:', err.message);
      const container2 = document.getElementById('logScroll');
      if (container2) container2.innerHTML = '<div class="log-empty" style="color:var(--red);padding:14px 0;text-align:center;font-size:11px">Error al cargar bitácora.</div>';
    }
  }

  // === Edición de una compra ===
  openEditBuy(id, precioSugerido) {
    // alert(), no un toast: si esto falla el usuario no ve nada más, y un
    // toast que no se pinta (o que dura un segundo) es indistinguible de
    // "el botón no hace nada".
    try {
      this._abrirEditorDeCompra(id, precioSugerido);
    } catch (err) {
      console.error('Editar compra:', err);
      window.alert('No se pudo abrir el editor de la compra.\n\n' + (err?.message || err));
    }
  }

  _abrirEditorDeCompra(id, precioSugerido) {
    const row = this._buyRows?.get(String(id));
    if (!row) {
      throw new Error('No se encontró la compra (id ' + id + ') en la lista cargada. Recarga la bitácora con el botón ↺.');
    }
    const modal = document.getElementById('editBuyModalOverlay');
    if (!modal) {
      throw new Error('Falta el formulario de edición en esta página: recárgala (Cmd+Shift+R) para traer la versión nueva.');
    }
    const f = buyRowToForm(row);
    this._editingBuyId = String(id);
    document.getElementById('editBuyTicker').textContent = String(row.ticker || '').toUpperCase();
    document.getElementById('editBuyDate').value = f.fecha;
    document.getElementById('editBuyQty').value = f.qty;
    document.getElementById('editBuyPrice').value = precioSugerido ? +Number(precioSugerido).toFixed(6) : f.price;
    document.getElementById('editBuyCommission').value = f.commission || '';
    document.getElementById('editBuyDate').max = hoyLocal();
    delete document.getElementById('editBuyCash').dataset.tocado;
    this.updateEditBuyPreview();
    modal.classList.add('show');
  }

  closeEditBuyModal() {
    document.getElementById('editBuyModalOverlay')?.classList.remove('show');
    this._editingBuyId = null;
  }

  updateEditBuyPreview() {
    const q = parseFloat(document.getElementById('editBuyQty')?.value) || 0;
    const p = parseFloat(document.getElementById('editBuyPrice')?.value) || 0;
    const c = parseFloat(document.getElementById('editBuyCommission')?.value) || 0;
    const el = document.getElementById('editBuyTotal');
    if (el) el.textContent = '$' + (q * p + c).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    // Cambiar el monto de una compra también cambia el cash que salió por ella.
    const delta = -(q * p + c) - efectoEnCash(this._buyRows?.get(this._editingBuyId));
    const caja = document.getElementById('editBuyCashBox');
    const check = document.getElementById('editBuyCash');
    caja.hidden = !(q > 0 && p > 0) || Math.abs(delta) < 0.01;
    const alcanza = window.CURRENT_CASH + delta >= -0.005;
    check.disabled = !alcanza;
    if (!alcanza) check.checked = false;
    else if (!check.dataset.tocado) check.checked = true;
    document.getElementById('editBuyCashTexto').textContent = alcanza
      ? `Ajustar también el cash: ${delta > 0 ? '+' : '-'}$${Math.abs(delta).toFixed(2)}. Desmárcalo si ya lo corregiste a mano.`
      : `El cash no se ajustará: harían falta $${Math.abs(delta).toFixed(2)} y tienes $${window.CURRENT_CASH.toFixed(2)}. Corrígelo a mano si hace falta.`;
  }

  async submitEditBuy() {
    try {
      await this._guardarEdicionDeCompra();
    } catch (err) {
      console.error('Guardar compra editada:', err);
      this.uiManager.setButtonLoading('#editBuySubmit', false);
      window.alert('No se pudo guardar el cambio.\n\n' + (err?.message || err));
    }
  }

  async _guardarEdicionDeCompra() {
    const id = this._editingBuyId;
    const row = this._buyRows?.get(id);
    if (!row) { this.uiManager.showError('No se encontró la compra a editar.'); return; }

    const qty = parseFloat(document.getElementById('editBuyQty')?.value);
    const price = parseFloat(document.getElementById('editBuyPrice')?.value);
    const commission = parseFloat(document.getElementById('editBuyCommission')?.value) || 0;
    const fecha = document.getElementById('editBuyDate')?.value;

    const validado = editBuyFields({ qty, price, commission, fecha });
    if (validado.error) { this.uiManager.showError(validado.error); return; }
    if (fecha > hoyLocal()) { this.uiManager.showError('La fecha no puede ser futura.'); return; }

    // Editar solo la fecha de una compra vieja no debe pedir confirmar un
    // precio que no se tocó (IREN a $46 hoy cotiza a $13.6, y es legítimo).
    let fields = validado.fields;
    const precioOriginal = buyRowToForm(row).price;
    if (Math.abs(price - precioOriginal) > 1e-9) {
      const precioOk = this._confirmarPrecio(String(row.ticker).toLowerCase(), qty, price);
      if (precioOk === null) return;
      if (precioOk !== price) fields = editBuyFields({ qty, price: precioOk, commission, fecha }).fields;
    }

    this.uiManager.setButtonLoading('#editBuySubmit', true);
    const result = await this.transactionService.updateBuy(id, fields);
    this.uiManager.setButtonLoading('#editBuySubmit', false);

    if (!result.success) { this.uiManager.showError(result.error); return; }

    const ajustar = !document.getElementById('editBuyCashBox').hidden && document.getElementById('editBuyCash').checked;
    if (ajustar) await this._moverCash(efectoEnCash(fields) - efectoEnCash(row), 'La compra quedó corregida');
    this.closeEditBuyModal();
    await this._syncPortfolioFromSupabase();
  }

  /** Pide confirmar el borrado, diciendo qué se borra y qué pasa con el cash. */
  deleteTransaction(id) {
    const row = this._buyRows?.get(String(id));
    if (!row) { this.uiManager.showError('No se encontró la compra. Recarga la bitácora.'); return; }
    this._deletingId = String(id);
    const devolver = -efectoEnCash(row);
    document.getElementById('deleteTexto').textContent =
      `Compra de ${String(row.ticker).toUpperCase()} del ${fmtFecha(row.fecha)} por $${devolver.toFixed(2)}. No se puede deshacer.`;
    document.getElementById('deleteCash').checked = true;
    document.getElementById('deleteCashTexto').textContent =
      `Devolver $${devolver.toFixed(2)} al cash. Desmárcalo si ya lo corregiste a mano.`;
    document.getElementById('deleteModalOverlay').classList.add('show');
  }

  closeDeleteModal() {
    document.getElementById('deleteModalOverlay').classList.remove('show');
    this._deletingId = null;
  }

  async confirmDelete() {
    const id = this._deletingId;
    const row = this._buyRows?.get(id);
    const user = this.authService.getCurrentUser();
    if (!row || !user) return;
    const ajustar = document.getElementById('deleteCash').checked;
    this.uiManager.setButtonLoading('#deleteSubmit', true, 'Eliminando...');
    try {
      // .select(): sin permiso, Supabase no da error, simplemente no borra nada.
      const { data, error } = await this.supabase
        .from('inv_journal').delete().eq('id', id).eq('user_id', user.id).select();
      if (error) throw error;
      if (!data?.length) throw new Error('Supabase no borró ninguna fila');

      if (ajustar) await this._moverCash(-efectoEnCash(row), 'La compra quedó eliminada');
      this.closeDeleteModal();
      await this._syncPortfolioFromSupabase();
    } catch (err) {
      console.warn('⚠️ Error eliminando transacción:', err.message);
      window.alert('No se pudo eliminar la compra.\n\n' + err.message);
    } finally {
      this.uiManager.setButtonLoading('#deleteSubmit', false);
    }
  }

  /**
   * Refresca el portafolio manualmente (botón ↺)
   */
  async refreshPortfolio() {
    await this._syncPortfolioFromSupabase();
  }

  /**
   * Guarda el cash en portfolio_cash — el único almacén.
   * Antes escribía en auth.user_metadata, que analyze.js nunca leía.
   */
  async updateCash(newAmount) {
    window.CURRENT_CASH = Math.max(0, Number(newAmount) || 0);
    const ok = await this.cashService.set(window.CURRENT_CASH);
    if (!ok) window.alert('El cash no se guardó en Supabase. Revisa la conexión e inténtalo de nuevo.');
    if (typeof window.updateCashDisplayPublic === 'function') window.updateCashDisplayPublic();
    return ok;
  }

  /**
   * Suma `delta` al cash GUARDADO, no al de la pantalla: otro dispositivo pudo
   * cambiarlo. Si no se puede, lo dice; antes el fallo era silencioso.
   */
  async _moverCash(delta, hecho) {
    if (Math.abs(delta) < 0.005) return true;
    let ok = false;
    try {
      const actual = await this.cashService.get();
      const nuevo = actual === null ? null : Math.round((actual + delta) * 100) / 100;
      if (nuevo !== null && nuevo >= 0 && await this.cashService.set(nuevo)) {
        window.CURRENT_CASH = nuevo;
        ok = true;
      }
    } catch (err) {
      console.warn('⚠️ Cash:', err.message);
    }
    if (!ok) {
      window.alert(`${hecho}, pero el cash NO se actualizó.\n\nCorrígelo a mano en Transacciones: ${delta < 0 ? 'réstale' : 'súmale'} $${Math.abs(delta).toFixed(2)}.`);
    }
    window.updateCashDisplayPublic?.();
    return ok;
  }

  async doLogin() {
    const btn = document.getElementById('login-btn');
    const errEl = document.getElementById('login-error');
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;

    errEl.style.display = 'none';
    if (!email || !password) {
      errEl.textContent = 'Ingresa tu correo y contraseña para continuar.';
      errEl.style.display = 'block';
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Conectando…';
    try {
      await this.authService.signInWithPassword(email, password);
      await this.afterLogin();
    } catch (err) {
      const msg = (err?.message || '').toLowerCase();
      if (msg.includes('invalid login credentials')) {
        errEl.textContent = 'Correo o contraseña incorrectos.';
      } else if (msg.includes('email not confirmed')) {
        errEl.textContent = 'Confirma tu correo antes de continuar — revisa tu bandeja de entrada.';
      } else if (msg.includes('network') || msg.includes('fetch')) {
        errEl.textContent = 'Sin conexión. Verifica tu red e intenta de nuevo.';
      } else {
        errEl.textContent = 'No se pudo iniciar sesión. Intenta de nuevo.';
      }
      errEl.style.display = 'block';
      btn.disabled = false;
      btn.textContent = 'Entrar';
    }
  }

  /**
   * Expone métodos públicos para el HTML
   */

  // === Modales ===
  openBuyModal() {
    this.uiManager.openBuyModal();
  }

  closeBuyModal() {
    this.uiManager.closeBuyModal();
  }

  openSellModal() {
    this.uiManager.openSellModal();
  }

  closeSellModal() {
    this.uiManager.closeSellModal();
  }

  // === Previews ===
  updateBuyPreview() {
    pintarCompra();
  }

  updateSellPreview() {
    const assetKey = document.getElementById('sellAssetSelect')?.value;
    if (!assetKey) return;
    const asset = window.EXISTING_ASSETS?.[assetKey];
    if (asset) {
      this.uiManager.updateSellPreview(asset.qty, asset.costAvg);
    }
  }

  updateSellQtyButtons() {
    const assetKey = document.getElementById('sellAssetSelect')?.value;
    if (!assetKey) return;

    const asset = window.EXISTING_ASSETS?.[assetKey];
    if (asset) {
      this.uiManager.updateSellQtyOptions(asset.qty);
      document.getElementById('sellQty').value = '';
      document.getElementById('sellPreview').style.display = 'none';
    }
  }

  setSellQuantityType(type) {
    const assetKey = document.getElementById('sellAssetSelect')?.value;
    const asset = window.EXISTING_ASSETS?.[assetKey];
    if (asset) {
      this.uiManager.setSellQuantityType(type, asset.qty, asset.costAvg);
    }
  }

  // === Historial ===
  async getHistoricalReports() {
    return await this.portfolioHistoryService.loadHistoricalReports();
  }

  async getLatestReport() {
    return await this.portfolioHistoryService.getLatestReport();
  }

  async getPortfolioComposition(reportId) {
    return await this.portfolioHistoryService.loadPortfolioComposition(reportId);
  }

  // === Transacciones ===
  async submitBuy() {
    try {
      let c = leerCompra();
      if (!c.key || !(c.qty > 0) || !(c.price > 0)) {
        this.uiManager.showError('Completa el activo, el monto o la cantidad, y el precio.');
        return;
      }
      const invalida = editBuyFields({ qty: c.qty, price: c.price, commission: c.fee, fecha: c.fecha }).error
        || (c.fecha > hoyLocal() ? 'La fecha no puede ser futura.' : null);
      if (invalida) { this.uiManager.showError(invalida); return; }

      const precioOk = this._confirmarPrecio(c.key, c.qty, c.price);
      if (precioOk === null) return;
      // Por monto, otro precio es otra cantidad: hay que recalcularla.
      if (precioOk !== c.price) c = leerCompra(precioOk);
      if (c.precioDelReporte && c.precioDelReporte !== c.fecha
        && !window.confirm(`El precio es el del reporte del ${fmtFecha(c.precioDelReporte)}, no el de tu compra. ¿Registrar con ese precio?`)) return;

      const { total, falta } = calcularImpacto(c);
      const deposito = c.descontar && falta > 0 ? c.deposito : 0;
      if (c.descontar && falta - deposito > 0.005) {
        this.uiManager.showError(`Te faltan ${fmtPrice(falta - deposito)} de cash. Registra el depósito o corrige los datos.`);
        return;
      }

      this.uiManager.setButtonLoading('#buyModalOverlay .modal-submit', true);
      const result = await this.transactionService.recordBuy(c.key, c.qty, c.price, c.fundamento, c.fecha, c.targetPrice, c.type, c.fee);

      if (result.success) {
        if (c.descontar) await this._moverCash(deposito - total, 'La compra quedó registrada');
        this.uiManager.setButtonSuccess('#buyModalOverlay .modal-submit');
        await this._syncPortfolioFromSupabase();
        setTimeout(() => this.closeBuyModal(), 700);
      } else {
        this.uiManager.showError(result.error);
        this.uiManager.setButtonLoading('#buyModalOverlay .modal-submit', false);
      }
    } catch (err) {
      this.uiManager.showError(err.message);
      this.uiManager.setButtonLoading('#buyModalOverlay .modal-submit', false);
    }
  }

  /** Pide confirmación si el precio digitado se aleja del último conocido del activo. */
  /**
   * Devuelve el precio a usar, o null si el usuario cancela. Si el precio
   * parece un punto de miles mal leído, ofrece el corregido.
   */
  _confirmarPrecio(key, qty, price) {
    const meta = (window.ASSET_DATA || []).find(a => a.ticker?.toLowerCase() === String(key).toLowerCase());
    const alerta = checkTradePrice({
      price, qty,
      refPrice: Number(meta?.price),
      type: window.EXISTING_ASSETS?.[key]?.type ?? meta?.type,
    });
    if (!alerta) return price;

    if (alerta.sugerido) {
      const usar = '$' + alerta.sugerido.toLocaleString('en-US', { maximumFractionDigits: 6 });
      if (window.confirm(alerta.mensaje + '\n\nAceptar = usar ' + usar + '\nCancelar = no usarlo')) return alerta.sugerido;
      return window.confirm('¿Registrar entonces $' + price + ' tal cual?') ? price : null;
    }
    return window.confirm(alerta.mensaje) ? price : null;
  }

  _precioDeActivo(ticker) {
    const meta = (window.ASSET_DATA || []).find(a => a.ticker?.toLowerCase() === ticker);
    return Number(meta?.price);
  }

  /** Avisa de compras guardadas con un precio de otro orden de magnitud. */
  _renderCompraAlertas() {
    const cont = document.getElementById('alertaCompras');
    if (!cont) return;
    const lista = comprasSospechosas([...(this._buyRows?.values() ?? [])], t => this._precioDeActivo(t));
    if (!lista.length) { cont.hidden = true; cont.textContent = ''; return; }

    const usd = v => '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: v < 1 ? 6 : 2 });
    cont.hidden = false;
    cont.innerHTML = '';
    const titulo = document.createElement('div');
    titulo.className = 'alerta-compras-titulo';
    titulo.textContent = lista.length === 1 ? '1 compra con un precio que no cuadra' : lista.length + ' compras con un precio que no cuadra';
    cont.appendChild(titulo);

    for (const c of lista) {
      const fila = document.createElement('div');
      fila.className = 'alerta-compras-fila';
      const texto = document.createElement('span');
      const queda = c.motivo === 'invertido' ? 'cantidad y precio parecen invertidos'
                  : c.motivo === 'miles' ? 'parece un punto de miles mal leído'
                  : 'es de otro orden de magnitud';
      texto.textContent = `${c.ticker} · ${fmtFecha(c.fecha)} · ${usd(c.precio)} (hoy cotiza ~${usd(c.ref)}): ${queda}.`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'alerta-compras-btn';
      btn.dataset.id = c.id;
      if (c.sugerido) btn.dataset.sugerido = c.sugerido;
      btn.textContent = c.sugerido ? 'Corregir a ' + usd(c.sugerido) : 'Revisar';
      btn.onclick = () => window.openEditBuy(btn.dataset.id, btn.dataset.sugerido);
      fila.append(texto, btn);
      cont.appendChild(fila);
    }
  }

  async submitSale() {
    try {
      const key = document.getElementById('sellAssetSelect')?.value;
      const qty = parseFloat(document.getElementById('sellQty')?.value) || 0;
      let price = parseFloat(document.getElementById('sellPrice')?.value) || 0;
      const date = document.getElementById('sellDate')?.value || hoyLocal();
      const reason = document.getElementById('sellReason')?.value || 'Otro';
      const observations = document.getElementById('sellObservations')?.value.trim() || null;

      if (!key || qty <= 0 || price <= 0) {
        this.uiManager.showError('Completa el activo, la cantidad y el precio.');
        return;
      }

      if (date > hoyLocal()) { this.uiManager.showError('La fecha no puede ser futura.'); return; }

      const precioOk = this._confirmarPrecio(key, qty, price);
      if (precioOk === null) return;
      price = precioOk;

      const asset = window.EXISTING_ASSETS?.[key];
      if (!asset || asset.qty < qty) {
        this.uiManager.showError(`No tienes suficientes unidades. Tienes: ${asset?.qty?.toFixed(8) || 0}`);
        return;
      }

      const commission = parseFloat(document.getElementById('sellCommission')?.value) || 0;
      const costAvgAtSale = parseFloat(document.getElementById('sellCostAvg')?.value) || asset.costAvg;
      const gross = qty * price;
      const net = gross - commission;
      const cost = qty * costAvgAtSale;
      const pnl = net - cost;
      const pnlPct = cost > 0 ? (pnl / cost * 100) : 0;

      this.uiManager.setButtonLoading('#sellModalOverlay .modal-submit', true);

      const result = await this.transactionService.recordSale(key, qty, price, reason, observations, date, commission, costAvgAtSale, pnlPct);

      if (result.success) {
        await this._moverCash(net, 'La venta quedó registrada');
        this.uiManager.setButtonSuccess('#sellModalOverlay .modal-submit');
        await this._syncPortfolioFromSupabase();
        setTimeout(() => this.closeSellModal(), 700);
      } else {
        this.uiManager.showError(result.error);
        this.uiManager.setButtonLoading('#sellModalOverlay .modal-submit', false);
      }
    } catch (err) {
      this.uiManager.showError(err.message);
      this.uiManager.setButtonLoading('#sellModalOverlay .modal-submit', false);
    }
  }

  /**
   * Calcula el portafolio UNA vez y lo publica en window.PORTFOLIO.
   *
   * Todos los renderizadores leen de ahí en vez de recorrer ASSET_DATA y
   * EXISTING_ASSETS por su cuenta, que es lo que antes estaba duplicado en
   * seis sitios con variaciones sutiles. Va por window porque portfolio-ui.js
   * y las vistas son scripts clásicos y no pueden importar módulos.
   */
  _recomputeModel() {
    window.PORTFOLIO = computePortfolio(
      window.EXISTING_ASSETS || {},
      pricesFromAssetData(window.ASSET_DATA || []),
      window.CURRENT_CASH || 0
    );
    return window.PORTFOLIO;
  }

  /**
   * Franja de estado del DCA + cash.
   *
   * Sustituye al tracker anterior, que mostraba "$50 USD / mes", un "Próximo:
   * agosto 1, 2026" que ya había pasado y unos contadores "+4 / $200" escritos
   * a mano. Ahora el estado sale de las compras reales del mes.
   */
  /**
   * Oportunidades: lo que sugirió el reporte, y si no hubo (el perfil prohíbe
   * abrir posiciones nuevas), las categorías más por debajo de su objetivo de
   * asignación, calculadas con el portafolio real.
   */
  _renderOportunidades() {
    const grid = document.querySelector('.opp-grid');
    if (!grid) return;
    const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
    const delReporte = this._historicalReports?.[0]?.portfolio_snapshot?.newOpportunities;
    if (Array.isArray(delReporte) && delReporte.length) return; // ya viene dibujado
    const alloc = (window.PORTFOLIO || this._recomputeModel())?.allocation;
    if (!alloc) return;
    const p = window.PORTFOLIO || this._recomputeModel();
    const tickersDe = f => p.byAsset.filter(a => a.market > 0 && f(a)).slice(0, 3).map(a => a.key.toUpperCase()).join(', ');
    const ejemplos = {
      stock: tickersDe(a => a.type === 'stock'),
      etf: tickersDe(a => a.type === 'etf'),
      btc: 'BTC', eth: 'ETH',
    };
    // Altcoins: nunca se sugieren (el perfil prohíbe abrir o añadir altcoins).
    const brechas = brechasDeAsignacion(alloc, 2).filter(b => b.key !== 'alt').slice(0, 3);
    grid.innerHTML = brechas.length
      ? brechas.map(b => `<div class="opp-card"><div class="opp-asset">${esc(b.label)}</div>`
          + `<div class="opp-reason">Pesa ${b.actual.toFixed(1)}% y tu objetivo es ${b.target}%: faltan ${b.diff.toFixed(1)} pp. Si entra dinero extra, iría aquí${ejemplos[b.key] ? ' (' + esc(ejemplos[b.key]) + ')' : ''}, siempre después de cumplir el DCA y las deudas.</div>`
          + `<div class="opp-risk">Sale de tu asignación objetivo, no es una señal de mercado</div></div>`).join('')
      : '<div class="opp-card"><div class="opp-asset">Todo en rango</div><div class="opp-reason">Ninguna categoría está a más de 2 pp de su objetivo. Sigue con el DCA.</div></div>';
  }

  /** Opinión y perfil de riesgo del último reporte (antes eran texto fijo del HTML). */
  _renderAnalista() {
    const snap = this._historicalReports?.[0]?.portfolio_snapshot;
    if (!snap) return;
    const op = document.querySelector('.analyst-opinion');
    if (op && snap.analystOpinion) op.textContent = snap.analystOpinion;
    const rb = document.querySelector('.risk-badge');
    if (rb && snap.riskProfile) {
      const nodo = [...rb.childNodes].find(n => n.nodeType === 3);
      if (nodo) nodo.textContent = 'Perfil de riesgo: ' + snap.riskProfile;
    }
  }

  /** Score de salud: las reglas están en scoreSalud(); aquí se muestran sus partes. */
  _renderScore(portafolio) {
    const cont = document.getElementById('scoreItems');
    if (!cont) return;
    const dca = dcaStatus(this._journal || []);
    // Sin la bitácora cargada no se puede juzgar el DCA: mejor nada que un dato falso.
    const r = this._journal ? scoreSalud(portafolio, dca) : null;
    const num = document.getElementById('scoreNum');
    const nivel = document.getElementById('scoreNivel');
    const barra = document.getElementById('scoreBarra');
    const card = document.getElementById('scoreCard');
    card.dataset.nivel = r?.nivel ?? '';
    num.textContent = r ? r.nota.toFixed(1) : '—';
    nivel.textContent = r ? { bueno: 'Saludable', medio: 'En observación', bajo: 'Requiere atención' }[r.nivel] : 'Sin datos';
    barra.style.width = r ? r.nota * 10 + '%' : '0';
    cont.replaceChildren();
    if (!r) return;

    const fila = (nombre, detalle, puntos) => {
      const f = document.createElement('div');
      f.className = 'score-item';
      for (const [clase, t] of [['score-item-nombre', nombre], ['score-item-detalle', detalle], ['score-item-puntos num', puntos]]) {
        const e = document.createElement('span');
        e.className = clase;
        e.textContent = t;
        f.append(e);
      }
      cont.append(f);
    };
    const pts = x => `${x.puntos.toFixed(1)}/${x.max}`;
    const parte = id => r.partes.find(x => x.id === id);
    fila('Balance', `${parte('balance').fuera.toFixed(0)}% fuera de tu asignación objetivo`, pts(parte('balance')));
    fila('Resultado', `${fmtPct(parte('resultado').pnlPct)} sobre lo invertido`, pts(parte('resultado')));
    const estado = d => d.completo ? 'hecho' : d.parcial ? `faltan ${fmtUSD(d.falta)}` : new Date().getDate() < d.dia ? `toca el ${d.dia}` : 'pendiente';
    const conDca = parte('dca');
    fila('DCA del mes', dca.map(d => `${d.id === 'btc' ? 'BTC' : 'Acciones'}: ${estado(d)}`).join(' · '),
      conDca ? pts(conDca) : 'aún no toca');
  }

  /** Candidatas en seguimiento: señal, nota y precio del último reporte. */
  _renderSeguimiento() {
    const grid = document.getElementById('watchGrid');
    const tpl = document.getElementById('watchCardTemplate');
    if (!grid || !tpl) return;
    const rep = this._historicalReports?.[0];
    const snap = rep?.portfolio_snapshot ?? {};
    const lista = (Array.isArray(snap.watchlist) ? snap.watchlist : [])
      .filter(w => w?.ticker && !(window.EXISTING_ASSETS?.[String(w.ticker).toLowerCase()]?.qty > 0));
    grid.replaceChildren();
    if (!lista.length) {
      const v = document.createElement('div');
      v.className = 'chart-vacia';
      v.textContent = 'El último reporte no trae candidatas en seguimiento.';
      grid.append(v);
      return;
    }
    for (const w of lista) {
      const nodo = tpl.content.cloneNode(true);
      const q = c => nodo.querySelector(c);
      const precio = snap.watchPrices?.[String(w.ticker).toLowerCase()];
      const compra = w.signal === 'BUY';
      q('.asset-icon').textContent = String(w.ticker)[0].toUpperCase();
      q('.asset-ticker').textContent = String(w.ticker).toUpperCase();
      q('.signal-badge').textContent = compra ? 'COMPRAR' : 'ESPERAR';
      q('.signal-badge').classList.add(compra ? 'signal-buy' : 'signal-wait');
      q('.asset-price').textContent = precio?.price > 0 ? fmtPrice(precio.price) : 'Precio desde el próximo reporte';
      q('.asset-price').classList.toggle('sin-precio', !(precio?.price > 0));
      const c = q('.asset-change');
      if (precio?.change7d && precio.change7d !== '—') {
        c.textContent = `${precio.change7d} en la semana del reporte`;
        c.classList.add(String(precio.change7d).startsWith('-') ? 'neg' : 'pos');
      } else c.remove();
      q('.asset-context').textContent = w.note || '';
      q('.watch-tag').textContent = `Según el reporte del ${fmtFecha(rep.report_date)} · no lo tienes`;
      grid.append(nodo);
    }
  }

  /** Caídas grandes y datos viejos, con lo que dice el plan. */
  _renderAlertas() {
    const reporte = this._historicalReports?.[0];
    const cont = document.getElementById('alertaCaidas');
    if (!cont || !reporte) return;
    const p = window.PORTFOLIO || this._recomputeModel();
    const change = {};
    (window.ASSET_DATA || []).forEach(a => { change[String(a.ticker).toLowerCase()] = a.change; });
    const lista = alertasDeCaidas({
      byAsset: p.byAsset, total: p.totals.grandTotal,
      totalAnterior: reporte.portfolio_snapshot?.total,
      change, reportDate: reporte.report_date,
    });
    const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
    cont.innerHTML = lista.map(a => `<div class="alerta-caida is-${a.nivel}" role="alert">${esc(a.texto)}</div>`).join('');
  }

  /**
   * Acciones recomendadas: salen del último reporte guardado y se cruzan con
   * las compras del mes. Se vuelve a dibujar en cada sincronización, así que
   * cambia sola al registrar una compra o al llegar un reporte nuevo.
   */
  _renderAcciones() {
    const cuerpo = document.querySelector('.decision-card .decision-body');
    if (!cuerpo) return;
    const reporte = this._historicalReports?.[0];
    const acciones = reporte?.portfolio_snapshot?.actions;
    if (!Array.isArray(acciones) || !acciones.length) return; // deja el HTML del reporte
    const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
    const plan = planDeAcciones(acciones, dcaStatus(this._journal || []));
    const etiqueta = { hacer: 'Hacer', evitar: 'Evitar', seguir: 'Seguimiento' };
    const chip = e => !e ? '' : e.completo
      ? `<span class="act-chip is-done">Hecho · ${fmtUSD(e.invertido)}</span>`
      : e.parcial ? `<span class="act-chip is-partial">Faltan ${fmtUSD(e.falta)}</span>`
      : `<span class="act-chip is-pending">Pendiente · ${fmtUSD(e.monto)}</span>`;
    const pendientes = plan.filter(a => a.grupo === 'hacer' && !a.estado?.completo).length;
    cuerpo.innerHTML =
      `<div class="act-resumen">${pendientes ? `${pendientes} por hacer este mes` : 'Todo al día este mes'}`
      + ` · según el reporte del ${fmtFecha(reporte.report_date)}</div>`
      + plan.map(a => `<div class="act-item g-${a.grupo}${a.estado?.completo ? ' is-done' : ''}">`
        + `<span class="act-tag">${etiqueta[a.grupo]}</span>`
        + `<span class="act-text">${esc(a.texto)}</span>${chip(a.estado)}</div>`).join('');
  }

  _renderDca() {
    const strip = document.getElementById('dcaStrip');
    if (!strip) return;

    const estado = dcaStatus(this._journal || []);
    strip.innerHTML = '';

    for (const t of estado) {
      const tile = document.createElement('div');
      tile.className = 'dca-tile ' + (t.completo ? 'is-done' : t.parcial ? 'is-partial' : 'is-pending');

      const estadoTexto = t.completo
        ? `Hecho · ${fmtUSD(t.invertido)}`
        : t.parcial
          ? `Faltan ${fmtUSD(t.falta)}`
          : `Pendiente · ${fmtUSD(t.monto)}`;

      const proxima = t.proxima.toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });

      tile.innerHTML =
        `<div class="dca-tile-icon" style="background:${t.color}22;color:${t.color}">${t.icon}</div>` +
        `<div class="dca-tile-body">` +
          `<div class="dca-tile-label">${t.label}</div>` +
          `<div class="dca-tile-state">${estadoTexto}</div>` +
        `</div>` +
        `<div class="dca-tile-meta">` +
          `<div class="dca-tile-check">${t.completo ? '✅' : t.parcial ? '◐' : '○'}</div>` +
          `<div class="dca-tile-next">${proxima}</div>` +
        `</div>`;
      strip.appendChild(tile);
    }

    // Ficha de cash. Conserva los ids que escribe cash.js.
    const cash = document.createElement('div');
    cash.className = 'dca-tile is-cash';
    cash.innerHTML =
      `<div class="dca-tile-icon" style="background:rgba(90,96,128,.15);color:var(--text-muted)">$</div>` +
      `<div class="dca-tile-body">` +
        `<div class="dca-tile-label">Cash disponible</div>` +
        `<div class="dca-tile-state mono" id="cashDisplayAmount">—</div>` +
        `<div class="dca-tile-sub" id="cashDisplayDate"></div>` +
      `</div>` +
      `<button class="cash-update-btn" onclick="openCashModal()" aria-label="Actualizar cash disponible">✏️</button>`;
    strip.appendChild(cash);

    if (typeof window.updateCashDisplayPublic === 'function') window.updateCashDisplayPublic();
  }

  /**
   * Próximos eventos: las fechas de DCA se calculan aquí; las de mercado (FED,
   * earnings) las trae el análisis mensual y viven en el snapshot.
   *
   * Antes esta sección estaba escrita a mano con fechas de junio y julio, que a
   * finales de agosto llevaban dos meses vencidas.
   */
  _renderEvents() {
    const grid = document.getElementById('eventsGrid');
    if (!grid) return;

    const delReporte = this._historicalReports?.[0]?.portfolio_snapshot?.upcomingEvents || [];
    const eventos = upcomingEvents(dcaStatus(this._journal || []), delReporte);

    grid.innerHTML = '';
    if (!eventos.length) {
      grid.innerHTML = '<div class="cal-empty">Sin eventos próximos. Se llenan con el análisis mensual.</div>';
      return;
    }

    const colorPorTipo = {
      dca: 'var(--accent)', fed: 'var(--blue)', earnings: 'var(--yellow)',
      macro: 'var(--orange)', crypto: 'var(--green)',
    };

    for (const e of eventos) {
      const color = e.color || colorPorTipo[e.tipo] || 'var(--text-muted)';
      const row = document.createElement('div');
      row.className = 'cal-row';
      row.innerHTML =
        `<div class="cal-fecha mono" style="color:${color}">${e.fecha.toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })}</div>` +
        `<div class="cal-dot" style="background:${color}"></div>` +
        `<div class="cal-evento"></div>`;
      row.querySelector('.cal-evento').textContent = e.texto;   // texto del modelo: nunca como HTML
      grid.appendChild(row);
    }
  }

  /**
   * Señales del mercado, una tarjeta por activo.
   *
   * El HTML de la pestaña Activos tenía #stocksContainer, #cryptoContainer y
   * una plantilla desde siempre, pero ningún código los llenaba: la sección
   * salía vacía. Ahora se pinta desde el modelo más la señal del reporte.
   */
  _renderSignals() {
    const stocksEl = document.getElementById('stocksContainer');
    const cryptoEl = document.getElementById('cryptoContainer');
    const tmpl     = document.getElementById('assetCardTemplate');
    if (!stocksEl || !cryptoEl || !tmpl) return;

    const p = window.PORTFOLIO || this._recomputeModel();
    stocksEl.innerHTML = '';
    cryptoEl.innerHTML = '';

    const meta = {};
    (window.ASSET_DATA || []).forEach(a => { meta[a.ticker.toLowerCase()] = a; });

    const etiqueta = { buy: 'COMPRAR', hold: 'MANTENER', wait: 'ESPERAR' };

    for (const a of p.byAsset) {
      const m      = meta[a.key] || {};
      const color  = (window.ASSET_COLORS || {})[a.key] || 'var(--accent)';
      const senal  = String(m.signal || 'hold').toLowerCase();
      const nodo   = tmpl.content.cloneNode(true);
      const q      = sel => nodo.querySelector(sel);

      const icono = q('.asset-icon');
      icono.textContent     = m.icon || a.ticker[0];
      icono.style.background = color + '22';
      icono.style.color      = color;

      q('.asset-ticker').textContent = a.ticker;
      q('.asset-label').textContent  = a.label;

      const badge = q('.signal-badge');
      badge.textContent = etiqueta[senal] || 'MANTENER';
      badge.className   = 'signal-badge signal-' + senal;

      q('.asset-price').textContent = fmtPrice(a.price);

      const change = q('.asset-change');
      change.textContent = m.change || '—';
      change.className   = 'asset-change num ' + (String(m.change || '').startsWith('-') ? 'neg' : 'pos');

      q('.asset-holdings-qty').textContent = window.formatQty(a.qty);

      const comparar = nodo.querySelectorAll('.pc-item .mono');
      if (comparar[0]) comparar[0].textContent = fmtPrice(a.costAvg);
      if (comparar[1]) comparar[1].textContent = fmtPrice(a.price);

      const ganancia = q('.pc-gain');
      ganancia.textContent = fmtPct(a.pnlPct);
      ganancia.className   = 'pc-gain ' + signClass(a.pnlPct);

      const mini = nodo.querySelectorAll('.port-mini .num');
      if (mini[0]) mini[0].textContent = fmtUSD(a.cost);
      if (mini[1]) mini[1].textContent = fmtUSD(a.market);
      if (mini[2]) {
        mini[2].textContent = fmtSigned(a.pnl);
        mini[2].className   = 'num ' + signClass(a.pnl);
      }

      // Sin dato mes-a-mes por activo todavía: se oculta en vez de mentir.
      const delta = q('.asset-delta');
      if (delta) delta.style.display = 'none';

      // El margen de seguridad sólo aplica a activos con flujo de caja.
      const margen = q('.margin-safety');
      const val    = (window.VALUATIONS || {})[a.key];
      if (margen) {
        if (val && a.price > 0) {
          const objetivo = (val.lynch + val.consenso + val.propio) / 3;
          const pct = ((objetivo - a.price) / a.price) * 100;
          q('.margin-safety-value').textContent = `${fmtPrice(objetivo)} · ${fmtPct(pct)}`;
        } else {
          margen.style.display = 'none';
        }
      }

      const contexto = q('.asset-context');
      if (contexto) {
        // Texto del modelo: siempre como texto, nunca como HTML.
        if (m.context && m.context !== '—') contexto.textContent = m.context;
        else contexto.style.display = 'none';
      }

      (a.type === 'crypto' ? cryptoEl : stocksEl).appendChild(nodo);
    }
  }

  /** Opciones del filtro de meses, derivadas de la bitácora real. */
  _renderMonthFilter() {
    const sel = document.getElementById('logMonthFilter');
    if (!sel) return;

    const meses = [...new Set((this._journal || [])
      .filter(r => !r.fecha_venta && r.fecha)
      .map(r => String(r.fecha).substring(0, 7)))].sort().reverse();

    const previo = sel.value;
    sel.innerHTML = '<option value="all">Todos los meses</option>';
    for (const m of meses) {
      const [a, mm] = m.split('-');
      const etiqueta = new Date(+a, +mm - 1, 1).toLocaleDateString('es-CO', { month: 'long', year: 'numeric' });
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = etiqueta.charAt(0).toUpperCase() + etiqueta.slice(1);
      sel.appendChild(opt);
    }
    sel.value = [...sel.options].some(o => o.value === previo) ? previo : (meses[0] || 'all');
  }

  _rerenderPortfolio() {
    ['stocksPnlContainer','cryptoPnlContainer','stocksCompContainer','cryptoCompContainer']
      .forEach(id => { const el = document.getElementById(id); if (el) el.innerHTML = ''; });
    window.renderPnl?.();
    window.renderComp?.();
    window.populateAssetSelects?.();
  }
}

// Crear instancia global y exponer al window
const app = new InvestmentApp();
window.app = app;

// Inicializar cuando carga el DOM
window.addEventListener('load', () => app.initialize());

// Exponer métodos globales para onclick del HTML
window.openBuyModal = () => app.openBuyModal();
window.closeBuyModal = () => app.closeBuyModal();
window.openSellModal = () => app.openSellModal();
window.closeSellModal = () => app.closeSellModal();
window.updateBuyPreview = () => app.updateBuyPreview();
window.updateSellPreview = () => app.updateSellPreview();
window.updateSellQtyButtons = () => app.updateSellQtyButtons();
window.setSellQuantityType = (type) => app.setSellQuantityType(type);
window.submitBuy = () => app.submitBuy();
window.openEditBuy = (id, precioSugerido) => app.openEditBuy(id, precioSugerido);
window.closeEditBuyModal = () => app.closeEditBuyModal();
window.submitEditBuy = () => app.submitEditBuy();
window.updateEditBuyPreview = () => app.updateEditBuyPreview();
window.submitSale = () => app.submitSale();
window.refreshPortfolio = () => app.refreshPortfolio();
window.deleteTransaction = (id) => app.deleteTransaction(id);
window.closeDeleteModal = () => app.closeDeleteModal();
window.confirmDelete = () => app.confirmDelete();
iniciarCompra({ journal: () => app._journal || [] });
window.updateResumenCards = () => app._updateResumenCards();
window.updateAnalisisTab       = () => app._updateAnalisisTab();
window.renderPortfolioChart    = () => app._renderPortfolioChart();
window.renderMonthlyHistory    = () => app._renderMonthlyHistory();
window.renderDca               = () => app._renderDca();
window.renderSignals           = () => app._renderSignals();
window.renderEvents            = () => app._renderEvents();
window.renderMonthFilter       = () => app._renderMonthFilter();
window.saveCashToSupabase = (amount) => app.updateCash(amount);
