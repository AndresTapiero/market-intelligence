/**
 * demo-client.js
 * Cliente "Supabase" en memoria para el modo demo (?demo=1).
 *
 * Implementa SOLO lo que la app usa: from(tabla) con select / insert / update /
 * delete / upsert, filtros eq / is, order, limit, single y maybeSingle, y
 * auth.getSession / signInWithPassword / signOut. No hace ninguna petición de
 * red: las escrituras viven en memoria y se pierden al recargar.
 *
 * Existe porque la app solo se podía probar con una sesión real. Varias
 * regresiones (Fase 7, el botón de editar con ids UUID) se escaparon por eso.
 * Con esto se puede abrir la app completa, con datos de ejemplo, sin
 * credenciales y sin riesgo de tocar datos reales: el cliente real ni siquiera
 * se crea cuando el modo demo está activo.
 */

import { crearDatosDemo, USUARIO_DEMO } from './demo-data.js';

const mismo = (a, b) => String(a) === String(b);
const clonar = x => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const nuevoId = () =>
  (globalThis.crypto?.randomUUID?.() ??
   'demo-' + Math.random().toString(36).slice(2, 10) + '-' + Date.now().toString(36));

class Consulta {
  constructor(db, tabla) {
    this.db = db;
    this.tabla = tabla;
    this.op = 'select';
    this.filtros = [];
    this.orden = null;
    this.maximo = null;
    this.forma = null;          // 'single' | 'maybe'
    this.payload = null;
    this.opciones = {};
    this.devuelveFilas = false; // insert/update/delete + .select()
    this.columnas = null;       // null = todas ('*')
  }

  select(columnas = '*') {
    if (this.op !== 'select') this.devuelveFilas = true;
    // Como PostgREST: solo vuelven las columnas pedidas. Un doble que devuelve
    // la fila entera esconde los errores de "pedí una columna que no uso".
    const lista = String(columnas).split(',').map(c => c.trim()).filter(Boolean);
    this.columnas = lista.length === 0 || lista.includes('*') ? null : lista;
    return this;
  }
  insert(filas) { this.op = 'insert'; this.payload = Array.isArray(filas) ? filas : [filas]; return this; }
  update(campos) { this.op = 'update'; this.payload = campos; return this; }
  delete() { this.op = 'delete'; return this; }
  upsert(filas, opciones = {}) { this.op = 'upsert'; this.payload = Array.isArray(filas) ? filas : [filas]; this.opciones = opciones; return this; }
  eq(col, valor) { this.filtros.push(f => mismo(f[col], valor)); return this; }
  is(col, valor) { this.filtros.push(f => (valor === null ? f[col] == null : f[col] === valor)); return this; }
  order(col, { ascending = true } = {}) { this.orden = { col, ascending }; return this; }
  limit(n) { this.maximo = n; return this; }
  single() { this.forma = 'single'; return this; }
  maybeSingle() { this.forma = 'maybe'; return this; }

  _filas() { return (this.db[this.tabla] ??= []); }
  _coincide(fila) { return this.filtros.every(f => f(fila)); }

  _ejecutar() {
    const filas = this._filas();
    let resultado;

    switch (this.op) {
      case 'insert': {
        const nuevas = this.payload.map(f => ({ id: nuevoId(), ...clonar(f) }));
        filas.push(...nuevas);
        resultado = nuevas;
        break;
      }
      case 'upsert': {
        const claves = String(this.opciones.onConflict || 'id').split(',').map(c => c.trim());
        resultado = this.payload.map(f => {
          const existente = filas.find(x => claves.every(c => mismo(x[c], f[c])));
          if (existente) return Object.assign(existente, clonar(f));
          const nueva = { id: nuevoId(), ...clonar(f) };
          filas.push(nueva);
          return nueva;
        });
        break;
      }
      case 'update': {
        resultado = filas.filter(f => this._coincide(f));
        resultado.forEach(f => Object.assign(f, clonar(this.payload)));
        break;
      }
      case 'delete': {
        resultado = filas.filter(f => this._coincide(f));
        this.db[this.tabla] = filas.filter(f => !this._coincide(f));
        break;
      }
      default:
        resultado = filas.filter(f => this._coincide(f));
    }

    if (this.orden) {
      const { col, ascending } = this.orden;
      resultado = [...resultado].sort((a, b) => {
        const x = a[col], y = b[col];
        return (x > y ? 1 : x < y ? -1 : 0) * (ascending ? 1 : -1);
      });
    }
    if (this.maximo != null) resultado = resultado.slice(0, this.maximo);
    resultado = clonar(resultado);
    if (this.columnas) {
      resultado = resultado.map(f => Object.fromEntries(this.columnas.filter(c => c in f).map(c => [c, f[c]])));
    }

    const escritura = this.op !== 'select';
    if (escritura && !this.devuelveFilas) return { data: null, error: null };

    if (this.forma === 'single') {
      return resultado.length === 1
        ? { data: resultado[0], error: null }
        : { data: null, error: { code: 'PGRST116', message: 'The result contains ' + resultado.length + ' rows' } };
    }
    if (this.forma === 'maybe') return { data: resultado[0] ?? null, error: null };
    return { data: resultado, error: null };
  }

  then(resolver, rechazar) {
    try { return Promise.resolve(this._ejecutar()).then(resolver, rechazar); }
    catch (err) { return Promise.reject(err).then(resolver, rechazar); }
  }
}

/** Cliente falso. `hoy` permite fijar la fecha en las pruebas. */
export function crearClienteDemo({ hoy = new Date() } = {}) {
  const db = crearDatosDemo(hoy);
  const sesion = { user: { ...USUARIO_DEMO } };

  return {
    esDemo: true,
    from: tabla => new Consulta(db, tabla),
    auth: {
      getSession: async () => ({ data: { session: sesion }, error: null }),
      signInWithPassword: async () => ({ data: { user: sesion.user, session: sesion }, error: null }),
      signOut: async () => ({ error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    /** Para pruebas: estado actual de las tablas. */
    _db: db,
  };
}
