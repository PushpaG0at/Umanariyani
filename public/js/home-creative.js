/**
 * UMANARAYNI AYURVEDA — CREATIVE BOTANICAL HOME INTERACTIONS
 * Strict CSP-compliant external module. Manages:
 * - Hero Slider (Slide 1 v2 image-only + Slides 2-4 scene placeholders/real overrides)
 * - Auto Lite Mode detection (prefers-reduced-motion, Save-Data, slow connections)
 * - Watch & Shop slot visibility & editorial photo slot hydration from hero-slides.json
 * - Bidirectional scroll parallax, Eight Sacred Herbs directional marquee
 * - Quick View modal with live stock, Add-to-Cart & Share integration
 */
(function () {
  'use strict';

  const hero = document.getElementById('heroSlider');
  const slides = Array.from(document.querySelectorAll('.dp-hero-slide'));
  const dots = Array.from(document.querySelectorAll('.dp-dot'));
  const prevBtn = document.getElementById('heroPrev');
  const nextBtn = document.getElementById('heroNext');
  const toggleBtn = document.getElementById('heroToggle');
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

  let currentSlide = 0;
  let autoplayId = null;
  let isPaused = false;
  let lastQvTrigger = null;
  let activeQvProductId = null;

  function hydrateSlideImages(slideEl) {
    if (!slideEl) return;
    slideEl.querySelectorAll('img[data-lazy-src]').forEach((img) => {
      if (!img.getAttribute('src')) {
        img.setAttribute('src', img.getAttribute('data-lazy-src'));
        const ss = img.getAttribute('data-lazy-srcset');
        if (ss) img.setAttribute('srcset', ss);
      }
    });
  }

  function goToSlide(index) {
    if (slides.length === 0) return;
    const targetIdx = (index + slides.length) % slides.length;
    if (targetIdx === currentSlide && slides[currentSlide].classList.contains('is-active')) return;
    currentSlide = targetIdx;
    hydrateSlideImages(slides[currentSlide]);
    slides.forEach((s, i) => {
      const active = i === currentSlide;
      s.classList.toggle('is-active', active);
      s.setAttribute('aria-hidden', String(!active));
    });
    dots.forEach((d, i) => {
      const active = i === currentSlide;
      d.classList.remove('is-active');
      void d.offsetWidth;
      d.classList.toggle('is-active', active);
      d.setAttribute('aria-selected', String(active));
    });
  }

  function stopAutoplay() {
    isPaused = true;
    if (hero) hero.classList.add('is-paused');
    if (autoplayId) {
      clearInterval(autoplayId);
      autoplayId = null;
    }
    if (toggleBtn) {
      toggleBtn.textContent = 'Play';
      toggleBtn.setAttribute('aria-pressed', 'true');
    }
  }

  function startAutoplay() {
    if (isLiteMode || document.hidden || autoplayId || slides.length <= 1) return;
    isPaused = false;
    if (hero) hero.classList.remove('is-paused');
    autoplayId = setInterval(() => goToSlide(currentSlide + 1), 7000);
    if (toggleBtn) {
      toggleBtn.textContent = 'Pause';
      toggleBtn.setAttribute('aria-pressed', 'false');
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopAutoplay();
    else if (!isLiteMode && toggleBtn?.getAttribute('aria-pressed') !== 'true') startAutoplay();
  });

  if (prevBtn) prevBtn.addEventListener('click', () => { stopAutoplay(); goToSlide(currentSlide - 1); });
  if (nextBtn) nextBtn.addEventListener('click', () => { stopAutoplay(); goToSlide(currentSlide + 1); });
  dots.forEach((d) => {
    d.addEventListener('click', () => {
      stopAutoplay();
      goToSlide(Number(d.getAttribute('data-goto')) || 0);
    });
  });
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      if (isPaused || !autoplayId) startAutoplay();
      else stopAutoplay();
    });
  }

  if (hero) {
    hero.addEventListener('mouseenter', () => { if (autoplayId) stopAutoplay(); });
    hero.addEventListener('mouseleave', () => {
      if (!isLiteMode && toggleBtn?.getAttribute('aria-pressed') !== 'true') startAutoplay();
    });
    hero.addEventListener('focusin', () => { if (autoplayId) stopAutoplay(); });
    hero.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { stopAutoplay(); goToSlide(currentSlide - 1); }
      if (e.key === 'ArrowRight') { stopAutoplay(); goToSlide(currentSlide + 1); }
    });
    let swipeStartX = 0;
    let swipeStartY = 0;
    hero.addEventListener('touchstart', (e) => {
      stopAutoplay();
      if (e.touches?.[0]) {
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
      }
    }, { passive: true });
    hero.addEventListener('touchend', (e) => {
      if (!e.changedTouches?.[0]) return;
      const dx = e.changedTouches[0].clientX - swipeStartX;
      const dy = e.changedTouches[0].clientY - swipeStartY;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        goToSlide(dx < 0 ? currentSlide + 1 : currentSlide - 1);
      }
    }, { passive: true });
  }

  let herbsInView = false;
  if ('IntersectionObserver' in window) {
    if (hero) {
      new IntersectionObserver((entries) => {
        hero.classList.toggle('is-offscreen', !entries[0].isIntersecting);
      }, { threshold: 0.05 }).observe(hero);
    }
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
    if (hero) {
      const hr = hero.getBoundingClientRect();
      hero.style.setProperty('--sp', Math.max(-1, Math.min(1, (-hr.top) / Math.max(1, hr.height * 0.65))).toFixed(3));
    }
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

  if (hero && window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
    let ptrPending = false;
    let mx = 0;
    let my = 0;
    hero.addEventListener('pointermove', (e) => {
      if (isLiteMode) return;
      const rect = hero.getBoundingClientRect();
      mx = ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2;
      my = ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2;
      if (!ptrPending) {
        ptrPending = true;
        requestAnimationFrame(() => {
          ptrPending = false;
          hero.style.setProperty('--mx', mx.toFixed(3));
          hero.style.setProperty('--my', my.toFixed(3));
        });
      }
    }, { passive: true });
  }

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

    const heroAddBtn = e.target.closest('[data-hero-add-id]');
    if (heroAddBtn) {
      e.preventDefault();
      const pid = heroAddBtn.getAttribute('data-hero-add-id');
      if (pid && window.UM_HOME_CATALOG?.adjustCartQty) {
        window.UM_HOME_CATALOG.adjustCartQty(pid, 1, heroAddBtn);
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

  function syncProductPrices(products) {
    if (!Array.isArray(products)) return;
    products.forEach((p) => {
      const slideEl = document.querySelector(`.dp-hero-slide[data-slide-id="${CSS.escape(String(p.id))}"]`);
      if (!slideEl) return;
      const priceEl = slideEl.querySelector('.dp-slide-price');
      const mrpEl = slideEl.querySelector('.dp-slide-mrp');
      const saveEl = slideEl.querySelector('.dp-slide-save');
      const addBtn = slideEl.querySelector('[data-hero-add-id]');
      const priceNum = Number(p.price);
      const mrpNum = Number(p.mrp);
      const hasDiscount = Number.isFinite(mrpNum) && mrpNum > priceNum;
      const pct = Number(p.discountPercent) || (hasDiscount ? Math.round(((mrpNum - priceNum) / mrpNum) * 100) : 0);
      if (priceEl && Number.isFinite(priceNum)) priceEl.textContent = `\u20B9${priceNum}`;
      if (mrpEl) {
        mrpEl.textContent = hasDiscount ? `\u20B9${mrpNum}` : '';
        mrpEl.hidden = !hasDiscount;
      }
      if (saveEl) {
        saveEl.textContent = pct > 0 ? `-${pct}%` : '';
        saveEl.hidden = !(hasDiscount && pct > 0);
      }
      if (addBtn) {
        const inStock = p.inStock !== false && p.inStock !== 0;
        addBtn.disabled = !inStock;
        addBtn.textContent = inStock ? 'Add to cart' : 'Out of stock';
      }
    });
    refreshQuickViewCta();
  }

  function applyHeroConfigData(data) {
    if (!data || typeof data !== 'object') return;

    const activeReels = Array.isArray(data.reels)
      ? data.reels.filter((r) => r && r.active !== false)
      : [];
    if (reelsSection) reelsSection.hidden = activeReels.length === 0;
    if (reelsWaveAfter) reelsWaveAfter.hidden = activeReels.length === 0;
    if (heroWaveAfter) heroWaveAfter.hidden = activeReels.length > 0;

    if (Array.isArray(data.slides)) {
      data.slides.forEach((cfg) => {
        if (!cfg || !cfg.sceneImage || !cfg.sceneImage.desktop) return;
        const slideEl = document.querySelector(`.dp-hero-slide[data-slide-id="${CSS.escape(String(cfg.id))}"]`);
        if (!slideEl) return;
        const realSlot = slideEl.querySelector('.dp-scene-real');
        if (!realSlot) return;
        const pic = document.createElement('picture');
        if (cfg.sceneImage.mobile) {
          const src = document.createElement('source');
          src.media = '(max-width: 768px)';
          src.srcset = cfg.sceneImage.mobile;
          pic.appendChild(src);
        }
        const img = document.createElement('img');
        img.src = cfg.sceneImage.desktop;
        img.alt = cfg.alt || '';
        img.loading = 'lazy';
        pic.appendChild(img);
        realSlot.textContent = '';
        realSlot.appendChild(pic);
        realSlot.hidden = false;
        slideEl.querySelectorAll('.dp-scene-placeholder, .dp-scene-placeholder-bottle').forEach((el) => {
          el.hidden = true;
        });
      });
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

  fetch('/data/hero-slides.json?v=1.0')
    .then((r) => (r.ok ? r.json() : null))
    .then(applyHeroConfigData)
    .catch(() => {});

  if (hero && !isLiteMode) {
    startAutoplay();
  } else if (isLiteMode) {
    stopAutoplay();
  }

  window.UM_HOME_HERO = {
    goToSlide,
    openQuickView,
    refreshQuickViewCta,
    syncProductPrices,
    flyLeafToCart
  };
})();
