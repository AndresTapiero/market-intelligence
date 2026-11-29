/**
 * dates.js
 * Fechas de calendario (columna `fecha`, `report_date`) en horario local.
 *
 * Dos errores se cancelaban a medias en la app:
 *   - Al GUARDAR, el valor por defecto era new Date().toISOString().split('T')[0],
 *     que es la fecha UTC. En Colombia (UTC-5) una compra hecha después de las
 *     7 p. m. se guardaba con el día siguiente.
 *   - Al MOSTRAR, new Date('2026-08-13') interpreta el texto como medianoche
 *     UTC y toLocaleDateString lo pasa a local, o sea el día ANTERIOR (12 ago).
 *     Una compra de noche se veía bien por casualidad; una de día, un día antes.
 *
 * Esa misma lectura dejaba fuera del DCA las compras del día 1 de cada mes
 * (medianoche UTC del 1 = 31 del mes anterior en local).
 *
 * Aquí una fecha de calendario es siempre "AAAA-MM-DD" y se lee como
 * medianoche LOCAL, sin pasar por UTC.
 */

const dos = n => String(n).padStart(2, '0');

/** Hoy en horario local, "AAAA-MM-DD". */
export function hoyLocal(d = new Date()) {
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

/** "AAAA-MM-DD" (o con hora detrás) → Date a medianoche local. Date pasa igual. */
export function parseFechaLocal(valor) {
  if (valor instanceof Date) return valor;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(valor ?? ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(NaN);
}

/** Fecha de calendario lista para mostrar; cadena vacía si no es válida. */
export function fmtFecha(valor, opciones = { day: '2-digit', month: 'short', year: 'numeric' }) {
  const f = parseFechaLocal(valor);
  return Number.isNaN(+f) ? '' : f.toLocaleDateString('es-CO', opciones);
}

/** "27 nov" si es de este año; "27 nov 2025" si no. Más corta para listas. */
export function fmtFechaCorta(valor, hoy = new Date()) {
  const f = parseFechaLocal(valor);
  if (Number.isNaN(+f)) return '';
  const opciones = f.getFullYear() === hoy.getFullYear()
    ? { day: 'numeric', month: 'short' }
    : { day: 'numeric', month: 'short', year: 'numeric' };
  return f.toLocaleDateString('es-CO', opciones).replace(/\./g, '').replace(/ de /g, ' ');
}
