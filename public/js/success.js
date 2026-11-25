/**
 * UMANARAYNI AYURVEDA — ORDER SUCCESS CONTROLLER
 * Full CSP-compliant external script.
 */

function escapeHtml(str) {
      if (!str) return '';
      return String(str).replace(/[&<>"']/g, m => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      })[m]);
    }

    document.addEventListener('DOMContentLoaded', () => {
      // 1. Clear cart upon confirmed payment
      localStorage.removeItem('umanarayani_cart');

      // 2. Extract Order ID & signed access token from URL query parameters or sessionStorage
      const urlParams = new URLSearchParams(window.location.search);
      const orderId = urlParams.get('orderId') || urlParams.get('txnId') || '';
      const method = urlParams.get('method') || '';
      let orderToken = urlParams.get('t') || urlParams.get('token') || '';
      if (orderId && orderToken) {
        try { sessionStorage.setItem(`order_token_${orderId}`, orderToken); } catch (_) {}
      } else if (orderId) {
        try { orderToken = sessionStorage.getItem(`order_token_${orderId}`) || ''; } catch (_) {}
      }

      if (method === 'upi_qr') {
        const badgeEl = document.getElementById('paymentMethodBadge');
        const headingEl = document.getElementById('successHeading');
        const subEl = document.getElementById('successSubtext');
        if (badgeEl) badgeEl.innerHTML = `<i class="fa-solid fa-qrcode"></i> UPI QR Reference Submitted — Pending Verification`;
        if (headingEl) headingEl.textContent = 'Order Received!';
        if (subEl) subEl.textContent = 'Namaste! 🙏 Your UPI UTR reference has been recorded and is queued for account verification before dispatch.';
      }

      const orderIdEl = document.getElementById('orderIdText');
      if (orderIdEl) {
        orderIdEl.textContent = orderId || ('CONFIRMED-' + Date.now());
      }

      // 3. Fetch order details to display confirmed delivery address (authenticated owner or signed token)
      if (orderId) {
        const headers = {};
        if (orderToken) headers['x-order-token'] = orderToken;
        fetch(`/api/orders/${encodeURIComponent(orderId)}`, { credentials: 'include', headers })
          .then(res => res.ok ? res.json() : null)
          .then(data => {
            if (data && data.order) {
              const o = data.order;
              const destCard = document.getElementById('deliveryDestinationCard');
              const destBody = document.getElementById('deliveryDestinationBody');
              if (destCard && destBody) {
                const addr = o.shipping_address_json || {};
                const name = addr.fullName || o.customerName || 'Customer';
                const phone = addr.phone || o.customerPhone || '';
                const line1 = addr.addressLine1 || o.shippingAddress || '';
                const line2 = addr.addressLine2 ? `, ${addr.addressLine2}` : '';
                const landmark = addr.landmark ? ` (Near ${addr.landmark})` : '';
                const cityState = (addr.city && addr.state)
                  ? `${addr.city}, ${addr.state} - ${addr.pincode}`
                  : (o.shippingAddress || '');

                destBody.innerHTML = `
                  <strong>${escapeHtml(name)}</strong> ${phone ? `&bull; +91 ${escapeHtml(phone)}` : ''}<br>
                  ${escapeHtml(line1)}${escapeHtml(line2)}${escapeHtml(landmark)}<br>
                  ${escapeHtml(cityState)}
                `;
                destCard.style.display = 'block';
              }
            }
          })
          .catch(() => {});
      }

      // 4. Configure WhatsApp notification button
      const waBtn = document.getElementById('btnWhatsAppConfirm');
      if (waBtn) {
        const msg = encodeURIComponent(`Hello Umanarayni! I have completed my order payment. Transaction ID: ${orderId || 'Order'}. Please share updates on dispatch.`);
        waBtn.href = `https://wa.me/918641033514?text=${msg}`;
      }
    });