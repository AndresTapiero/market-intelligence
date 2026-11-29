import { describe, it, expect, vi, afterEach } from 'vitest';
import { crearClienteDemo } from '../js/demo-client.js';
import { applyJournal } from '../js/portfolio-model.js';

const HOY = new Date(2026, 10, 28);
const U = 'demo-user';

afterEach(() => vi.unstubAllGlobals());

describe('cliente demo: no sale a la red', () => {
  it('ninguna operación llama a fetch', async () => {
    const f = vi.fn(() => { throw new Error('el modo demo no debe usar la red'); });
    vi.stubGlobal('fetch', f);
    const c = crearClienteDemo({ hoy: HOY });
    await c.auth.getSession();
    await c.from('inv_journal').select('*').eq('user_id', U);
    await c.from('inv_journal').insert([{ user_id: U, ticker: 'X', numero_acciones: 1 }]).select();
    await c.from('portfolio_cash').upsert({ user_id: U, amount: 5 }, { onConflict: 'user_id' });
    expect(f).not.toHaveBeenCalled();
  });

  it('las escrituras no se comparten entre clientes (se pierden al recargar)', async () => {
    const a = crearClienteDemo({ hoy: HOY });
    await a.from('inv_journal').delete().eq('user_id', U);
    const b = crearClienteDemo({ hoy: HOY });
    const { data } = await b.from('inv_journal').select('id').eq('user_id', U);
    expect(data.length).toBeGreaterThan(0);
  });
});

describe('cliente demo: la API que usa la app', () => {
  const c = () => crearClienteDemo({ hoy: HOY });

  it('select + eq + is + order, como la bitácora de compras', async () => {
    const { data, error } = await c().from('inv_journal')
      .select('id, ticker, fecha').eq('user_id', U).is('fecha_venta', null).order('fecha', { ascending: false });
    expect(error).toBeNull();
    expect(data.length).toBeGreaterThan(5);
    expect(data.every(f => f.fecha_venta === undefined)).toBe(true);
    const fechas = data.map(f => f.fecha);
    expect(fechas).toEqual([...fechas].sort().reverse());
    expect(data.some(f => /^[0-9a-f-]{36}$/.test(f.id))).toBe(true);    // ids UUID
  });

  it('limit(1) trae el reporte más reciente', async () => {
    const { data } = await c().from('portfolio_history').select('*').eq('user_id', U)
      .order('report_date', { ascending: false }).limit(1);
    expect(data).toHaveLength(1);
    const { data: todos } = await c().from('portfolio_history').select('report_date').eq('user_id', U);
    expect(data[0].report_date).toBe(todos.map(r => r.report_date).sort().at(-1));
  });

  it('maybeSingle da null si no hay fila; single da el error PGRST116', async () => {
    const cli = c();
    expect((await cli.from('portfolio_cash').select('amount').eq('user_id', 'otro').maybeSingle()).data).toBeNull();
    const r = await cli.from('portfolio_cash').select('amount').eq('user_id', 'otro').single();
    expect(r.error.code).toBe('PGRST116');
  });

  it('insert().select() devuelve la fila con id; sin select() no devuelve datos', async () => {
    const cli = c();
    const conSelect = await cli.from('inv_journal').insert([{ user_id: U, ticker: 'QQQ', numero_acciones: 1 }]).select();
    expect(conSelect.data[0].id).toBeTruthy();
    const sin = await cli.from('inv_journal').insert([{ user_id: U, ticker: 'QQQ', numero_acciones: 2 }]);
    expect(sin.data).toBeNull();
  });

  it('update().eq().eq().select() modifica solo la fila pedida (con id UUID)', async () => {
    const cli = c();
    const { data: antes } = await cli.from('inv_journal').select('id').eq('user_id', U).is('fecha_venta', null);
    const id = antes[0].id;
    const { data } = await cli.from('inv_journal').update({ numero_acciones: 9 }).eq('id', id).eq('user_id', U).select();
    expect(data).toHaveLength(1);
    expect(data[0].numero_acciones).toBe(9);
    const { data: otras } = await cli.from('inv_journal').select('numero_acciones').eq('user_id', U);
    expect(otras.filter(f => f.numero_acciones === 9)).toHaveLength(1);
  });

  it('update sin coincidencias devuelve lista vacía, como Supabase sin política UPDATE', async () => {
    const { data } = await c().from('inv_journal').update({ numero_acciones: 1 }).eq('id', 'no-existe').select();
    expect(data).toEqual([]);
  });

  it('upsert por onConflict reescribe en vez de duplicar', async () => {
    const cli = c();
    await cli.from('portfolio_cash').upsert({ user_id: U, amount: 777 }, { onConflict: 'user_id' });
    const { data } = await cli.from('portfolio_cash').select('amount').eq('user_id', U);
    expect(data).toEqual([{ amount: 777 }]);
  });

  it('delete().eq() borra solo esa fila', async () => {
    const cli = c();
    const { data: antes } = await cli.from('inv_journal').select('id').eq('user_id', U);
    await cli.from('inv_journal').delete().eq('id', antes[0].id).eq('user_id', U);
    const { data: despues } = await cli.from('inv_journal').select('id').eq('user_id', U);
    expect(despues).toHaveLength(antes.length - 1);
  });
});

describe('datos de ejemplo', () => {
  it('incluyen los casos que hay que poder ver', async () => {
    const cli = crearClienteDemo({ hoy: HOY });
    const { data } = await cli.from('inv_journal').select('*').eq('user_id', U);
    const mal = data.find(f => f.ticker === 'BTC' && f.precio_entrada < 100);
    expect(mal).toBeTruthy();                                   // precio mal escrito
    expect(data.some(f => f.fecha_venta)).toBe(true);           // una venta
    expect(data.filter(f => !f.fecha_venta).every(f => f.id.length === 36)).toBe(true);
  });

  it('el journal sobre el baseline da posiciones coherentes', async () => {
    const cli = crearClienteDemo({ hoy: HOY });
    const { data: base } = await cli.from('portfolio_baseline').select('*').eq('user_id', U);
    const { data: j } = await cli.from('inv_journal').select('*').eq('user_id', U);
    const holdings = Object.fromEntries(base.map(b => [b.ticker, { qty: b.qty, costAvg: b.cost_avg, type: b.type }]));
    const r = applyJournal(holdings, j);
    expect(r.nvda.qty).toBeCloseTo(1.10855, 5);
    expect(r.meta.qty).toBeCloseTo(0.2807, 4);
    expect(r.tsla).toBeUndefined();
  });
});
