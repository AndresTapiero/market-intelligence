/**
 * TransactionService.js
 * Responsabilidad única: registrar compras y ventas en Supabase
 */

import { TABLES } from './config.js';
import { hoyLocal } from './dates.js';

const CATEGORIAS_VALIDAS = ['core', 'satelite', 'legado'];
const safeCategoria = c => CATEGORIAS_VALIDAS.includes(c) ? c : 'satelite';

export class TransactionService {
  constructor(supabaseClient, authService) {
    this.supabase = supabaseClient;
    this.authService = authService;
  }

  /**
   * Registra una compra
   */
  async recordBuy(ticker, quantity, price, fundamento = null, date = null, targetPrice = null, assetType = 'crypto', commission = 0) {
    const user = this.authService.getCurrentUser();
    if (!user) throw new Error('No autenticado');

    const categoria = safeCategoria(assetType === 'stock' || assetType === 'etf' ? 'core' : 'satelite');
    const tipo = ['stock', 'etf', 'crypto'].includes(assetType) ? assetType : 'crypto';
    const totalCost = quantity * price + commission;
    const effectivePrice = totalCost / quantity;

    const entry = {
      user_id: user.id,
      fecha: date || hoyLocal(),
      ticker: ticker.toUpperCase(),
      categoria,
      tipo,
      inversion_monto: totalCost,
      numero_acciones: quantity,
      precio_entrada: effectivePrice,
      comision: commission > 0 ? commission : null,
      tesis_inversion: fundamento || null,
      precio_objetivo: targetPrice || null
    };

    try {
      const { data, error } = await this.supabase
        .from(TABLES.JOURNAL)
        .insert([entry])
        .select();

      if (error) throw error;

      console.log('✅ Compra registrada:', data);
      return { success: true, data: data[0] };
    } catch (err) {
      console.warn('⚠️ Error registrando compra:', err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * Corrige una compra ya registrada. Requiere una política UPDATE en
   * inv_journal; sin ella Supabase no da error, simplemente no actualiza
   * ninguna fila, así que se comprueba que volvió el registro:
   *   CREATE POLICY "own journal update" ON inv_journal
   *     FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
   */
  async updateBuy(id, fields) {
    const user = this.authService.getCurrentUser();
    if (!user) throw new Error('No autenticado');

    try {
      const { data, error } = await this.supabase
        .from(TABLES.JOURNAL)
        .update(fields)
        .eq('id', id)
        .eq('user_id', user.id)
        .select();

      if (error) throw error;
      if (!data?.length) {
        throw new Error('No se guardó el cambio: falta el permiso UPDATE de inv_journal en Supabase.');
      }
      return { success: true, data: data[0] };
    } catch (err) {
      console.warn('⚠️ Error editando compra:', err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * Registra una venta
   */
  async recordSale(ticker, quantity, price, reason = 'Otro', observations = null, date = null, commission = 0, costAvg = 0, pnlPct = null) {
    const user = this.authService.getCurrentUser();
    if (!user) throw new Error('No autenticado');

    const montoBruto = quantity * price;
    const montoNeto = montoBruto - commission;

    const entry = {
      user_id: user.id,
      fecha: date || hoyLocal(),
      ticker: ticker.toUpperCase(),
      categoria: safeCategoria('satelite'),
      inversion_monto: montoBruto,
      numero_acciones: quantity,
      precio_entrada: costAvg || 0,
      precio_salida: price,
      ganancia_perdida_pct: pnlPct !== null ? parseFloat(pnlPct.toFixed(2)) : null,
      fecha_venta: date || hoyLocal(),
      razon_venta: reason || null,
      comision: commission > 0 ? commission : null,
      monto_neto: montoNeto,
      tesis_inversion: observations || null
    };

    try {
      const { data, error } = await this.supabase
        .from(TABLES.JOURNAL)
        .insert([entry])
        .select();

      if (error) throw error;

      console.log('✅ Venta registrada:', data);
      return { success: true, data: data[0] };
    } catch (err) {
      console.warn('⚠️ Error registrando venta:', err.message);
      return { success: false, error: err.message };
    }
  }
}
