/**
 * UIManager.js
 * Responsabilidad única: gestionar UI (modales, botones, estado)
 */

import { hoyLocal } from './dates.js';
import { abrirCompra } from './buy-modal.js';

export class UIManager {
  constructor(authService) {
    this.authService = authService;
    this.sellQuantityType = 'partial';
  }

  /**
   * Actualiza el estado de autenticación en la UI
   */
  updateAuthStatus() {
    const statusEl = document.getElementById('authStatus');
    if (!statusEl) return;

    // En celular #authStatus va oculto: el menú ⋯ lleva el correo y "Cerrar sesión".
    const menuEstado = document.getElementById('authStatusMenu');
    const menuLogout = document.getElementById('menuLogout');

    if (this.authService.isAuthenticated()) {
      const user = this.authService.getCurrentUser();
      statusEl.textContent = `👤 ${user.email}`;
      statusEl.style.cursor = 'pointer';
      statusEl.onclick = () => this.logout();
      if (menuEstado) menuEstado.textContent = user.email;
      if (menuLogout) menuLogout.hidden = false;
    } else {
      statusEl.textContent = '⚠️ No autenticado';
      if (menuEstado) menuEstado.textContent = 'No autenticado';
      if (menuLogout) menuLogout.hidden = true;
    }
  }

  /**
   * Logout desde UI
   */
  async logout() {
    await this.authService.logout();
    location.reload();
  }

  /**
   * Abre modal de compra
   */
  openBuyModal() {
    abrirCompra();
  }

  /**
   * Cierra modal de compra
   */
  closeBuyModal() {
    const modal = document.getElementById('buyModalOverlay');
    if (modal) modal.classList.remove('show');
  }

  /**
   * Abre modal de venta
   */
  openSellModal() {
    const modal = document.getElementById('sellModalOverlay');
    if (!modal) return;

    document.getElementById('sellAssetSelect').value = '';
    document.getElementById('sellQty').value = '';
    document.getElementById('sellPrice').value = '';
    document.getElementById('sellCostAvg').value = '';
    document.getElementById('sellCommission').value = '';
    document.getElementById('sellReason').value = 'Toma de ganancias';
    document.getElementById('sellObservations').value = '';
    document.getElementById('sellPreview').style.display = 'none';
    document.getElementById('sellQtyHint').textContent = '';
    const today = hoyLocal();
    const sellDateEl = document.getElementById('sellDate');
    if (sellDateEl) { sellDateEl.value = today; sellDateEl.max = today; }
    modal.classList.add('show');
  }

  /**
   * Cierra modal de venta
   */
  closeSellModal() {
    const modal = document.getElementById('sellModalOverlay');
    if (modal) modal.classList.remove('show');
  }

  /**
   * Muestra indicador de carga en botón
   */
  setButtonLoading(selector, isLoading, texto = '⏳ Registrando...') {
    const btn = document.querySelector(selector);
    if (!btn) return;

    if (isLoading) {
      btn.dataset.originalText = btn.textContent;
      btn.textContent = texto;
      btn.disabled = true;
    } else {
      btn.textContent = btn.dataset.originalText || 'Registrar';
      btn.disabled = false;
    }
  }

  /**
   * Muestra éxito en botón
   */
  setButtonSuccess(selector) {
    const btn = document.querySelector(selector);
    if (!btn) return;

    btn.textContent = '✅ Registrado';
    setTimeout(() => {
      btn.textContent = btn.dataset.originalText || 'Registrar';
      btn.disabled = false;
    }, 1500);
  }

  /**
   * Muestra error
   */
  showError(message) {
    // La app ya tiene toasts; alert() bloquea el hilo y rompe la estetica en movil.
    if (typeof window.showToast === 'function') window.showToast(null, '❌ ' + message);
    else console.error(message);
  }
}
