/**
 * UMANARAYNI AYURVEDA — ORDER RESULT & POLLING CONTROLLER
 * Supports 4 primary UI states (Success, Pending, Failed, Cancelled) plus Refund Review
 * using `orderResultToken` (?t=) without requiring login cookies.
 * Strict CSP compliant (zero inline scripts or inline handlers).
 */

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[m]);
}

function formatInr(amount) {
  const num = Number(amount || 0);
  return `₹${Number.isInteger(num) ? num : num.toFixed(2)}`;
}

document.addEventListener('DOMContentLoaded', () => {
  const MAX_POLL_DURATION_MS = 60000;
  const POLL_INTERVAL_MS = 4000;

  const urlParams = new URLSearchParams(window.location.search);
  const orderId = (urlParams.get('orderId') || urlParams.get('txnId') || '').trim();
  const method = (urlParams.get('method') || '').trim().toLowerCase();
  const initialPaymentState = (urlParams.get('paymentState') || '').trim().toLowerCase();

  let orderToken = (urlParams.get('t') || urlParams.get('token') || '').trim();
  if (orderId && orderToken) {
    try {
      sessionStorage.setItem(`order_token_${orderId}`, orderToken);
    } catch (_) {}
  } else if (orderId) {
    try {
      orderToken = sessionStorage.getItem(`order_token_${orderId}`) || '';
    } catch (_) {}
  }

  const iconWrapEl = document.getElementById('resultIconWrap');
  const iconEl = document.getElementById('resultIcon');
  const badgeEl = document.getElementById('paymentMethodBadge');
  const headingEl = document.getElementById('successHeading');
  const subEl = document.getElementById('successSubtext');
  const orderIdEl = document.getElementById('orderIdText');
  const gatewayTxnLineEl = document.getElementById('gatewayTxnLine');

  const pendingBoxEl = document.getElementById('pendingNoticeBox');
  const pendingPollStatusEl = document.getElementById('pendingPollStatus');
  const refreshBtnEl = document.getElementById('btnRefreshStatus');

  const failedBoxEl = document.getElementById('failedNoticeBox');
  const refundBoxEl = document.getElementById('refundNoticeBox');
  const emailConfirmEl = document.getElementById('emailConfirmNotice');

  const summaryCardEl = document.getElementById('orderSummaryCard');
  const summaryBodyEl = document.getElementById('orderSummaryBody');
  const destCardEl = document.getElementById('deliveryDestinationCard');
  const destBodyEl = document.getElementById('deliveryDestinationBody');
  const perksCardEl = document.getElementById('perksCard');

  const primaryCtaBtnEl = document.getElementById('primaryCtaBtn');
  const cartRetryBtnEl = document.getElementById('cartRetryBtn');
  const waBtnEl = document.getElementById('btnWhatsAppConfirm');
  const waLabelEl = document.getElementById('whatsappBtnLabel');

  if (orderIdEl) {
    orderIdEl.textContent = orderId || 'Unavailable';
  }

  let pollTimerId = null;
  let pollStartMs = Date.now();
  let isFetching = false;

  function stopPolling() {
    if (pollTimerId) {
      clearInterval(pollTimerId);
      pollTimerId = null;
    }
  }

  function resetStateClasses() {
    if (iconWrapEl) {
      iconWrapEl.classList.remove('state-pending', 'state-failed', 'state-cancelled', 'state-refund');
    }
    if (badgeEl) {
      badgeEl.classList.remove('state-pending', 'state-failed', 'state-cancelled', 'state-refund');
    }
    if (pendingBoxEl) pendingBoxEl.style.display = 'none';
    if (failedBoxEl) failedBoxEl.style.display = 'none';
    if (refundBoxEl) refundBoxEl.style.display = 'none';
    if (emailConfirmEl) emailConfirmEl.style.display = 'none';
    if (perksCardEl) perksCardEl.style.display = 'none';
    if (cartRetryBtnEl) cartRetryBtnEl.style.display = 'none';
    if (primaryCtaBtnEl) primaryCtaBtnEl.style.display = 'inline-flex';
  }

  function configureWhatsApp(stateKey) {
    if (!waBtnEl) return;
    let message = `Hello Umanarayni! I need an update on Order ${orderId || ''}.`;
    if (stateKey === 'success') {
      message = `Hello Umanarayni! I have completed my order payment. Order ID: ${orderId || ''}. Please share dispatch updates.`;
      if (waLabelEl) waLabelEl.textContent = 'Track on WhatsApp';
    } else if (stateKey === 'pending') {
      message = `Hello Umanarayni! My payment is showing verification in progress for Order ID: ${orderId || ''}. Please confirm once settled.`;
      if (waLabelEl) waLabelEl.textContent = 'Ask on WhatsApp';
    } else if (stateKey === 'refund_required') {
      message = `Hello Umanarayni! My payment for Order ID: ${orderId || ''} is marked for refund/review. Please assist.`;
      if (waLabelEl) waLabelEl.textContent = 'Support on WhatsApp';
    } else {
      message = `Hello Umanarayni! My online payment did not complete for Order ID: ${orderId || ''}. I would like help completing my order.`;
      if (waLabelEl) waLabelEl.textContent = 'Order via WhatsApp';
    }
    waBtnEl.href = `https://wa.me/918641033514?text=${encodeURIComponent(message)}`;
  }

  function renderOrderDetails(order) {
    if (!order) return;

    if (gatewayTxnLineEl) {
      const refId = order.transactionId || order.gatewayOrderId || '';
      if (refId) {
        gatewayTxnLineEl.textContent = `Gateway Reference: ${refId}`;
        gatewayTxnLineEl.style.display = 'block';
      }
    }

    if (summaryCardEl && summaryBodyEl && Array.isArray(order.items) && order.items.length > 0) {
      const rowsHtml = order.items.map((item) => {
        const qty = Number(item.quantity || 1);
        const unitPrice = Number(item.price || 0);
        const lineTotal = item.itemTotal !== undefined ? Number(item.itemTotal) : (unitPrice * qty);
        return `
          <tr>
            <td style="text-align:left;">
              <strong>${escapeHtml(item.name || item.id)}</strong>
              ${item.volume ? `<span style="color:#718096; font-size:0.8rem;"> (${escapeHtml(item.volume)})</span>` : ''}
            </td>
            <td style="text-align:center;">${qty}</td>
            <td style="text-align:right; font-weight:600;">${escapeHtml(formatInr(lineTotal))}</td>
          </tr>
        `;
      }).join('');

      summaryBodyEl.innerHTML = `
        <table class="order-items-table">
          <thead>
            <tr>
              <th style="text-align:left;">Formulation</th>
              <th style="text-align:center;">Qty</th>
              <th style="text-align:right;">Total</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="totals-summary">
          <div class="totals-row"><span>Subtotal</span><span>${escapeHtml(formatInr(order.subtotal))}</span></div>
          ${Number(order.discount) > 0 ? `<div class="totals-row" style="color:#007600;"><span>Discount</span><span>-${escapeHtml(formatInr(order.discount))}</span></div>` : ''}
          <div class="totals-row"><span>Shipping</span><span>${Number(order.shippingFee) > 0 ? escapeHtml(formatInr(order.shippingFee)) : 'FREE'}</span></div>
          <div class="totals-row grand-total"><span>Total Payable</span><span>${escapeHtml(formatInr(order.total))}</span></div>
        </div>
      `;
      summaryCardEl.style.display = 'block';
    }

    if (destCardEl && destBodyEl) {
      const addr = order.shipping_address_json || {};
      const name = addr.fullName || order.customerName || 'Patron';
      const phone = addr.phone || order.customerPhone || '';
      const line1 = addr.addressLine1 || order.shippingAddress || '';
      const line2 = addr.addressLine2 ? `, ${addr.addressLine2}` : '';
      const landmark = addr.landmark ? ` (Near ${addr.landmark})` : '';
      const cityState = (addr.city && addr.state)
        ? `${addr.city}, ${addr.state} - ${addr.pincode || ''}`
        : '';

      if (line1 || cityState) {
        destBodyEl.innerHTML = `
          <strong>${escapeHtml(name)}</strong> ${phone ? `&bull; +91 ${escapeHtml(phone)}` : ''}<br>
          ${escapeHtml(line1)}${escapeHtml(line2)}${escapeHtml(landmark)}
          ${cityState ? `<br>${escapeHtml(cityState)}` : ''}
        `;
        destCardEl.style.display = 'block';
      }
    }
  }

  function renderUiState(stateKey, order = null) {
    resetStateClasses();

    if (stateKey === 'success') {
      stopPolling();
      try {
        localStorage.removeItem('umanarayani_cart');
      } catch (_) {}

      document.title = 'Order Confirmed — UMANARAYNI AYURVEDA';
      if (iconEl) iconEl.className = 'fa-solid fa-check';
      if (badgeEl) {
        badgeEl.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i> ${escapeHtml(order?.paymentMethod === 'UPI_QR' ? 'Payment Verified (UPI QR)' : 'Payment Confirmed via PhonePe')}`;
      }
      if (headingEl) headingEl.textContent = 'Order Confirmed!';
      if (subEl) {
        subEl.textContent = 'Namaste! Your payment has been securely verified. Our Vaidyas are preparing your authentic Ayurvedic formulations.';
      }
      if (emailConfirmEl) emailConfirmEl.style.display = 'block';
      if (perksCardEl) perksCardEl.style.display = 'block';
      configureWhatsApp('success');
      return;
    }

    if (stateKey === 'upi_awaiting') {
      stopPolling();
      try {
        localStorage.removeItem('umanarayani_cart');
      } catch (_) {}

      document.title = 'Order Received — UMANARAYNI AYURVEDA';
      if (iconEl) iconEl.className = 'fa-solid fa-qrcode';
      if (badgeEl) badgeEl.innerHTML = '<i class="fa-solid fa-qrcode"></i> UPI QR Reference Submitted';
      if (headingEl) headingEl.textContent = 'Order Received!';
      if (subEl) {
        subEl.textContent = 'Namaste! Your UPI UTR reference has been recorded and is queued for verification before dispatch.';
      }
      if (perksCardEl) perksCardEl.style.display = 'block';
      configureWhatsApp('success');
      return;
    }

    if (stateKey === 'refund_required') {
      stopPolling();
      document.title = 'Payment Review & Refund — UMANARAYNI AYURVEDA';
      if (iconWrapEl) iconWrapEl.classList.add('state-refund');
      if (iconEl) iconEl.className = 'fa-solid fa-rotate-left';
      if (badgeEl) {
        badgeEl.classList.add('state-refund');
        badgeEl.innerHTML = '<i class="fa-solid fa-shield-halved"></i> Refund / Manual Review Initiated';
      }
      if (headingEl) headingEl.textContent = 'Payment Flagged for Refund Review';
      if (subEl) {
        subEl.textContent = 'We received your payment signal after the reservation window closed or detected a verification mismatch. Our team is reviewing this for immediate resolution/refund.';
      }
      if (refundBoxEl) refundBoxEl.style.display = 'block';
      configureWhatsApp('refund_required');
      return;
    }

    if (stateKey === 'failed') {
      stopPolling();
      document.title = 'Payment Failed — UMANARAYNI AYURVEDA';
      if (iconWrapEl) iconWrapEl.classList.add('state-failed');
      if (iconEl) iconEl.className = 'fa-solid fa-circle-xmark';
      if (badgeEl) {
        badgeEl.classList.add('state-failed');
        badgeEl.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i> Payment Could Not Be Completed';
      }
      if (headingEl) headingEl.textContent = 'Payment Failed';
      if (subEl) {
        subEl.textContent = 'Your items are still safe in your herbal basket. You can retry checkout anytime or order directly via WhatsApp.';
      }
      if (failedBoxEl) failedBoxEl.style.display = 'block';
      if (primaryCtaBtnEl) primaryCtaBtnEl.style.display = 'none';
      if (cartRetryBtnEl) cartRetryBtnEl.style.display = 'inline-flex';
      configureWhatsApp('failed');
      return;
    }

    if (stateKey === 'cancelled') {
      stopPolling();
      document.title = 'Order Cancelled — UMANARAYNI AYURVEDA';
      if (iconWrapEl) iconWrapEl.classList.add('state-cancelled');
      if (iconEl) iconEl.className = 'fa-solid fa-ban';
      if (badgeEl) {
        badgeEl.classList.add('state-cancelled');
        badgeEl.innerHTML = '<i class="fa-solid fa-ban"></i> Payment Cancelled / Expired';
      }
      if (headingEl) headingEl.textContent = 'Order Cancelled';
      if (subEl) {
        subEl.textContent = 'This checkout session was cancelled or expired before completion. Any reserved stock has been released back to the catalog.';
      }
      if (primaryCtaBtnEl) primaryCtaBtnEl.style.display = 'none';
      if (cartRetryBtnEl) cartRetryBtnEl.style.display = 'inline-flex';
      configureWhatsApp('cancelled');
      return;
    }

    // Default / Pending state
    document.title = 'Verifying Payment — UMANARAYNI AYURVEDA';
    if (iconWrapEl) iconWrapEl.classList.add('state-pending');
    if (iconEl) iconEl.className = 'fa-solid fa-hourglass-half';
    if (badgeEl) {
      badgeEl.classList.add('state-pending');
      badgeEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Payment Verification in Progress';
    }
    if (headingEl) headingEl.textContent = 'Payment Verification in Progress';
    if (subEl) {
      subEl.textContent = 'We are awaiting final confirmation from PhonePe. Your basket stays safe and you will receive email confirmation as soon as verification completes.';
    }
    if (pendingBoxEl) pendingBoxEl.style.display = 'block';
    configureWhatsApp('pending');
  }

  function mapOrderToUiState(order) {
    if (!order) return null;
    if (order.paymentStatus === 'Paid') return 'success';
    if (
      order.paymentStatus === 'Refund Pending' ||
      order.paymentStatus === 'Refund Required' ||
      order.paymentStatus === 'Refunded' ||
      order.refundStatus === 'Required'
    ) {
      return 'refund_required';
    }
    if (order.paymentStatus === 'Awaiting_Verification') return 'upi_awaiting';
    if (order.paymentStatus === 'Failed') return 'failed';
    if (order.paymentStatus === 'Expired' || order.paymentStatus === 'Cancelled' || order.orderStatus === 'Cancelled') {
      return 'cancelled';
    }
    return 'pending';
  }

  async function fetchOrderStatus({ isManualRefresh = false } = {}) {
    if (!orderId || isFetching) return;
    isFetching = true;
    if (refreshBtnEl && isManualRefresh) {
      refreshBtnEl.disabled = true;
      refreshBtnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Checking...';
    }

    try {
      const headers = {};
      if (orderToken) headers['x-order-token'] = orderToken;
      const queryQs = orderToken ? `?t=${encodeURIComponent(orderToken)}` : '';
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}${queryQs}`, {
        credentials: 'include',
        headers
      });

      if (!res.ok) {
        if (isManualRefresh && pendingPollStatusEl) {
          pendingPollStatusEl.textContent = 'Still awaiting gateway update. Please check again shortly or contact WhatsApp support.';
        }
        return;
      }

      const data = await res.json();
      if (data && data.order) {
        renderOrderDetails(data.order);
        const mappedState = mapOrderToUiState(data.order);
        if (mappedState) {
          renderUiState(mappedState, data.order);
          if (mappedState === 'pending') {
            startPendingPolling();
          }
        }
      }
    } catch (_) {
      if (pendingPollStatusEl) {
        pendingPollStatusEl.textContent = 'Temporary network interruption while checking status. Retrying shortly...';
      }
    } finally {
      isFetching = false;
      if (refreshBtnEl) {
        refreshBtnEl.disabled = false;
        refreshBtnEl.innerHTML = '<i class="fa-solid fa-rotate"></i> Refresh Status Now';
      }
    }
  }

  function startPendingPolling() {
    if (pollTimerId || !orderId) return;
    pollStartMs = Date.now();

    pollTimerId = setInterval(() => {
      const elapsed = Date.now() - pollStartMs;
      if (elapsed >= MAX_POLL_DURATION_MS) {
        stopPolling();
        if (pendingPollStatusEl) {
          pendingPollStatusEl.textContent = 'Automatic checks paused after 60s. Our background reconciler will continue checking; click "Refresh Status Now" anytime.';
        }
        return;
      }
      const remainingSec = Math.max(0, Math.ceil((MAX_POLL_DURATION_MS - elapsed) / 1000));
      if (pendingPollStatusEl) {
        pendingPollStatusEl.textContent = `Checking payment status automatically (${remainingSec}s remaining in this window)...`;
      }
      fetchOrderStatus();
    }, POLL_INTERVAL_MS);
  }

  if (refreshBtnEl) {
    refreshBtnEl.addEventListener('click', () => {
      pollStartMs = Date.now();
      fetchOrderStatus({ isManualRefresh: true });
    });
  }

  // Initial UI presentation before / alongside server status fetch
  if (method === 'upi_qr') {
    renderUiState('upi_awaiting');
  } else if (['success', 'pending', 'failed', 'cancelled', 'refund_required'].includes(initialPaymentState)) {
    renderUiState(initialPaymentState);
    if (initialPaymentState === 'pending') {
      startPendingPolling();
    }
  } else if (!orderId) {
    renderUiState('failed');
  } else {
    renderUiState('pending');
  }

  if (orderId) {
    fetchOrderStatus();
  }
  configureWhatsApp(initialPaymentState || (method === 'upi_qr' ? 'success' : 'pending'));
});
