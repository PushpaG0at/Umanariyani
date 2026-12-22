/**
 * UMANARAYNI AYURVEDA — SHARED MOBILE NAVIGATION, CONFIG BANNER & IMAGE HELPERS
 * Strict CSP-compliant external module. Loaded with defer across storefront pages.
 */

(function () {
  'use strict';

  function getCartTotalCount() {
    try {
      const cart = JSON.parse(localStorage.getItem('umanarayani_cart') || '[]');
      if (!Array.isArray(cart)) return 0;
      return cart.reduce((sum, item) => sum + (Number(item.quantity ?? item.qty ?? 1) || 0), 0);
    } catch (_) {
      return 0;
    }
  }

  function escapeAttr(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  /**
   * Resolves a local image path in /images/* to WebP responsive <picture> markup
   * when one of our pre-generated static assets is used (skipping QR & uploads).
   */
  window.UM_IMG = {
    webpInfo(src) {
      const raw = String(src || '/images/hair-oil.jpg');
      const normalized = raw.startsWith('/') || raw.startsWith('http') ? raw : `/${raw}`;
      const cleanUrl = normalized.split('?')[0].split('#')[0];
      const m = cleanUrl.match(/^(\/(?:images|uploads)\/.+?)\.(jpe?g|png)$/i);
      const base = m ? m[1] : '';
      const isQr = Boolean(m && (/qr/i.test(base) || /-(400w|800w)$/i.test(base)));
      if (m && !isQr) {
        return {
          normalized,
          base,
          srcset: `${base}-400w.webp 400w, ${base}-800w.webp 800w`
        };
      }
      return { normalized, base: '', srcset: '' };
    },

    pictureHtml(src, alt, attrs = {}) {
      const info = this.webpInfo(src);
      const normalized = info.normalized;
      const cls = attrs.className ? ` class="${escapeAttr(attrs.className)}"` : '';
      const loading = attrs.loading ? ` loading="${escapeAttr(attrs.loading)}"` : '';
      const fetchPrio = attrs.fetchpriority ? ` fetchpriority="${escapeAttr(attrs.fetchpriority)}"` : '';
      const decoding = ` decoding="${escapeAttr(attrs.decoding || 'async')}"`;
      const width = attrs.width ? ` width="${Number(attrs.width)}"` : '';
      const height = attrs.height ? ` height="${Number(attrs.height)}"` : '';
      const sizes = attrs.sizes || '(max-width: 480px) 46vw, (max-width: 960px) 32vw, 320px';
      const idAttr = attrs.id ? ` id="${escapeAttr(attrs.id)}"` : '';

      if (info.srcset) {
        return `<picture data-webp-fallback="1"><source type="image/webp" srcset="${escapeAttr(info.srcset)}" sizes="${escapeAttr(sizes)}"><img${idAttr} src="${escapeAttr(normalized)}" alt="${escapeAttr(alt)}"${cls}${width}${height}${loading}${fetchPrio}${decoding}></picture>`;
      }
      return `<img${idAttr} src="${escapeAttr(normalized)}" alt="${escapeAttr(alt)}"${cls}${width}${height}${loading}${fetchPrio}${decoding}>`;
    }
  };

  async function syncAnnouncementFromConfig() {
    const els = document.querySelectorAll('.checkout-shipping-announcement');
    if (els.length === 0) return;
    try {
      const res = await fetch('/api/config');
      if (!res.ok) return;
      const cfg = await res.json();
      const threshold = Number(cfg?.freeShippingThreshold);
      if (Number.isFinite(threshold) && threshold > 0) {
        const msg = `Free Delivery Above ₹${threshold}`;
        els.forEach((el) => {
          el.textContent = msg;
        });
      }
    } catch (_) {}
  }

  function buildMobileDrawer() {
    if (document.getElementById('mobileNavDrawer')) return;

    const backdrop = document.createElement('div');
    backdrop.id = 'mobileNavBackdrop';
    backdrop.className = 'mobile-nav-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');

    const drawer = document.createElement('aside');
    drawer.id = 'mobileNavDrawer';
    drawer.className = 'mobile-nav-drawer';
    drawer.setAttribute('aria-label', 'Mobile Navigation');
    drawer.setAttribute('aria-hidden', 'true');

    const cartCount = getCartTotalCount();
    let userLabel = 'Account / Orders';
    try {
      const u = JSON.parse(localStorage.getItem('umanarayani_user') || 'null');
      if (u && u.name) userLabel = `${u.name.split(' ')[0]} • Track Orders`;
    } catch (_) {}

    drawer.innerHTML = `
      <div class="mobile-drawer-header">
        <div class="mobile-drawer-brand">
          <img src="/images/logo-center-400w.webp" alt="UMANARAYNI" width="34" height="34">
          <span class="mobile-drawer-title">UMANARAYNI</span>
        </div>
        <button type="button" class="mobile-drawer-close" id="mobileDrawerCloseBtn" aria-label="Close navigation menu">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
      <nav class="mobile-drawer-body">
        <form class="mobile-drawer-search" id="mobileDrawerSearchForm" role="search">
          <div class="search-bar-wrap">
            <span class="search-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            </span>
            <input type="search" id="drawerSearchInput" class="search-input" placeholder="Search products..." autocomplete="off" aria-label="Search Ayurvedic Products">
            <button type="button" id="drawerSearchClearBtn" class="search-clear-btn" title="Clear search" aria-label="Clear search">
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </div>
        </form>
        <a href="/index.html" class="mobile-drawer-link">
          <span class="mobile-drawer-link-left"><i class="fa-solid fa-house"></i> Home</span>
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </a>
        <a href="/index.html#productsSection" class="mobile-drawer-link">
          <span class="mobile-drawer-link-left"><i class="fa-solid fa-leaf"></i> Shop Formulations</span>
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </a>
        <a href="/cart.html" class="mobile-drawer-link">
          <span class="mobile-drawer-link-left"><i class="fa-solid fa-bag-shopping"></i> Cart &amp; Checkout</span>
          <span class="mobile-drawer-badge" id="mobileDrawerCartCount">${cartCount}</span>
        </a>
        <a href="/signin.html" class="mobile-drawer-link" id="mobileDrawerAccountLink">
          <span class="mobile-drawer-link-left"><i class="fa-regular fa-user"></i> ${escapeAttr(userLabel)}</span>
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </a>
        <a href="/contact.html" class="mobile-drawer-link">
          <span class="mobile-drawer-link-left"><i class="fa-solid fa-headset"></i> Contact Us</span>
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </a>
        <a href="/index.html#aiSanctuarySection" class="mobile-drawer-link" data-action="open-ai-sheet">
          <span class="mobile-drawer-link-left"><i class="fa-solid fa-wand-magic-sparkles"></i> Ask AI Vaidya</span>
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </a>

        <div class="mobile-drawer-section-label">Policies &amp; Support</div>
        <a href="/shipping.html" class="mobile-drawer-link">
          <span class="mobile-drawer-link-left"><i class="fa-solid fa-truck-fast"></i> Shipping Policy</span>
        </a>
        <a href="/refund.html" class="mobile-drawer-link">
          <span class="mobile-drawer-link-left"><i class="fa-solid fa-rotate-left"></i> Refund &amp; Cancellation</span>
        </a>
        <a href="/privacy.html" class="mobile-drawer-link">
          <span class="mobile-drawer-link-left"><i class="fa-solid fa-shield-halved"></i> Privacy Policy</span>
        </a>
        <a href="/terms.html" class="mobile-drawer-link">
          <span class="mobile-drawer-link-left"><i class="fa-solid fa-file-contract"></i> Terms &amp; Conditions</span>
        </a>
      </nav>
      <div class="mobile-drawer-footer">
        <a href="tel:+918641033514" class="mobile-drawer-helpline call">
          <i class="fa-solid fa-phone"></i> Call Helpline
        </a>
        <a href="https://wa.me/918641033514?text=Hello%20Umanarayni%2C%20I%20need%20help%20with%20an%20order." target="_blank" rel="noopener" class="mobile-drawer-helpline wa">
          <i class="fa-brands fa-whatsapp"></i> WhatsApp
        </a>
      </div>
    `;

    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);

    let lastTrigger = null;

    function openDrawer(triggerEl) {
      lastTrigger = triggerEl || null;
      const badge = document.getElementById('mobileDrawerCartCount');
      if (badge) badge.textContent = String(getCartTotalCount());
      drawer.classList.add('active');
      backdrop.classList.add('active');
      drawer.setAttribute('aria-hidden', 'false');
      backdrop.setAttribute('aria-hidden', 'false');
      if (triggerEl) triggerEl.setAttribute('aria-expanded', 'true');
      document.getElementById('mobileDrawerCloseBtn')?.focus();
    }

    function closeDrawer() {
      drawer.classList.remove('active');
      backdrop.classList.remove('active');
      drawer.setAttribute('aria-hidden', 'true');
      backdrop.setAttribute('aria-hidden', 'true');
      document.querySelectorAll('.mobile-menu-toggle').forEach((btn) => btn.setAttribute('aria-expanded', 'false'));
      if (lastTrigger && typeof lastTrigger.focus === 'function') lastTrigger.focus();
    }

    document.addEventListener('click', (e) => {
      const toggle = e.target.closest('.mobile-menu-toggle');
      if (toggle) {
        e.preventDefault();
        if (drawer.classList.contains('active')) closeDrawer();
        else openDrawer(toggle);
        return;
      }
      if (e.target === backdrop || e.target.closest('#mobileDrawerCloseBtn')) {
        closeDrawer();
        return;
      }
      const anchor = e.target.closest('.policy-toc-links a[href^="#"]');
      if (anchor) {
        const targetEl = document.querySelector(anchor.getAttribute('href'));
        if (targetEl && targetEl.tagName === 'DETAILS') {
          targetEl.open = true;
        }
      }
      if (e.target.closest('#mobileNavDrawer a')) {
        const link = e.target.closest('#mobileNavDrawer a');
        closeDrawer();
        if (link && link.getAttribute('data-action') === 'open-ai-sheet' && typeof window.openAiFloatingSheet === 'function') {
          e.preventDefault();
          window.openAiFloatingSheet();
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && drawer.classList.contains('active')) {
        closeDrawer();
      }
    });

    const drawerSearchForm = document.getElementById('mobileDrawerSearchForm');
    const drawerSearchInput = document.getElementById('drawerSearchInput');
    const drawerSearchClearBtn = document.getElementById('drawerSearchClearBtn');
    if (drawerSearchInput) {
      drawerSearchInput.addEventListener('input', () => {
        if (drawerSearchClearBtn) {
          drawerSearchClearBtn.style.display = drawerSearchInput.value ? 'inline-flex' : 'none';
        }
      });
    }
    if (drawerSearchClearBtn && drawerSearchInput) {
      drawerSearchClearBtn.addEventListener('click', () => {
        drawerSearchInput.value = '';
        drawerSearchClearBtn.style.display = 'none';
        drawerSearchInput.focus();
      });
    }
    if (drawerSearchForm && drawerSearchInput) {
      drawerSearchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = drawerSearchInput.value.trim();
        if (!q) return;
        closeDrawer();
        const liveHomeInput = document.getElementById('mobileSearchInput') || document.getElementById('globalSearchInput');
        if (liveHomeInput && typeof window.loadProducts === 'function') {
          liveHomeInput.value = q;
          liveHomeInput.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('productsSection')?.scrollIntoView({ behavior: 'smooth' });
        } else {
          window.location.href = `/index.html?search=${encodeURIComponent(q)}`;
        }
      });
    }
  }

  function syncHeaderCartAndUser() {
    const count = getCartTotalCount();
    const badge = document.getElementById('cartBadgeCount');
    if (badge) {
      badge.textContent = String(count);
      badge.style.display = count > 0 ? 'flex' : 'none';
    }
    const drawerBadge = document.getElementById('mobileDrawerCartCount');
    if (drawerBadge) drawerBadge.textContent = String(count);
  }

  document.addEventListener('error', (event) => {
    const img = event.target;
    if (!img || img.tagName !== 'IMG' || img.dataset.webpFallbackApplied === '1') return;
    const picture = img.closest('picture[data-webp-fallback]');
    if (!picture) return;
    const sources = picture.querySelectorAll('source[type="image/webp"]');
    if (sources.length === 0) return;
    img.dataset.webpFallbackApplied = '1';
    sources.forEach((s) => s.remove());
    const fallbackSrc = img.getAttribute('src');
    if (fallbackSrc) img.src = fallbackSrc;
  }, true);

  function initMobileNav() {
    buildMobileDrawer();
    syncHeaderCartAndUser();
    syncAnnouncementFromConfig();
    const onScrollHero = () => {
      document.body.classList.toggle('scroll-past-hero', (window.scrollY || 0) >= 160);
    };
    window.addEventListener('scroll', onScrollHero, { passive: true });
    onScrollHero();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMobileNav);
  } else {
    initMobileNav();
  }
})();
