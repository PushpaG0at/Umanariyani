/**
 * UMANARAYNI AYURVEDA — HOME BANNER, SCROLL MOTION & QUICK VIEW INTERACTIONS
 * Strict CSP-compliant external module. Manages:
 * - Single static hero banner sizing (capped at 1.25x nativeWidth with blurred wide wings)
 * - Auto Lite Mode detection (prefers-reduced-motion, Save-Data, slow connections)
 * - Watch & Shop slot visibility & editorial photo slot hydration from hero-slides.json
 * - Bidirectional scroll parallax, Eight Sacred Herbs directional marquee
 * - Quick View modal with live stock, Add-to-Cart & Share integration
 */
(function () {
  'use strict';

  const hero = document.getElementById('heroSlider');
  const heroStage = document.getElementById('dpHeroStage');
  const heroFrame = document.getElementById('heroBannerFrame');
  const heroImg = document.getElementById('heroBannerImg');
  const heroAmbient = document.getElementById('heroAmbientImg');
  const heroCta = document.getElementById('heroCtaLink');
  const marqueeTrack = document.getElementById('dpHerbMarqueeTrack');
  const herbsBand = document.getElementById('herbsPhilosophy');
  const reelsSection = document.getElementById('watchAndShopSection');
  const reelsWaveAfter = document.getElementById('reelsWaveAfter');
  const heroWaveAfter = document.getElementById('heroWaveAfter');
  const qvModal = document.getElementById('quickViewModal');
  const qvClose = document.getElementById('dpQvClose');

  const prefersReduced = Boolean(
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const isSlowOrSaveData = Boolean(
    conn && (conn.saveData || /2g|slow-2g/.test(String(conn.effectiveType || '')))
  );
  const isLiteMode = prefersReduced || isSlowOrSaveData;

  if (isLiteMode) {
    document.body.classList.add('dp-lite-mode');
  }

  let configuredCapWidth = 1280;
  let lastQvTrigger = null;
  let activeQvProductId = null;

  function syncHeroCap() {
    if (!hero || !heroStage || !heroFrame) return;
    hero.style.setProperty('--hero-cap-w', `${configuredCapWidth}px`);
    const stageW = heroStage.clientWidth || 0;
    const frameW = heroFrame.clientWidth || 0;
    const isDesktop = window.innerWidth > 768;
    hero.classList.toggle('is-capped', isDesktop && stageW > frameW + 2);
  }

  function applyHeroConfigData(data) {
    if (!data || typeof data !== 'object') return;

    const activeReels = Array.isArray(data.reels)
      ? data.reels.filter((r) => r && r.active !== false)
      : [];
    if (reelsSection) reelsSection.hidden = activeReels.length === 0;
    if (reelsWaveAfter) reelsWaveAfter.hidden = activeReels.length === 0;
    if (heroWaveAfter) heroWaveAfter.hidden = activeReels.length > 0;

    if (data.hero && typeof data.hero === 'object') {
      const h = data.hero;
      const d = h.desktopImage || {};
      const m = h.mobileImage || {};
      const nativeW = Number(d.nativeWidth) || 0;
      const capW = Number(d.maxDisplayWidth) || (nativeW > 0 ? Math.round(nativeW * 1.25) : 1280);
      if (capW > 0) {
        configuredCapWidth = capW;
      }

      const dWidths = Array.isArray(d.widths) && d.widths.length ? d.widths : [];
      const mWidths = Array.isArray(m.widths) && m.widths.length ? m.widths : [];
      const desktopSrcEl = heroFrame?.querySelector('source');

      if (desktopSrcEl && d.base && dWidths.length > 0) {
        const ext = d.format || 'webp';
        desktopSrcEl.srcset = dWidths.map((w) => `${d.base}-${w}w.${ext} ${w}w`).join(', ');
        desktopSrcEl.sizes = `(min-width: ${configuredCapWidth + 1}px) ${configuredCapWidth}px, 100vw`;
        if (nativeW > 0) desktopSrcEl.setAttribute('width', String(nativeW));
        if (Number(d.nativeHeight) > 0) desktopSrcEl.setAttribute('height', String(d.nativeHeight));
      }

      if (heroImg && m.base && mWidths.length > 0) {
        const mExt = m.format || 'webp';
        heroImg.srcset = mWidths.map((w) => `${m.base}-${w}w.${mExt} ${w}w`).join(', ');
        heroImg.src = `${m.base}-${mWidths[mWidths.length - 1]}w.${mExt}`;
        if (Number(m.nativeWidth) > 0) heroImg.setAttribute('width', String(m.nativeWidth));
        if (Number(m.nativeHeight) > 0) heroImg.setAttribute('height', String(m.nativeHeight));
      }

      if (heroImg && h.alt) heroImg.alt = String(h.alt);
      if (heroAmbient && d.ambient) heroAmbient.src = String(d.ambient);
      if (heroCta && h.button) {
        if (h.button.label) heroCta.textContent = String(h.button.label);
        if (h.button.href) heroCta.href = String(h.button.href);
      }

      syncHeroCap();
    }

    if (Array.isArray(data.editorialSlots)) {
      const rootedSlot = data.editorialSlots.find((s) => s && s.id === 'rooted-ayurveda');
      const rootedWrap = document.getElementById('rootedSlotsWrap');
      const rootedGrid = document.getElementById('rootedGrid');
      const rootedImg = document.getElementById('rootedSlotMainImg');
      if (rootedSlot && rootedSlot.imageSrc && rootedWrap && rootedImg) {
        rootedImg.src = rootedSlot.imageSrc;
        rootedWrap.hidden = false;
        rootedGrid?.classList.remove('dp-rooted-grid--textonly');
      } else if (rootedWrap) {
        rootedWrap.hidden = true;
        rootedGrid?.classList.add('dp-rooted-grid--textonly');
      }
    }
  }

  let herbsInView = false;
  if ('IntersectionObserver' in window) {
    if (herbsBand) {
      new IntersectionObserver((entries) => {
        herbsInView = entries[0].isIntersecting;
      }, { threshold: 0.02 }).observe(herbsBand);
    }
    if (!isLiteMode) {
      document.documentElement.classList.add('dp-anim-ready');
      const revealObs = new IntersectionObserver((entries, obs) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add('is-visible');
            obs.unobserve(e.target);
          }
        });
      }, { threshold: 0.05, rootMargin: '0px 0px -10px 0px' });
      document.querySelectorAll('[data-reveal]').forEach((el) => revealObs.observe(el));
    }
  }

  const scrollEls = Array.from(document.querySelectorAll('[data-scroll-progress], [data-scroll-rotate]'));
  let lastScrollY = window.scrollY || 0;
  let marqueeDir = -1;
  let marqueeOffset = 0;
  let rafPending = false;

  function updateParallax() {
    rafPending = false;
    if (isLiteMode) return;
    const nowY = window.scrollY || 0;
    if (nowY < lastScrollY - 1) marqueeDir = 1;
    else if (nowY > lastScrollY + 1) marqueeDir = -1;
    lastScrollY = nowY;
    const vh = window.innerHeight || 800;
    scrollEls.forEach((el) => {
      const r = el.getBoundingClientRect();
      el.style.setProperty('--p', Math.max(0, Math.min(1, (vh - r.top) / (vh + r.height))).toFixed(3));
    });
  }

  window.addEventListener('scroll', () => {
    if (!rafPending && !isLiteMode) {
      rafPending = true;
      requestAnimationFrame(updateParallax);
    }
  }, { passive: true });

  window.addEventListener('resize', syncHeroCap, { passive: true });

  function tickMarquee() {
    if (marqueeTrack && herbsInView && !isLiteMode) {
      const halfWidth = marqueeTrack.firstElementChild ? marqueeTrack.firstElementChild.offsetWidth : 900;
      if (halfWidth > 0) {
        marqueeOffset += marqueeDir * 0.65;
        if (marqueeOffset <= -halfWidth) marqueeOffset += halfWidth;
        if (marqueeOffset > 0) marqueeOffset -= halfWidth;
        marqueeTrack.style.setProperty('--mx-scroll', `${marqueeOffset.toFixed(1)}px`);
      }
    }
    requestAnimationFrame(tickMarquee);
  }
  if (marqueeTrack && !isLiteMode) requestAnimationFrame(tickMarquee);

  function flyLeafToCart(sourceEl) {
    const cartLink = document.querySelector('a[href="cart.html"], .btn-icon');
    if (!sourceEl || !cartLink || isLiteMode) return;
    const sr = sourceEl.getBoundingClientRect();
    const cr = cartLink.getBoundingClientRect();
    if (!sr.width || !cr.width) return;
    const leaf = document.createElement('span');
    leaf.className = 'dp-flying-leaf';
    leaf.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 16 C5 9, 10 4, 16 4 C15 10, 10 15, 4 16Z" fill="currentColor"/></svg>';
    leaf.style.transform = `translate3d(${Math.round(sr.left + sr.width / 2 - 12)}px, ${Math.round(sr.top)}px, 0) scale(1) rotate(0deg)`;
    document.body.appendChild(leaf);
    requestAnimationFrame(() => {
      leaf.style.transform = `translate3d(${Math.round(cr.left + 10)}px, ${Math.round(cr.top + 10)}px, 0) scale(0.45) rotate(160deg)`;
      leaf.style.opacity = '0';
    });
    setTimeout(() => leaf.remove(), 650);
  }

  function refreshQuickViewCta() {
    if (!qvModal || qvModal.hidden || !activeQvProductId || !window.UM_HOME_CATALOG) return;
    const product = window.UM_HOME_CATALOG.getProductById(activeQvProductId);
    const addBtn = document.getElementById('dpQvAddBtn');
    const stockTag = document.getElementById('dpQvStock');
    if (!product || !addBtn) return;
    const inStock = product.inStock !== false && product.inStock !== 0;
    const qty = window.UM_HOME_CATALOG.getCartQty ? window.UM_HOME_CATALOG.getCartQty(product.id) : 0;
    addBtn.disabled = !inStock;
    if (!inStock) {
      addBtn.textContent = 'Out of Stock';
      if (stockTag) {
        stockTag.textContent = 'Currently out of stock';
        stockTag.hidden = false;
      }
    } else {
      addBtn.textContent = qty > 0 ? `Add Another (${qty} in Cart)` : 'Add to Cart';
      if (stockTag) {
        stockTag.textContent = 'In Stock';
        stockTag.hidden = false;
      }
    }
  }

  function openQuickView(productId, triggerEl) {
    if (!qvModal || !window.UM_HOME_CATALOG) return;
    const product = window.UM_HOME_CATALOG.getProductById(productId);
    if (!product) return;
    lastQvTrigger = triggerEl || document.activeElement || null;
    activeQvProductId = product.id;

    const visual = window.UM_HOME_CATALOG.resolveVisualMeta
      ? window.UM_HOME_CATALOG.resolveVisualMeta(product)
      : { displayImg: product.image, blend: 'normal', multiplyLight: false, stageTone: 'light' };

    const imgEl = document.getElementById('dpQvImg');
    const wrapEl = document.getElementById('dpQvMediaWrap');
    if (imgEl) {
      imgEl.src = visual.displayImg || product.image || '/images/hair-oil-bottle-400w.webp';
      imgEl.alt = product.name;
      imgEl.className = `dp-blend-${visual.blend || 'normal'}${visual.multiplyLight ? ' dp-blend-multiply--light' : ''}`;
    }
    if (wrapEl) {
      wrapEl.className = visual.stageTone === 'deep' ? 'dp-qv-media dp-qv-media--deep' : 'dp-qv-media';
    }

    const eyebrowEl = document.getElementById('dpQvEyebrow');
    const titleEl = document.getElementById('dpQvTitle');
    const descEl = document.getElementById('dpQvDesc');
    const priceEl = document.getElementById('dpQvPrice');
    const mrpEl = document.getElementById('dpQvMrp');
    const discEl = document.getElementById('dpQvDiscount');
    const ratingRow = document.getElementById('dpQvRating');
    const linkEl = document.getElementById('dpQvLink');
    const addBtn = document.getElementById('dpQvAddBtn');
    const shareBtn = document.getElementById('dpQvShareBtn');
    const chipsWrap = document.getElementById('dpQvChips');

    if (eyebrowEl) eyebrowEl.textContent = `${product.category || 'Ayurvedic'} \u2022 ${product.volume || 'Care'}`;
    if (titleEl) titleEl.textContent = product.name;
    if (descEl) descEl.textContent = product.shortDescription || product.subtitle || product.description || '';
    if (priceEl) priceEl.textContent = `\u20B9${Number(product.price)}`;

    const mrpNum = Number(product.mrp);
    const priceNum = Number(product.price);
    const hasDiscount = Number.isFinite(mrpNum) && mrpNum > priceNum;
    if (mrpEl) {
      mrpEl.textContent = hasDiscount ? `\u20B9${mrpNum}` : '';
      mrpEl.hidden = !hasDiscount;
    }
    if (discEl) {
      const pct = Number(product.discountPercent) || (hasDiscount ? Math.round(((mrpNum - priceNum) / mrpNum) * 100) : 0);
      discEl.textContent = pct > 0 ? `-${pct}%` : '';
      discEl.hidden = !(hasDiscount && pct > 0);
    }

    const rScore = Number(product.rating);
    const rCount = Number(product.ratingCount);
    if (ratingRow) {
      if (Number.isFinite(rScore) && rScore > 0 && Number.isFinite(rCount) && rCount > 0) {
        ratingRow.textContent = `\u2605 ${rScore.toFixed(1)} (${rCount} verified review${rCount === 1 ? '' : 's'})`;
        ratingRow.hidden = false;
      } else {
        ratingRow.textContent = '';
        ratingRow.hidden = true;
      }
    }

    if (chipsWrap) {
      chipsWrap.textContent = '';
      const herbs = Array.isArray(product.featuredIngredients) && product.featuredIngredients.length > 0
        ? product.featuredIngredients.slice(0, 5)
        : (Array.isArray(visual.chips) ? visual.chips : []);
      herbs.forEach((h) => {
        const chip = document.createElement('span');
        chip.className = 'dp-herb-chip';
        chip.textContent = String(h);
        chipsWrap.appendChild(chip);
      });
    }

    if (linkEl) linkEl.href = `/product.html?id=${encodeURIComponent(product.id)}`;
    if (addBtn) addBtn.setAttribute('data-qv-add-id', product.id);
    if (shareBtn) {
      shareBtn.setAttribute('data-share-id', product.id);
      shareBtn.setAttribute('data-share-name', product.name);
      shareBtn.setAttribute('aria-label', `Share ${product.name}`);
      const shareOn = Boolean(window.UM_SHARE && typeof window.UM_SHARE.isShareEnabled === 'function' && window.UM_SHARE.isShareEnabled());
      shareBtn.hidden = !shareOn;
      shareBtn.setAttribute('aria-hidden', shareOn ? 'false' : 'true');
    }

    refreshQuickViewCta();
    qvModal.hidden = false;
    qvClose?.focus();
  }

  function closeQuickView() {
    if (!qvModal || qvModal.hidden) return;
    qvModal.hidden = true;
    activeQvProductId = null;
    if (lastQvTrigger && typeof lastQvTrigger.focus === 'function') {
      lastQvTrigger.focus();
    }
  }

  document.addEventListener('click', (e) => {
    const qvTrigger = e.target.closest('[data-qv-id]');
    if (qvTrigger) {
      e.preventDefault();
      e.stopPropagation();
      openQuickView(qvTrigger.getAttribute('data-qv-id'), qvTrigger);
      return;
    }

    const qvAddBtn = e.target.closest('#dpQvAddBtn');
    if (qvAddBtn) {
      const pid = qvAddBtn.getAttribute('data-qv-add-id');
      if (pid && window.UM_HOME_CATALOG?.adjustCartQty) {
        window.UM_HOME_CATALOG.adjustCartQty(pid, 1, qvAddBtn);
        refreshQuickViewCta();
      }
      return;
    }

    const catJumpEl = e.target.closest('[data-cat-jump]');
    if (catJumpEl) {
      const cat = catJumpEl.getAttribute('data-cat-jump') || 'all';
      if (window.UM_HOME_CATALOG?.filterCategory) {
        window.UM_HOME_CATALOG.filterCategory(cat);
      }
      document.getElementById('productsSection')?.scrollIntoView({
        behavior: isLiteMode ? 'auto' : 'smooth'
      });
    }
  });

  if (qvClose) qvClose.addEventListener('click', closeQuickView);
  if (qvModal) {
    qvModal.addEventListener('click', (e) => {
      if (e.target === qvModal) closeQuickView();
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && qvModal && !qvModal.hidden) {
      closeQuickView();
    }
  });

  syncHeroCap();
  fetch('/data/hero-slides.json?v=2.0')
    .then((r) => (r.ok ? r.json() : null))
    .then(applyHeroConfigData)
    .catch(() => {});

  window.UM_HOME_HERO = {
    openQuickView,
    refreshQuickViewCta,
    flyLeafToCart
  };
})();
