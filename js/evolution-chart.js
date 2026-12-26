/**
 * evolution-chart.js
 * Dibuja la evolución: valor de los activos contra capital invertido.
 * Los cálculos están en portfolio-model.js (serieEvolucion, tramosResultado).
 *
 * El SVG se construye al ancho REAL del contenedor (1 unidad = 1 px). Antes era
 * un lienzo fijo de 640 que en el celular se encogía y dejaba textos de ~5 px.
 */
import { tramosResultado, marcasEje } from './portfolio-model.js';
import { fmtUSD, fmtSigned, fmtPct } from './format.js';
import { fmtFecha } from './dates.js';

const DIA = 86400000;
const corto = (v, paso) => (Math.abs(v) >= 1000
  ? '$' + (v / 1000).toFixed(paso % 1000 === 0 ? 0 : paso % 100 === 0 ? 1 : 2) + 'k' : '$' + Math.round(v));
const texto = (tag, clase, contenido) => {
  const e = document.createElement(tag);
  e.className = clase;
  e.textContent = contenido;
  return e;
};

/** Posiciones de las etiquetas de fecha: primera, última y las que quepan. */
function etiquetasX(serie, xOf, minSep) {
  const ult = serie.length - 1;
  const sel = [ult];
  const cabe = i => sel.every(j => Math.abs(xOf(serie[i].t) - xOf(serie[j].t)) >= minSep);
  if (cabe(0)) sel.push(0);
  for (let i = ult - 1; i > 0; i--) if (cabe(i)) sel.push(i);
  return sel;
}

