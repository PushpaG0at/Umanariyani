/**
 * UMANARAYNI AYURVEDA — REUSABLE PRODUCT SHARE SHEET MODULE
 * Strict CSP-compliant external module. Supports native Web Share API
 * with an accessible desktop popover / mobile bottom-sheet fallback.
 */
(function () {
  'use strict';

  const CANONICAL_ORIGIN = 'https://umanarayni.com';
  const catalogCache = new Map();
  let shareEnabled = false;
  let manualOverride = false;
  let configPromise = null;
  let activeShareUrl = `${CANONICAL_ORIGIN}/product.html?id=herbal-shampoo`;
  let lastTriggerEl = null;
  let toastTimer = null;

  function isShareEnabled() {
    return shareEnabled;
  }

  function applyShareVisibility(root = document) {
    const scope = root && typeof root.querySelectorAll === 'function' ? root : document;
    scope.querySelectorAll('#productShareBtn, #dpQvShareBtn, .dp-share-ico-btn, .btn-share-control[data-share-id]').forEach((el) => {
      el.hidden = !shareEnabled;
      el.setAttribute('aria-hidden', shareEnabled ? 'false' : 'true');
    });
    if (!shareEnabled) {
      closeShareSheet();
    }
  }

  function setShareEnabled(enabled, opts = {}) {
    if (!opts || !opts.fromConfig) {
      manualOverride = true;
    } else if (manualOverride) {
      return shareEnabled;
    }
    shareEnabled = enabled === true;
    applyShareVisibility(document);
    return shareEnabled;
  }

  function loadShareConfig() {
    if (configPromise) return configPromise;
    configPromise = (async () => {
      try {
        if (typeof fetch !== 'function') return shareEnabled;
        const res = await fetch('/api/config', { cache: 'no-store' });
        if (!res.ok) return shareEnabled;
        const cfg = await res.json();
        return setShareEnabled(Boolean(cfg && cfg.shareEnabled), { fromConfig: true });
      } catch (_) {
        return shareEnabled;
      }
    })();
    return configPromise;
  }

  function canonicalProductUrl(productId) {
    const cleanId = String(productId || 'herbal-shampoo').trim();
    return `${CANONICAL_ORIGIN}/product.html?id=${encodeURIComponent(cleanId)}`;
  }

  function registerProducts(list) {
    if (!Array.isArray(list)) return;
    list.forEach((item) => {
      if (item && item.id) {
        catalogCache.set(String(item.id), item);
      }
    });
  }

  function ensureShareUi() {
    let sheet = document.getElementById('umShareSheet');
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.id = 'umShareSheet';
      sheet.className = 'um-share-backdrop';
      sheet.hidden = true;
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', 'true');
      sheet.setAttribute('aria-labelledby', 'umShareHeading');
      sheet.innerHTML = `
        <div class="um-share-panel">
          <div class="um-share-head">
            <div>
              <span class="um-share-eyebrow">Public Product Link</span>
              <h3 id="umShareHeading" class="um-share-title">Share Formulation</h3>
            </div>
            <button type="button" class="um-share-close" id="umShareClose" aria-label="Close share options">
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </div>
          <div class="um-share-url-preview" id="umShareUrlReadout"></div>
          <div class="um-share-grid">
            <a href="#" id="umShareWhatsApp" target="_blank" rel="noopener noreferrer" class="um-share-option">WhatsApp</a>
            <a href="#" id="umShareTelegram" target="_blank" rel="noopener noreferrer" class="um-share-option">Telegram</a>
            <a href="#" id="umShareFacebook" target="_blank" rel="noopener noreferrer" class="um-share-option">Facebook</a>
            <a href="#" id="umShareX" target="_blank" rel="noopener noreferrer" class="um-share-option">X (Twitter)</a>
            <a href="#" id="umShareEmail" rel="noopener noreferrer" class="um-share-option">Email</a>
            <button type="button" id="umShareCopyBtn" class="um-share-option um-share-option--copy">Copy link</button>
          </div>
        </div>
      `;
      document.body.appendChild(sheet);

      sheet.addEventListener('click', (e) => {
        if (e.target === sheet || e.target.closest('#umShareClose')) {
          closeShareSheet();
        }
      });

      const copyBtn = document.getElementById('umShareCopyBtn');
      if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(activeShareUrl);
            } else {
              const ta = document.createElement('textarea');
              ta.value = activeShareUrl;
              ta.setAttribute('readonly', '');
              ta.style.position = 'fixed';
              ta.style.opacity = '0';
              document.body.appendChild(ta);
              ta.select();
              document.execCommand('copy');
              ta.remove();
            }
          } catch (_) {}
          showShareToast('Link copied');
        });
      }
    }

    let toast = document.getElementById('umShareToast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'umShareToast';
      toast.className = 'um-share-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      toast.hidden = true;
      toast.textContent = 'Link copied';
      document.body.appendChild(toast);
    }

    return sheet;
  }

  function showShareToast(msg) {
    ensureShareUi();
    const toast = document.getElementById('umShareToast');
    if (!toast) return;
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 2400);
  }

  function closeShareSheet() {
    const sheet = document.getElementById('umShareSheet');
    if (sheet && !sheet.hidden) {
      sheet.hidden = true;
      if (lastTriggerEl && typeof lastTriggerEl.focus === 'function') {
        lastTriggerEl.focus();
      }
    }
  }

  function openShareSheet(productOrId, contextTitle, triggerEl) {
    if (!shareEnabled) {
      closeShareSheet();
      return false;
    }
    ensureShareUi();
    lastTriggerEl = triggerEl || document.activeElement || null;

    const prod = typeof productOrId === 'object' && productOrId
      ? productOrId
      : (catalogCache.get(String(productOrId || '')) || {
          id: String(productOrId || 'herbal-shampoo'),
          name: triggerEl?.getAttribute('data-share-name') || 'Ayurvedic Formulation'
        });

    const prodId = String(prod.id || 'herbal-shampoo');
    const prodName = String(prod.name || 'Umanarayni Formulation').trim();
    const url = canonicalProductUrl(prodId);
    activeShareUrl = url;

    const shareTitle = contextTitle
      ? `${contextTitle} — ${prodName} (Umanarayni)`
      : `${prodName} — Umanarayni Ayurveda`;
    const encUrl = encodeURIComponent(url);
    const encText = encodeURIComponent(`${shareTitle} `);

    const heading = document.getElementById('umShareHeading');
    const readout = document.getElementById('umShareUrlReadout');
    const wa = document.getElementById('umShareWhatsApp');
    const tg = document.getElementById('umShareTelegram');
    const fb = document.getElementById('umShareFacebook');
    const x = document.getElementById('umShareX');
    const em = document.getElementById('umShareEmail');

    if (heading) heading.textContent = `Share ${prodName}`;
    if (readout) readout.textContent = url;
    if (wa) wa.href = `https://wa.me/?text=${encodeURIComponent(`${shareTitle}: ${url}`)}`;
    if (tg) tg.href = `https://t.me/share/url?url=${encUrl}&text=${encText}`;
    if (fb) fb.href = `https://www.facebook.com/sharer/sharer.php?u=${encUrl}`;
    if (x) x.href = `https://twitter.com/intent/tweet?url=${encUrl}&text=${encText}`;
    if (em) em.href = `mailto:?subject=${encodeURIComponent(shareTitle)}&body=${encodeURIComponent(`${prodName}\n${url}`)}`;

    const sheet = document.getElementById('umShareSheet');
    if (sheet) {
      sheet.hidden = false;
      document.getElementById('umShareClose')?.focus();
    }
  }

  async function shareProduct(productOrId, contextTitle, triggerEl) {
    if (!shareEnabled) {
      closeShareSheet();
      return false;
    }
    const prod = typeof productOrId === 'object' && productOrId
      ? productOrId
      : (catalogCache.get(String(productOrId || '')) || {
          id: String(productOrId || 'herbal-shampoo'),
          name: triggerEl?.getAttribute('data-share-name') || 'Umanarayni Formulation'
        });
    const prodId = String(prod.id || 'herbal-shampoo');
    const prodName = String(prod.name || 'Umanarayni Formulation').trim();
    const url = canonicalProductUrl(prodId);

    if (typeof navigator.share === 'function' && window.isSecureContext) {
      const startedAt = Date.now();
      try {
        await navigator.share({
          title: prodName,
          text: `${prodName} — Pure Nature, Pure Care.`,
          url
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError' && Date.now() - startedAt > 300) return;
      }
    }
    openShareSheet(prod, contextTitle, triggerEl);
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-share-id]');
    if (!btn) return;
    if (!shareEnabled) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const id = btn.getAttribute('data-share-id');
    const name = btn.getAttribute('data-share-name');
    const ctx = btn.getAttribute('data-share-context') || '';
    const known = catalogCache.get(String(id));
    shareProduct(known || { id, name: name || 'Umanarayni Formulation' }, ctx, btn);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeShareSheet();
    }
  });

  window.UM_SHARE = {
    canonicalProductUrl,
    registerProducts,
    shareProduct,
    openShareSheet,
    closeShareSheet,
    isShareEnabled,
    setShareEnabled,
    applyShareVisibility,
    loadShareConfig
  };

  applyShareVisibility(document);
  loadShareConfig();
})();
