// motion.js — Animaciones que el CSS solo no puede hacer (ver css/motion.css).
// Classic script (not a module) — se carga después de tab-loader.js, cuyo
// switchTab envuelve.
//
// Reglas:
//  - Nada se anima si el sistema pide "reducir movimiento".
//  - Los números SIEMPRE terminan en el texto exacto que escribió la app; si
//    alguien más escribe a mitad de camino, la animación se retira.
//  - Una sincronización no repite las entradas: solo abrir o cambiar de pestaña.

(function () {
  var reducir = window.matchMedia('(prefers-reduced-motion: reduce)');
  var CIFRAS = ['stickyTotal', 'stickyPnl', 'resumeCostBase', 'resumeMarket', 'resumePnl', 'resumeTotal', 'chartCurrentVal'];
  var ORDEN = ['resumen', 'activos', 'transacciones', 'analisis'];
  var previos = {};
  var actual = 'resumen';

  function aplicar() { document.body.classList.toggle('anim', !reducir.matches); }
  function activas() { return document.body.classList.contains('anim'); }

  /** "-$1,157.30" → { antes:'-$', valor:1157.3, dec:2, despues:'' } o null. */
  function partir(texto) {
    var m = /^([^\d]*)(\d[\d,]*(?:\.(\d+))?)(.*)$/.exec(texto);
    if (!m) return null;
    return { antes: m[1], valor: parseFloat(m[2].replace(/,/g, '')), dec: (m[3] || '').length, despues: m[4] };
  }

  function contar(el, desdeTexto) {
    var final = el.textContent;
    var a = partir(final), b = desdeTexto ? partir(desdeTexto) : { valor: 0, antes: a && a.antes };
    // Si cambió el signo no hay un recorrido honesto entre los dos: sin animar.
    if (!a || !b || a.antes !== b.antes || a.valor === b.valor) return;
    var t0 = null, escrito = final;
    function paso(t) {
      if (el.textContent !== escrito) return;
      if (t0 === null) t0 = t;
      var x = Math.min(1, (t - t0) / 700), e = 1 - Math.pow(1 - x, 3);
      escrito = x === 1 || !activas() ? final
        : a.antes + (b.valor + (a.valor - b.valor) * e).toLocaleString('en-US', { minimumFractionDigits: a.dec, maximumFractionDigits: a.dec }) + a.despues;
      el.textContent = escrito;
      if (escrito !== final) requestAnimationFrame(paso);
    }
    requestAnimationFrame(paso);
  }

  function tapada() {
    var g = document.getElementById('login-gate');
    return !!g && g.style.display !== 'none' && !g.classList.contains('saliendo');
  }

  function animarCifras() {
    if (tapada()) return;          // cerrarApertura() las lanza cuando se ven
    CIFRAS.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var final = el.textContent;
      if (previos[id] !== final && activas()) contar(el, previos[id]);
      previos[id] = final;
    });
  }

  function entrar(nombre, dir) {
    var p = document.getElementById('tab-' + nombre);
    if (!p || !activas()) return;
    p.style.setProperty('--dir', dir);
    p.classList.remove('entra');
    void p.offsetWidth;            // reinicia la animación
    p.classList.add('entra');
    clearTimeout(p._entra);
    p._entra = setTimeout(function () { p.classList.remove('entra'); }, 1000);
  }

  var cambiar = window.switchTab;
  window.switchTab = function (nombre) {
    var dir = ORDEN.indexOf(nombre) >= ORDEN.indexOf(actual) ? 1 : -1;
    var distinta = nombre !== actual;
    actual = nombre;
    cambiar(nombre);
    if (distinta) entrar(nombre, dir);
  };

  /** Cierra la pantalla de apertura. Idempotente. */
  window.cerrarApertura = function () {
    var g = document.getElementById('login-gate');
    if (!g || g.style.display === 'none' || g.classList.contains('saliendo')) return;
    if (!activas()) { g.style.display = 'none'; animarCifras(); return; }
    // Con carga rápida, deja terminar el dibujo del logo (~1,1 s desde el inicio).
    var falta = 1150 - performance.now();
    if (falta > 0) { setTimeout(window.cerrarApertura, falta); return; }
    g.classList.add('saliendo');
    entrar(actual, 1);
    animarCifras();
    setTimeout(function () { g.style.display = 'none'; g.classList.remove('saliendo'); }, 300);
  };

  document.addEventListener('portfolio-synced', animarCifras);

  document.addEventListener('DOMContentLoaded', function () {
    aplicar();
    if (reducir.addEventListener) reducir.addEventListener('change', aplicar);

    var loader = document.getElementById('syncLoader');
    var logo = document.querySelector('.sticky-logo');
    if (loader && logo) {
      new MutationObserver(function () {
        logo.classList.toggle('girando', loader.classList.contains('visible'));
      }).observe(loader, { attributes: true, attributeFilter: ['class'] });
    }

    // Red de seguridad: si app.js no llega a arrancar, no dejar la pantalla de
    // apertura para siempre; se muestra el formulario, como antes.
    setTimeout(function () {
      var g = document.getElementById('login-gate');
      if (g) g.classList.remove('cargando');
    }, 12000);
  });

  window._motion = { partir: partir };
})();
