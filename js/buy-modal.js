/**
 * buy-modal.js
 * Formulario de compra: por monto o por cantidad, último precio ya puesto y,
 * antes de confirmar, qué pasa con el cash, la asignación y el DCA.
 * Los cálculos están en portfolio-model.js (impactoCompra, cantidadPorMonto).
 */
import { impactoCompra, cantidadPorMonto, pricesFromAssetData } from './portfolio-model.js';
import { hoyLocal, fmtFecha } from './dates.js';
import { fmtUSD, fmtPrice } from './format.js';

const $ = id => document.getElementById(id);
const num = id => parseFloat($(id)?.value) || 0;
const usd2 = v => (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const TITULO = '📥 Registrar compra';

let modo = 'monto';
let precioPuesto = null;      // { valor, fecha } mientras el usuario no lo cambie
let depositoTocado = false;
let journalActual = () => [];

export function abrirCompra() {
  for (const id of ['buyAssetSelect', 'buyNewTicker', 'buyMonto', 'buyQty', 'buyPrice', 'buyCommission', 'buyFundamento', 'buyTargetPrice', 'buyDepositoMonto']) $(id).value = '';
  const tipo = $('buyNewType');
  tipo.value = 'crypto'; tipo.disabled = true; tipo.style.opacity = '.7';
  $('newTickerField').style.display = 'none';
  // Siempre hoy: conservaba la fecha de la compra anterior.
  $('buyDate').value = hoyLocal();
  $('buyDate').max = hoyLocal();
  $('buyDescontar').checked = true;
  precioPuesto = null;
  depositoTocado = false;
  ponerModo('monto');
  $('buyModalOverlay').classList.add('show');
}

function ponerModo(nuevo) {
  modo = nuevo;
  document.querySelectorAll('[data-modo-compra]').forEach(b => {
    const activo = b.dataset.modoCompra === modo;
    b.classList.toggle('active', activo);
    b.setAttribute('aria-pressed', activo);
  });
  $('buyMontoField').hidden = modo !== 'monto';
  $('buyQtyField').hidden = modo === 'monto';
  pintar();
}

/** Precio del último reporte. Solo si salió de un reporte: nunca un costo promedio. */
function ponerPrecio() {
  const key = window.getSelectedAssetKey();
  const intacto = !$('buyPrice').value || (precioPuesto && num('buyPrice') === precioPuesto.valor);
  if (intacto) {
    const meta = (window.ASSET_DATA || []).find(a => a.ticker.toLowerCase() === key);
    precioPuesto = meta?.priceDate && meta.price > 0 ? { valor: Number(meta.price), fecha: meta.priceDate } : null;
    $('buyPrice').value = precioPuesto ? precioPuesto.valor : '';
  }
  pintar();
}

/** Lo que hay en el formulario, con la cantidad ya resuelta. */
export function leerCompra(precio = num('buyPrice')) {
  const qty = modo === 'monto' ? cantidadPorMonto(num('buyMonto'), precio) : num('buyQty');
  return {
    key: window.getSelectedAssetKey(), type: $('buyNewType').value,
    qty, price: precio, fee: num('buyCommission'), fecha: $('buyDate').value,
    fundamento: $('buyFundamento').value.trim() || null,
    targetPrice: num('buyTargetPrice') || null,
    descontar: $('buyDescontar').checked,
    deposito: $('buyDeposito').hidden ? 0 : num('buyDepositoMonto'),
    precioDelReporte: precioPuesto && precioPuesto.valor === precio ? precioPuesto.fecha : null,
  };
}

export const calcularImpacto = compra => impactoCompra({
  holdings: window.EXISTING_ASSETS || {}, prices: pricesFromAssetData(window.ASSET_DATA || []),
  cash: window.CURRENT_CASH || 0, journal: journalActual(), compra,
});

function fila(cont, nombre, valor, clase = '') {
  const f = document.createElement('div');
  f.className = 'buy-preview-row ' + clase;
  for (const [t, c] of [[nombre, ''], [valor, 'num']]) {
    const s = document.createElement('span');
    s.className = c; s.textContent = t;
    f.append(s);
  }
  cont.append(f);
}
function nota(cont, texto, clase) {
  const n = document.createElement('div');
  n.className = 'buy-nota ' + clase;
  n.textContent = texto;
  cont.append(n);
}

export function pintar() {
  const c = leerCompra();
  const enUso = precioPuesto && num('buyPrice') === precioPuesto.valor;
  $('buyPriceHint').textContent = enUso
    ? `Precio del reporte del ${fmtFecha(precioPuesto.fecha)}. Cámbialo por el de tu compra.` : '';
  $('buyMontoHint').textContent = modo === 'monto' && c.qty > 0
    ? `≈ ${c.qty.toLocaleString('en-US', { maximumFractionDigits: 8 })} ${c.key.toUpperCase()}. Si tu comprobante dice otra cantidad, usa "Por cantidad".` : '';

  const listo = c.key && c.qty > 0 && c.price > 0;
  const prev = $('buyPreview');
  prev.style.display = listo ? 'flex' : 'none';
  $('buyCashBox').hidden = !listo;
  const boton = document.querySelector('#buyModalOverlay .modal-submit');
  if (!listo) { $('buyDeposito').hidden = true; boton.textContent = TITULO; return; }

  const r = calcularImpacto(c);
  prev.replaceChildren();
  if (c.fee > 0) { fila(prev, 'Subtotal', usd2(c.qty * c.price)); fila(prev, 'Comisión', '+' + usd2(c.fee)); }
  fila(prev, 'Total invertido', usd2(r.total), 'es-total');
  fila(prev, 'Tendrás', `${r.cantidadTotal.toLocaleString('en-US', { maximumFractionDigits: 8 })} a ${fmtPrice(r.costoPromedio)} promedio`);
  const a = r.asignacion;
  fila(prev, `${a.label} (objetivo ${a.objetivo}%)`, `${a.antes.toFixed(1)}% → ${a.despues.toFixed(1)}%`);
  if (r.dca) {
    nota(prev, {
      completa: `✓ Completa el ${r.dca.label} de este mes.`,
      parcial: `${r.dca.label}: llevarías ${usd2(r.dca.invertido)} de ${fmtUSD(r.dca.monto)}.`,
      extra: `El ${r.dca.label} de este mes ya estaba hecho: esta compra es adicional.`,
      'otro-mes': `Por la fecha, no cuenta para el ${r.dca.label} de este mes.`,
    }[r.dca.estado], r.dca.estado === 'completa' ? 'is-ok' : '');
  }
  r.avisos.forEach(t => nota(prev, '⚠️ ' + t, 'is-aviso'));

  const falta = c.descontar ? r.falta : 0;
  const dep = $('buyDeposito');
  dep.hidden = !(falta > 0);
  if (falta > 0) {
    if (!depositoTocado) $('buyDepositoMonto').value = falta.toFixed(2);
    $('buyDepositoTexto').textContent = `Tienes ${usd2(window.CURRENT_CASH || 0)} y te faltan ${usd2(falta)}. Si depositaste dinero, escribe cuánto; si no, cierra y revisa los datos.`;
  }
  // Redondeo a centavos; `|| 0` evita el "-$0.00".
  const quedara = Math.round((r.cashDespues + (falta > 0 ? num('buyDepositoMonto') : 0)) * 100) / 100 || 0;
  $('buyCashTexto').textContent = c.descontar ? `Descontar de mi cash · quedará en ${usd2(quedara)}` : 'Descontar de mi cash · no se tocará';
  boton.textContent = falta > 0 ? '📥 Registrar depósito y compra' : TITULO;
}

export function iniciarCompra({ journal }) {
  journalActual = journal;
  document.querySelectorAll('[data-modo-compra]').forEach(b => b.addEventListener('click', () => {
    // Al pasar a cantidad se conserva la calculada.
    if (modo === 'monto' && b.dataset.modoCompra === 'cantidad') $('buyQty').value = leerCompra().qty || '';
    ponerModo(b.dataset.modoCompra);
  }));
  $('buyAssetSelect').addEventListener('change', ponerPrecio);
  $('buyNewTicker').addEventListener('change', ponerPrecio);
  $('buyDepositoMonto').addEventListener('input', () => { depositoTocado = true; });
  $('buyModalOverlay').addEventListener('input', pintar);
  $('buyModalOverlay').addEventListener('change', pintar);
}