export function dibujarEvolucion(wrap, serie) {
  // Con la pestaña oculta el ancho es 0: el ResizeObserver redibuja al verla.
  const W = Math.max(260, Math.round(wrap.clientWidth || 640));
  const movil = W < 520;
  const H = movil ? 220 : 270;
  const m = { izq: 48, der: 14, sup: 14, inf: 28 };
  const cW = W - m.izq - m.der, cH = H - m.sup - m.inf;

  const vals = serie.flatMap(p => (p.invertido === null ? [p.valor] : [p.valor, p.invertido]));
  const lo = Math.min(...vals), hi = Math.max(...vals);
  const aire = (hi - lo || hi * 0.1) * 0.12;
  const min = Math.max(0, lo - aire), max = hi + aire;
  const t0 = serie[0].t, t1 = serie[serie.length - 1].t;
  const xOf = t => m.izq + ((t - t0) / (t1 - t0 || DIA)) * cW;
  const yOf = v => m.sup + cH - ((v - min) / (max - min)) * cH;
  const pt = (t, v) => `${xOf(t).toFixed(1)},${yOf(v).toFixed(1)}`;

  const marcas = marcasEje(min, max, movil ? 3 : 4);
  const paso = marcas.length > 1 ? marcas[1] - marcas[0] : 1000;
  const grid = marcas.map(v => {
    const y = yOf(v).toFixed(1);
    return `<line x1="${m.izq}" y1="${y}" x2="${W - m.der}" y2="${y}" class="ev-grid"/>`
      + `<text x="${m.izq - 8}" y="${+y + 4}" text-anchor="end" class="ev-eje">${corto(v, paso)}</text>`;
  }).join('');

  const areas = tramosResultado(serie).map(tr => {
    const ida = tr.puntos.map(p => pt(p.t, p.valor));
    const vuelta = tr.puntos.map(p => pt(p.t, p.invertido)).reverse();
    return `<path d="M${ida.join('L')}L${vuelta.join('L')}Z" class="ev-area ${tr.signo > 0 ? 'pos' : 'neg'}"/>`;
  }).join('');

  const conInv = serie.filter(p => p.invertido !== null);
  const linea = (ps, k) => 'M' + ps.map(p => pt(p.t, p[k])).join('L');
  const ultimo = serie[serie.length - 1];

  const fechas = etiquetasX(serie, xOf, movil ? 62 : 78).map(i => {
    const p = serie[i];
    const ancla = i === serie.length - 1 ? 'end' : i === 0 ? 'start' : 'middle';
    const dx = ancla === 'end' ? m.der : 0;
    const lbl = p.hoy ? 'Hoy' : fmtFecha(p.fecha, { day: 'numeric', month: 'short' }).replace(/ de /g, ' ').replace(/\./g, '');
    return `<text x="${(xOf(p.t) + dx).toFixed(1)}" y="${H - 8}" text-anchor="${ancla}" class="ev-eje">${lbl}</text>`;
  }).join('');

  const puntos = serie.length <= 24
    ? serie.slice(0, -1).map(p => `<circle cx="${xOf(p.t).toFixed(1)}" cy="${yOf(p.valor).toFixed(1)}" r="4" class="ev-punto"/>`).join('') : '';
  const [ux, uy] = pt(ultimo.t, ultimo.valor).split(',');

  const resumen = `Evolución del portafolio: ${serie.length} puntos. Valor actual ${fmtUSD(ultimo.valor)}`
    + (ultimo.invertido === null ? '.' : `, invertido ${fmtUSD(ultimo.invertido)}.`) + ' Usa las flechas para recorrer las fechas.';

  wrap.innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" tabindex="0" aria-label="${resumen}">
  ${grid}<g class="chart-area">${areas}</g>
  ${conInv.length > 1 ? `<path d="${linea(conInv, 'invertido')}" class="ev-invertido"/>` : ''}
  <path d="${linea(serie, 'valor')}" class="ev-valor chart-linea"/>
  ${puntos}
  <circle cx="${ux}" cy="${uy}" r="11" class="ev-halo chart-latido"/><circle cx="${ux}" cy="${uy}" r="5" class="ev-hoy"/>
  ${fechas}
  <g class="ev-cruz" visibility="hidden"><line y1="${m.sup}" y2="${m.sup + cH}"/><circle r="6" class="ev-cruz-inv"/><circle r="6" class="ev-cruz-val"/></g>
</svg><div class="ev-tip" hidden></div>`;

  wrap._ev = { serie, xOf, yOf, W, ancho: wrap.clientWidth, i: serie.length - 1 };
  conectar(wrap);
}

function mostrar(wrap, i) {
  const { serie, xOf, yOf, W } = wrap._ev;
  const p = serie[i], prev = serie[i - 1];
  wrap._ev.i = i;
  const x = xOf(p.t);
  const cruz = wrap.querySelector('.ev-cruz');
  cruz.setAttribute('visibility', 'visible');
  const l = cruz.querySelector('line');
  l.setAttribute('x1', x); l.setAttribute('x2', x);
  const v = cruz.querySelector('.ev-cruz-val'), n = cruz.querySelector('.ev-cruz-inv');
  v.setAttribute('cx', x); v.setAttribute('cy', yOf(p.valor));
  n.setAttribute('cx', x); n.setAttribute('cy', yOf(p.invertido ?? p.valor));

  const tip = wrap.querySelector('.ev-tip');
  tip.replaceChildren(texto('div', 'ev-tip-fecha', (p.hoy ? 'Hoy · ' : '') + fmtFecha(p.fecha)));
  const fila = (clave, nombre, valor, clase = '') => {
    const f = texto('div', 'ev-tip-fila', '');
    f.append(texto('i', 'ev-clave ' + clave, ''), texto('span', '', nombre), texto('b', 'num ' + clase, valor));
    tip.append(f);
  };
  fila('valor', 'Valor', fmtUSD(p.valor));
  if (p.invertido !== null) {
    const r = p.valor - p.invertido;
    fila('invertido', 'Invertido', fmtUSD(p.invertido));
    fila('', r >= 0 ? 'Ganancia' : 'Pérdida', `${fmtSigned(r)} (${fmtPct((r / p.invertido) * 100)})`, r >= 0 ? 'pos' : 'neg');
    if (prev && prev.invertido !== null) {
      fila('', 'Cambio del resultado', fmtSigned(r - (prev.valor - prev.invertido)));
    }
  }
  tip.hidden = false;
  // Del lado contrario al dedo, sin salirse de la tarjeta.
  const w = tip.offsetWidth;
  const izq = x + 14 + w <= W ? x + 14 : x - 14 - w;
  tip.style.left = Math.max(0, Math.min(W - w, izq)) + 'px';
}

function ocultar(wrap) {
  wrap.querySelector('.ev-cruz')?.setAttribute('visibility', 'hidden');
  const tip = wrap.querySelector('.ev-tip');
  if (tip) tip.hidden = true;
}

/** Los eventos van en el contenedor y una sola vez: cada sync cambia el SVG. */
function conectar(wrap) {
  if (wrap._conectado) return;
  wrap._conectado = true;
  const apuntar = e => {
    const { serie, xOf } = wrap._ev;
    if (!wrap.querySelector('.ev-tip')) return;
    const x = e.clientX - wrap.getBoundingClientRect().left;
    let i = 0;
    serie.forEach((p, k) => { if (Math.abs(xOf(p.t) - x) < Math.abs(xOf(serie[i].t) - x)) i = k; });
    mostrar(wrap, i);
  };
  wrap.addEventListener('pointerdown', e => { wrap.classList.add('con-dedo'); apuntar(e); });
  wrap.addEventListener('pointermove', apuntar);
  // En táctil el dato se queda al levantar el dedo; se cierra tocando fuera.
  wrap.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') ocultar(wrap); });
  document.addEventListener('pointerdown', e => { if (!wrap.contains(e.target)) ocultar(wrap); });
  wrap.addEventListener('focusout', () => ocultar(wrap));
  wrap.addEventListener('keydown', e => {
    wrap.classList.remove('con-dedo');
    const paso = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (e.key === 'Escape') ocultar(wrap);
    if (!paso) return;
    e.preventDefault();
    const abierto = !wrap.querySelector('.ev-tip').hidden;
    mostrar(wrap, Math.max(0, Math.min(wrap._ev.serie.length - 1, wrap._ev.i + (abierto ? paso : 0))));
  });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      const w = wrap.clientWidth;
      if (w > 0 && w !== wrap._ev.ancho && wrap.querySelector('.ev-tip')) dibujarEvolucion(wrap, wrap._ev.serie);
    }).observe(wrap);
  }
}
