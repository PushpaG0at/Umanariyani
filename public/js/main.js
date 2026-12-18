/**
 * UMANARAYNI AYURVEDA — MAIN HOMEPAGE SCRIPT
 * Orchestrates product catalog, smooth card pops, live user counter SSE,
 * WhatsApp consultation drawer, search, and session state.
 */

const WHATSAPP_NUMBER = "918641033514";

document.addEventListener('DOMContentLoaded', () => {
  // 1. Initialize Revolving Herbs Mandala Showcase
  if (window.initRevolvingMandala && document.getElementById('revolvingMandalaContainer')) {
    window.initRevolvingMandala('revolvingMandalaContainer');
  }

  // 2. Fetch and render products (with URL search param support)
  const urlParams = new URLSearchParams(window.location.search);
  const initialSearch = urlParams.get('search');
  if (initialSearch) {
    const input = document.getElementById('globalSearchInput');
    const mobileInput = document.getElementById('mobileSearchInput');
    const bannerInput = document.getElementById('bannerSearchInput');
    const drawerInput = document.getElementById('drawerSearchInput');
    if (input) input.value = initialSearch;
    if (mobileInput) mobileInput.value = initialSearch;
    if (bannerInput) bannerInput.value = initialSearch;
    if (drawerInput) drawerInput.value = initialSearch;
    loadProducts('all', initialSearch);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } else {
    loadProducts();
  }

  // 3. Setup real-time active users listener
  setupActiveUsersTracker();

  // 4. Setup WhatsApp Consultation drawer
  setupWhatsAppWidget();

  // 5. Check logged-in user state
  checkUserState();

  // 6. Setup Category Filters
  setupCategoryTabs();

  // 7. Setup Live Search
  setupSearch();

  // 8. Update Cart Count
  updateCartBadge();

  // 9. Setup Product Card Event Delegation & Clear Search
  setupProductsGridEvents();
  const clearSearchBtn = document.getElementById('btnClearSearchGlobal');
  if (clearSearchBtn) {
    clearSearchBtn.addEventListener('click', () => {
      if (typeof window.clearGlobalSearch === 'function') {
        window.clearGlobalSearch();
      }
    });
  }
});

let allProducts = [];
const visualMetaMap = new Map([
  ['ayurvedic-hair-oil', { cardTheme: 'dp-card--oil', archTheme: 'dp-card-arch', mediaMode: 'bottle', blend: 'multiply', multiplyLight: false, stageTone: 'light', sprigLight: false, displayImg: '/images/hair-oil-bottle.jpg', legacySrc: '/images/hair-oil.jpg' }],
  ['herbal-shampoo', { cardTheme: 'dp-card--shampoo', archTheme: 'dp-card-arch', mediaMode: 'bottle', blend: 'multiply', multiplyLight: true, stageTone: 'light', sprigLight: false, displayImg: '/images/shampoo-bottle.jpg', legacySrc: '/images/shampoo.jpg' }],
  ['orange-face-wash', { cardTheme: 'dp-card--facewash', archTheme: 'dp-card-arch', mediaMode: 'bottle', blend: 'multiply', multiplyLight: false, stageTone: 'light', sprigLight: false, displayImg: '/images/face-wash-bottle.jpg', legacySrc: '/images/face-wash.jpg' }],
  ['pure-aloe-vera-gel', { cardTheme: 'dp-card--aloe', archTheme: 'dp-card-arch dp-card-arch--emerald', mediaMode: 'cover', blend: 'normal', multiplyLight: false, stageTone: 'deep', sprigLight: true }],
  ['ayurvedic-ubtan', { cardTheme: 'dp-card--ubtan', archTheme: 'dp-card-arch dp-card-arch--olive', mediaMode: 'cover', blend: 'normal', multiplyLight: false, stageTone: 'deep', sprigLight: true }],
  ['ayurvedic-mehndi-kit', { cardTheme: 'dp-card--kit', archTheme: 'dp-card-arch', mediaMode: 'cover', blend: 'normal', multiplyLight: false, stageTone: 'light', sprigLight: false }],
  ['ayurvedic-mehndi', { cardTheme: 'dp-card--mehndi', archTheme: 'dp-card-arch', mediaMode: 'cover', blend: 'normal', multiplyLight: false, stageTone: 'light', sprigLight: false }]
]);

function resolveVisualMeta(product) {
  const pid = String(product?.id || '');
  const preset = visualMetaMap.get(pid) || {};
  const rawImg = String(product?.image || '');
  const normImg = rawImg.startsWith('/') || rawImg.startsWith('http') ? rawImg : `/${rawImg}`;
  const isLegacyBottlePhoto = Boolean(preset.legacySrc && normImg.toLowerCase().includes(preset.legacySrc.replace(/^\/images\//, '').toLowerCase()));
  const displaySource = (preset.displayImg && (!rawImg || isLegacyBottlePhoto)) ? preset.displayImg : (rawImg || '/images/hair-oil-bottle.jpg');
  const displayImg400 = preset.displayImg ? preset.displayImg.replace(/\.jpe?g$/i, '-400w.webp') : normImg.replace(/\.(jpe?g|png)$/i, '-400w.webp');
  return {
    cardTheme: preset.cardTheme || 'dp-card--default',
    archTheme: preset.archTheme || 'dp-card-arch',
    mediaMode: preset.mediaMode || 'cover',
    blend: preset.blend || 'normal',
    multiplyLight: Boolean(preset.multiplyLight),
    stageTone: preset.stageTone || 'light',
    sprigLight: Boolean(preset.sprigLight),
    displaySource,
    displayImg: displayImg400
  };
}

fetch('/data/catalog-meta.json?v=1.0')
  .then((r) => (r.ok ? r.json() : null))
  .then((data) => {
    if (data && Array.isArray(data.products)) {
      data.products.forEach((m) => {
        if (!m || !m.id) return;
        const prev = visualMetaMap.get(m.id) || {};
        visualMetaMap.set(m.id, {
          ...prev,
          cardTheme: m.cardTheme || prev.cardTheme,
          archTheme: m.archTheme || prev.archTheme,
          mediaMode: m.mediaMode || prev.mediaMode,
          blend: m.blend || prev.blend,
          multiplyLight: Boolean(m.multiplyLight),
          stageTone: m.stageTone || prev.stageTone,
          sprigLight: Boolean(m.sprigLight),
          displayImg: m.displayImgBase ? `${m.displayImgBase}.jpg` : prev.displayImg
        });
      });
      if (allProducts.length > 0 && window.UM_HOME_HERO?.syncProductPrices) {
        window.UM_HOME_HERO.syncProductPrices(allProducts);
      }
    }
  })
  .catch(() => {});

/* ==========================================================================
   PRODUCT CATALOG LOADER & SMOOTH POP INTERACTION
   ========================================================================== */
let activeCategory = 'all';
let activeQuery = '';

function getCartItems() {
  try {
    const parsed = JSON.parse(localStorage.getItem('umanarayani_cart') || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveCartItems(cart) {
  localStorage.setItem('umanarayani_cart', JSON.stringify(cart));
  updateCartBadge();
}

function getCartItemQuantity(productId) {
  const item = getCartItems().find((c) => c.id === productId);
  return item ? Number(item.quantity ?? item.qty ?? 1) || 0 : 0;
}

function buildSkeletonGridHtml(count = 4) {
  return Array.from({ length: count }).map(() => `
    <div class="product-skeleton-card" aria-hidden="true">
      <div class="skeleton-box skeleton-img"></div>
      <div class="skeleton-box skeleton-line"></div>
      <div class="skeleton-box skeleton-line short"></div>
      <div class="skeleton-box skeleton-btn"></div>
    </div>
  `).join('');
}

function renderCardPrimaryCtaHtml(product) {
  const inStock = product.inStock !== false && product.inStock !== 0;
  if (!inStock) {
    return `<button type="button" class="btn-card-add-cart" disabled>Out of Stock</button>`;
  }
  const qty = getCartItemQuantity(product.id);
  if (qty > 0) {
    return `
      <div class="card-qty-stepper" data-product-id="${escapeHtml(product.id)}">
        <button type="button" class="btn-card-qty-dec" data-product-id="${escapeHtml(product.id)}" aria-label="Decrease quantity of ${escapeHtml(product.name)}">&minus;</button>
        <span class="card-qty-val" aria-live="polite">${qty}</span>
        <button type="button" class="btn-card-qty-inc" data-product-id="${escapeHtml(product.id)}" aria-label="Increase quantity of ${escapeHtml(product.name)}">+</button>
      </div>
    `;
  }
  return `
    <button type="button" class="btn-card-add-cart" data-product-id="${escapeHtml(product.id)}">
      <i class="fa-solid fa-cart-plus" aria-hidden="true"></i> Add to Cart
    </button>
  `;
}

function updateCardCtaInDom(productId) {
  const product = allProducts.find((p) => p.id === productId);
  const slot = document.querySelector(`.product-card-cta-slot[data-product-id="${CSS.escape(productId)}"]`);
  if (!product || !slot) return;
  slot.innerHTML = renderCardPrimaryCtaHtml(product);
}

function adjustCardCartQty(productId, delta, sourceEl) {
  const product = allProducts.find((p) => p.id === productId);
  if (!product) return;
  if (delta > 0 && (product.inStock === false || product.inStock === 0)) {
    showToast(`${product.name} is currently out of stock`);
    return;
  }
  const cart = getCartItems();
  const idx = cart.findIndex((i) => i.id === productId);
  if (idx === -1 && delta > 0) {
    cart.push({
      id: product.id,
      name: product.name,
      price: Number(product.price),
      mrp: Number(product.mrp) || Number(product.price),
      image: product.image,
      volume: product.volume,
      quantity: 1
    });
    showToast(`Added ${product.name} to cart`);
  } else if (idx !== -1) {
    const nextQty = (Number(cart[idx].quantity ?? cart[idx].qty ?? 1) || 0) + delta;
    if (nextQty <= 0) {
      cart.splice(idx, 1);
      showToast('Removed from cart');
    } else {
      cart[idx].quantity = nextQty;
      showToast(`${product.name} quantity: ${nextQty}`);
    }
  }
  if (delta > 0 && sourceEl && window.UM_HOME_HERO?.flyLeafToCart) {
    window.UM_HOME_HERO.flyLeafToCart(sourceEl);
  }
  saveCartItems(cart);
  updateCardCtaInDom(productId);
  if (window.UM_HOME_HERO?.refreshQuickViewCta) {
    window.UM_HOME_HERO.refreshQuickViewCta();
  }
}

async function loadProducts(category = 'all', query = '') {
  activeCategory = category;
  activeQuery = query;
  const grid = document.getElementById('productsGrid');
  if (!grid) return;

  const mandalaSection = document.getElementById('mandalaShowcase');
  const searchBanner = document.getElementById('activeSearchBanner');
  const searchQueryText = document.getElementById('activeSearchQueryText');
  const searchCountEl = document.getElementById('activeSearchCount');
  const clearBtn = document.getElementById('searchClearBtn');

  if (query && query.trim()) {
    // Top Priority: When searching products, hide the hero herbs cycle so products appear at the TOP as first priority!
    if (mandalaSection) mandalaSection.style.display = 'none';
    if (searchBanner) searchBanner.style.display = 'flex';
    if (searchQueryText) searchQueryText.textContent = query.trim();
    if (clearBtn) clearBtn.style.display = 'inline-flex';
    const bClear = document.getElementById('bannerSearchClearBtn');
    const bInput = document.getElementById('bannerSearchInput');
    if (bInput && bInput.value !== query.trim()) bInput.value = query.trim();
    if (bClear) bClear.style.display = 'inline-flex';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } else {
    // Normal View: restore the revolving herbs cycle
    if (mandalaSection) mandalaSection.style.display = '';
    if (searchBanner) searchBanner.style.display = 'none';
    if (clearBtn) {
      const input = document.getElementById('globalSearchInput');
      if (!input || !input.value) clearBtn.style.display = 'none';
    }
  }

  grid.innerHTML = buildSkeletonGridHtml(4);

  try {
    let url = '/api/products';
    const params = new URLSearchParams();
    if (category && category !== 'all') params.append('category', category);
    if (query) params.append('search', query);
    if (params.toString()) url += `?${params.toString()}`;

    const res = await fetch(url);
    const data = await res.json();

    if (data.success && data.products) {
      allProducts = data.products;
      if (!category || category === 'all') {
        const bodyTab = document.querySelector('.cat-tab-btn[data-cat="body-care"]');
        if (bodyTab) {
          bodyTab.hidden = !data.products.some((p) => String(p.category || '').toLowerCase() === 'body-care');
        }
      }
      if (window.UM_SHARE?.registerProducts) window.UM_SHARE.registerProducts(data.products);
      if (window.UM_HOME_HERO?.syncProductPrices) window.UM_HOME_HERO.syncProductPrices(data.products);
      if (searchCountEl) searchCountEl.textContent = data.products.length;
      renderProductsGrid(data.products, query);
    } else {
      if (searchCountEl) searchCountEl.textContent = 0;
      grid.innerHTML = `<div style="grid-column: 1/-1; text-align: center; padding: 40px;">No products found in this category.</div>`;
    }
  } catch (err) {
    console.error("Failed to load products from API, falling back:", err);
    grid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; padding: 40px 20px; background: #FFF; border-radius: 16px; border: 1px solid var(--border-light);">
        <i class="fa-solid fa-circle-exclamation" style="font-size: 2rem; color: #C0392B; margin-bottom: 10px;"></i>
        <p style="font-weight: 700; color: var(--text-main); margin-bottom: 12px;">Could not load formulations right now.</p>
        <button type="button" class="btn-card-add-cart" data-action="retry-products" style="width:auto; min-width:160px; margin:0 auto;">
          <i class="fa-solid fa-rotate-right"></i> Try Again
        </button>
      </div>
    `;
  }
}

function renderProductsGrid(products) {
  const grid = document.getElementById('productsGrid');
  if (!grid) return;

  if (products.length === 0) {
    grid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; padding: 48px 20px; background: #FFF; border-radius: 16px; border: 1px dashed var(--border-light);">
        <i class="fa-solid fa-leaf" style="font-size: 2.2rem; color: var(--green-light); margin-bottom: 12px;"></i>
        <h3 style="font-size: 1.25rem; color: var(--green-primary);">No products match your search</h3>
        <p style="color: var(--text-muted); font-size: 0.92rem; margin-top: 6px;">Try adjusting your search terms or view all classical formulations.</p>
        <button type="button" class="btn-card-add-cart" data-action="reset-filters" style="width:auto; min-width:180px; margin: 16px auto 0;">Reset Filters</button>
      </div>
    `;
    return;
  }

  grid.innerHTML = products.map((product, index) => {
    const ratingVal = Number(product.rating);
    const ratingCountVal = Number(product.ratingCount);
    const hasRating = Number.isFinite(ratingVal) && ratingVal > 0 && Number.isFinite(ratingCountVal) && ratingCountVal > 0;
    const rawBadge = typeof product.badge === 'string' ? product.badge.trim() : '';
    const safeBadge = rawBadge && !/bestseller|amazon'?s choice/i.test(rawBadge) ? rawBadge : '';
    const productDetailUrl = `product.html?id=${encodeURIComponent(product.id)}`;
    const whatsappQuery = `Hello Umanarayni! I have a question regarding *${product.name}* (₹${product.price}). Could you please guide me?`;
    const whatsappUrl = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(whatsappQuery)}`;
    const showDiscount = Number(product.mrp) > Number(product.price) && Number(product.discountPercent) > 0;
    const visual = resolveVisualMeta(product);
    const imgCls = visual.mediaMode === 'bottle'
      ? `product-card-img dp-card-bottle-img dp-blend-${visual.blend}${visual.multiplyLight ? ' dp-blend-multiply--light' : ''}`
      : `product-card-img dp-card-cover-img dp-blend-${visual.blend}`;

    const imgAttrs = {
      className: imgCls,
      width: 320,
      height: 320,
      sizes: '(max-width: 767px) 46vw, (max-width: 1140px) 30vw, 280px',
      fetchpriority: index === 0 ? 'high' : undefined,
      loading: index >= 2 ? 'lazy' : undefined
    };
    const pictureMarkup = window.UM_IMG
      ? window.UM_IMG.pictureHtml(visual.displaySource, product.name, imgAttrs)
      : `<img src="${escapeHtml(visual.displaySource)}" alt="${escapeHtml(product.name)}" class="${imgCls}" width="320" height="320"${index >= 2 ? ' loading="lazy"' : ''}>`;

    return `
      <article class="product-card dp-card ${visual.cardTheme}" data-product-id="${escapeHtml(product.id)}" data-cat="${escapeHtml(product.category || '')}" data-product-url="${productDetailUrl}">
        ${safeBadge ? `<span class="product-badge-flag">${escapeHtml(safeBadge)}</span>` : ''}

        <button type="button" class="product-wishlist-btn" title="Add to Wishlist" aria-label="Save ${escapeHtml(product.name)} to Wishlist" data-product-id="${escapeHtml(product.id)}">
          <i class="fa-regular fa-heart" aria-hidden="true"></i>
        </button>

        <div class="dp-card-media">
          <div class="${visual.archTheme}" aria-hidden="true"></div>
          <a href="${productDetailUrl}" class="product-card-img-wrap" aria-label="View ${escapeHtml(product.name)} details">
            ${pictureMarkup}
            <span class="quick-view-overlay" aria-hidden="true">View Full Details &amp; Specs</span>
          </a>
          <svg class="dp-card-sprig${visual.sprigLight ? ' dp-card-sprig--light' : ''}" viewBox="0 0 80 80" aria-hidden="true"><use href="/images/herbs-sprite.svg#herb-corner-sprig"></use></svg>
          <button type="button" class="dp-quick-view-btn" data-qv-id="${escapeHtml(product.id)}" aria-label="Quick view ${escapeHtml(product.name)}">Quick view</button>
        </div>

        <div class="dp-card-body">
          <span class="dp-card-meta">${escapeHtml(product.category)} &bull; ${escapeHtml(product.volume || 'Ayurvedic')}</span>
          <div class="dp-card-title-row">
            <h3 class="dp-card-title">
              <a href="${productDetailUrl}" class="product-card-title-link">${escapeHtml(product.name)}</a>
            </h3>
            <button type="button" class="dp-share-ico-btn" data-share-id="${escapeHtml(product.id)}" data-share-name="${escapeHtml(product.name)}" aria-label="Share ${escapeHtml(product.name)}"${window.UM_SHARE && typeof window.UM_SHARE.isShareEnabled === 'function' && window.UM_SHARE.isShareEnabled() ? '' : ' hidden aria-hidden="true"'}>
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="18" cy="5" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="6" cy="12" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="19" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.3 10.9 15.7 6.2M8.3 13.1l7.4 4.7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
            </button>
          </div>

          ${hasRating ? `
            <div class="product-rating-row" aria-label="Rated ${ratingVal.toFixed(1)} out of 5 from ${ratingCountVal} verified review${ratingCountVal === 1 ? '' : 's'}">
              <span class="stars-group">&#9733;</span>
              <span class="rating-score">${ratingVal.toFixed(1)}</span>
              <span class="rating-count">(${ratingCountVal})</span>
            </div>
          ` : `
            <div class="product-rating-row product-no-reviews" hidden>
              <span>No reviews yet</span>
            </div>
          `}

          <div class="dp-herb-chips">
            ${(product.featuredIngredients || []).slice(0, 3).map(herb => `
              <span class="dp-herb-chip"><svg viewBox="0 0 20 20" aria-hidden="true"><use href="/images/herbs-sprite.svg#ico-chip-leaf"></use></svg>${escapeHtml(herb)}</span>
            `).join('')}
          </div>

          <div class="dp-card-foot">
            <div class="product-price-row">
              <span class="price-current">
                <span class="currency">₹</span>${escapeHtml(product.price)}
              </span>
              ${showDiscount ? `<span class="price-mrp">₹${escapeHtml(product.mrp)}</span>` : ''}
              ${showDiscount ? `<span class="discount-badge">-${Number(product.discountPercent)}%</span>` : ''}
            </div>

            <div class="product-card-cta-wrap">
              <div class="product-card-cta-slot" data-product-id="${escapeHtml(product.id)}">
                ${renderCardPrimaryCtaHtml(product)}
              </div>
              <div class="product-card-secondary-row">
                <button type="button" class="btn-card-quickview" data-qv-id="${escapeHtml(product.id)}" aria-label="Quick view ${escapeHtml(product.name)}">
                  <i class="fa-regular fa-eye" aria-hidden="true"></i> <span>Quick View</span>
                </button>
                <a href="${whatsappUrl}" target="_blank" rel="noopener noreferrer" class="btn-card-whatsapp" title="WhatsApp Herbal Support (+91 8641033514)" aria-label="Inquire on WhatsApp about ${escapeHtml(product.name)}">
                  <i class="fa-brands fa-whatsapp" aria-hidden="true"></i> <span class="desktop-only-label">WhatsApp</span>
                </a>
                <button type="button" class="btn-card-ai" data-product-id="${escapeHtml(product.id)}" data-product-name="${escapeHtml(product.name)}" title="Ask AI Vaidya about ${escapeHtml(product.name)}" aria-label="Ask AI Vaidya about ${escapeHtml(product.name)}">
                  <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> <span>AI</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

// Event Delegation for Products Grid: handles Add to Cart, Qty Stepper, Wishlist, Reset, Retry, and AI query
function setupProductsGridEvents() {
  const grid = document.getElementById('productsGrid');
  if (!grid || grid.dataset.eventsBound) return;
  grid.dataset.eventsBound = 'true';

  grid.addEventListener('click', (event) => {
    // 0a. Retry Load Button
    const retryBtn = event.target.closest('[data-action="retry-products"]');
    if (retryBtn) {
      event.preventDefault();
      loadProducts(activeCategory, activeQuery);
      return;
    }

    // 0b. Add to Cart & Inline Qty Stepper
    const addCartBtn = event.target.closest('.btn-card-add-cart');
    if (addCartBtn && addCartBtn.getAttribute('data-product-id')) {
      event.preventDefault();
      event.stopPropagation();
      adjustCardCartQty(addCartBtn.getAttribute('data-product-id'), 1, addCartBtn);
      return;
    }

    const incBtn = event.target.closest('.btn-card-qty-inc');
    if (incBtn) {
      event.preventDefault();
      event.stopPropagation();
      adjustCardCartQty(incBtn.getAttribute('data-product-id'), 1, incBtn);
      return;
    }

    const decBtn = event.target.closest('.btn-card-qty-dec');
    if (decBtn) {
      event.preventDefault();
      event.stopPropagation();
      adjustCardCartQty(decBtn.getAttribute('data-product-id'), -1, decBtn);
      return;
    }

    // 1. Reset Filters Button
    const resetBtn = event.target.closest('[data-action="reset-filters"]');
    if (resetBtn) {
      event.preventDefault();
      document.querySelectorAll('.cat-tab-btn').forEach((t) => {
        t.classList.toggle('active', t.getAttribute('data-cat') === 'all');
      });
      loadProducts('all');
      return;
    }

    // 2. Wishlist Button
    const wishlistBtn = event.target.closest('.product-wishlist-btn');
    if (wishlistBtn) {
      event.preventDefault();
      event.stopPropagation();
      const pId = wishlistBtn.getAttribute('data-product-id');
      toggleWishlistBtn(wishlistBtn, pId);
      return;
    }

    // 3. Ask AI Button
    const aiBtn = event.target.closest('.btn-card-ai');
    if (aiBtn) {
      event.preventDefault();
      event.stopPropagation();
      const pName = aiBtn.getAttribute('data-product-name');
      const pId = aiBtn.getAttribute('data-product-id');
      openAiForProduct(event, pName, pId);
      return;
    }

    // 4. Native links, Quick View, Share & interactive buttons (never trigger card navigation)
    if (event.target.closest('a, [data-qv-id], [data-share-id]')) {
      return;
    }

    // 5. Any click on the card body: navigate to product page!
    const card = event.target.closest('.product-card');
    if (card) {
      const url = card.getAttribute('data-product-url');
      if (url) {
        window.location.href = url;
      }
    }
  });
}

function toggleWishlistBtn(btn, productId) {
  const icon = btn.querySelector('i');
  if (!icon) return;
  if (icon.classList.contains('fa-regular')) {
    icon.classList.remove('fa-regular');
    icon.classList.add('fa-solid');
    icon.style.color = '#E74C3C';
    showToast("Added to your Herbal Wishlist 🌿");
  } else {
    icon.classList.remove('fa-solid');
    icon.classList.add('fa-regular');
    icon.style.color = '';
    showToast("Removed from Wishlist");
  }
}

window.toggleWishlist = function(event, productId) {
  if (event && event.stopPropagation) event.stopPropagation();
  const btn = event.currentTarget || (event.target && event.target.closest('.product-wishlist-btn'));
  if (btn) toggleWishlistBtn(btn, productId);
};

// Quick AI trigger for a specific product (opens full-dvh bottom sheet directly)
window.openAiForProduct = function(event, prodName, prodId) {
  if (event && event.stopPropagation) event.stopPropagation();
  const promptText = `Tell me about the key benefits and herbs in ${prodName}`;
  if (typeof window.openAiFloatingSheet === 'function') {
    window.openAiFloatingSheet(promptText);
    return;
  }
  const sanctuary = document.getElementById('aiSanctuarySection');
  if (sanctuary) {
    sanctuary.scrollIntoView({ behavior: 'smooth' });
    const input = document.getElementById('aiInputField');
    if (input) {
      input.value = promptText;
      setTimeout(() => {
        const sendBtn = document.getElementById('aiSendBtn');
        if (sendBtn) sendBtn.click();
      }, 700);
    }
  }
};

// Clicking the card body opens the Amazon-style detail page
window.handleCardClick = function(event, url) {
  if (event && (event.target.closest('a') || event.target.closest('button'))) {
    return;
  }
  window.location.href = url;
};

/* ==========================================================================
   REAL-TIME ACTUAL ACTIVE USERS TRACKER (SSE & Polling)
   ========================================================================== */
function getClientSessionId() {
  let sid = sessionStorage.getItem('umanarayani_session_id');
  if (!sid) {
    sid = 'sess_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now();
    sessionStorage.setItem('umanarayani_session_id', sid);
  }
  return sid;
}

function setupActiveUsersTracker() {
  const activeCountEl = document.getElementById('liveUsersCount');
  if (!activeCountEl) return;
  const pillEl = activeCountEl.closest('.live-users-pill');
  if (pillEl && (pillEl.hasAttribute('hidden') || window.getComputedStyle(pillEl).display === 'none')) {
    return;
  }

  const sessionId = getClientSessionId();

  // Connect to live Server-Sent Events stream
  if (window.EventSource) {
    try {
      const evtSource = new EventSource(`/api/users/stream?sessionId=${encodeURIComponent(sessionId)}`);
      evtSource.onmessage = function(e) {
        try {
          const data = JSON.parse(e.data);
          if (data && typeof data.activeUsers === 'number') {
            updateUserDisplay(data.activeUsers, data.totalUsers);
          }
        } catch (err) {}
      };
      evtSource.onerror = function() {
        evtSource.close();
        startPollingActiveUsers(sessionId);
      };
      return;
    } catch (e) {
      startPollingActiveUsers(sessionId);
    }
  } else {
    startPollingActiveUsers(sessionId);
  }
}

function startPollingActiveUsers(sessionId) {
  const fetchCount = async () => {
    try {
      const res = await fetch(`/api/users/active?sessionId=${encodeURIComponent(sessionId)}`);
      const data = await res.json();
      if (data && data.success && typeof data.activeUsers === 'number') {
        updateUserDisplay(data.activeUsers, data.totalUsers);
      }
    } catch (err) {}
  };

  fetchCount();
  setInterval(fetchCount, 5000);
}

function updateUserDisplay(activeCount, totalCount) {
  const countEl = document.getElementById('liveUsersCount');
  if (countEl && typeof activeCount === 'number') {
    countEl.textContent = activeCount;
  }
  const totalEl = document.getElementById('totalUsersCount');
  if (totalEl && totalCount !== undefined && totalCount !== null) {
    totalEl.textContent = typeof totalCount === 'number' ? totalCount.toLocaleString('en-IN') : String(totalCount);
  }
  const bannerEl = document.getElementById('liveUsersBannerCount');
  if (bannerEl && typeof activeCount === 'number') {
    bannerEl.textContent = activeCount;
  }
}

/* ==========================================================================
   WHATSAPP CONSULTATION DRAWER (+918641033514)
   ========================================================================== */
function setupWhatsAppWidget() {
  const bubble = document.querySelector('.whatsapp-floating-bubble');
  const toggleBtn = document.getElementById('whatsappFloatingBtn');
  const teaser = document.getElementById('whatsappTeaser');
  const modal = document.getElementById('whatsappModal');
  const closeBtn = document.getElementById('btnCloseWaModal');
  const sendBtn = document.getElementById('btnWaSend');
  const input = document.getElementById('waInput');

  // Scroll-direction & virtual-keyboard auto-hide for compact corner FAB
  if (bubble) {
    let lastY = window.scrollY || 0;
    window.addEventListener('scroll', () => {
      const curY = window.scrollY || 0;
      const modalOpen = modal && modal.classList.contains('active');
      if (modalOpen) return;
      if (curY < 160) {
        bubble.classList.remove('fab-visible');
        bubble.classList.remove('fab-hidden');
      } else if (curY > lastY + 8) {
        bubble.classList.add('fab-hidden');
        bubble.classList.remove('fab-visible');
      } else if (curY < lastY - 8) {
        bubble.classList.remove('fab-hidden');
        bubble.classList.add('fab-visible');
      }
      lastY = curY;
    }, { passive: true });

    const baselineH = window.innerHeight;
    document.addEventListener('focusin', (e) => {
      if (e.target && e.target.matches('input, textarea, select')) {
        document.body.classList.add('keyboard-open');
      }
    });
    document.addEventListener('focusout', () => {
      setTimeout(() => {
        const active = document.activeElement;
        if (!active || !active.matches('input, textarea, select')) {
          document.body.classList.remove('keyboard-open');
        }
      }, 150);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', () => {
        if (window.visualViewport.height < baselineH * 0.78) {
          document.body.classList.add('keyboard-open');
        } else {
          document.body.classList.remove('keyboard-open');
        }
      });
    }
  }

  if (!modal) return;

  const openDrawer = () => {
    modal.classList.add('active');
    if (teaser) teaser.style.display = 'none';
  };

  const closeDrawer = () => {
    modal.classList.remove('active');
  };

  if (toggleBtn) toggleBtn.addEventListener('click', () => {
    modal.classList.contains('active') ? closeDrawer() : openDrawer();
  });

  if (teaser) teaser.addEventListener('click', openDrawer);
  if (closeBtn) closeBtn.addEventListener('click', closeDrawer);

  // Quick Questions
  document.querySelectorAll('.quick-q-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const text = btn.getAttribute('data-query');
      const url = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(text)}`;
      window.open(url, '_blank');
      closeDrawer();
    });
  });

  // Custom Input
  const sendCustomMessage = () => {
    const val = input.value.trim();
    if (!val) return;
    const url = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(val)}`;
    window.open(url, '_blank');
    input.value = '';
    closeDrawer();
  };

  if (sendBtn) sendBtn.addEventListener('click', sendCustomMessage);
  if (input) {
    input.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') sendCustomMessage();
    });
  }
}

/* ==========================================================================
   USER STATE & HEADER MANAGEMENT
   ========================================================================== */
function updateUserHeaderButton(user) {
  const signinBtn = document.getElementById('headerSignInBtn');
  if (!signinBtn) return;

  if (user && user.name) {
    const firstName = user.name.split(' ')[0];
    const safeAvatar = (user.avatar && user.avatar !== '?' && !user.avatar.includes('?')) ? user.avatar : '🌿';
    signinBtn.innerHTML = `
      <span style="font-size: 1rem;">${safeAvatar}</span>
      <span class="user-btn-name">${escapeHtml(firstName)}</span>
    `;
    signinBtn.href = "signin.html";
    signinBtn.title = `${user.name} (${user.dosha || 'Ayurvedic Profile'}) — Click to view profile / logout`;
    signinBtn.classList.add('logged-in');
  } else {
    signinBtn.innerHTML = `<i class="fa-regular fa-user"></i> <span>Sign In</span>`;
    signinBtn.href = "signin.html";
    signinBtn.title = "Sign In / Register";
    signinBtn.classList.remove('logged-in');
  }
}

async function checkUserState() {
  const localUser = JSON.parse(localStorage.getItem('umanarayani_user') || 'null');
  updateUserHeaderButton(localUser);

  try {
    const res = await fetch('/api/auth/me', { credentials: 'include' });
    const data = await res.json();
    if (data && data.authenticated && data.user) {
      localStorage.setItem('umanarayani_user', JSON.stringify(data.user));
      updateUserHeaderButton(data.user);
    } else if (data && !data.authenticated && !localUser) {
      updateUserHeaderButton(null);
    }
  } catch (e) {}
}

/* ==========================================================================
   CATEGORY TABS & SEARCH
   ========================================================================== */
function setupCategoryTabs() {
  const tabs = document.querySelectorAll('.cat-tab-btn');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const cat = tab.getAttribute('data-cat');
      loadProducts(cat);
    });
  });
}

function setupSearch() {
  const input = document.getElementById('globalSearchInput');
  const mobileInput = document.getElementById('mobileSearchInput');
  const bannerInput = document.getElementById('bannerSearchInput');
  const drawerInput = document.getElementById('drawerSearchInput');
  const clearBtn = document.getElementById('searchClearBtn');
  const mobileClearBtn = document.getElementById('mobileSearchClearBtn');
  const bannerClearBtn = document.getElementById('bannerSearchClearBtn');
  const drawerClearBtn = document.getElementById('drawerSearchClearBtn');
  const dropdown = document.getElementById('searchResultsDropdown');
  if (!input && !mobileInput && !bannerInput) return;

  let debounceTimer;

  function syncInputs(val) {
    if (input && input.value !== val) input.value = val;
    if (mobileInput && mobileInput.value !== val) mobileInput.value = val;
    if (bannerInput && bannerInput.value !== val) bannerInput.value = val;
    if (drawerInput && drawerInput.value !== val) drawerInput.value = val;
    const disp = val ? 'inline-flex' : 'none';
    if (clearBtn) clearBtn.style.display = disp;
    if (mobileClearBtn) mobileClearBtn.style.display = disp;
    if (bannerClearBtn) bannerClearBtn.style.display = disp;
    if (drawerClearBtn) drawerClearBtn.style.display = disp;
  }

  function handleQueryInput(rawVal) {
    const q = rawVal.trim();
    syncInputs(rawVal);

    clearTimeout(debounceTimer);
    if (!q) {
      if (dropdown) dropdown.style.display = 'none';
      const mandalaSection = document.getElementById('mandalaShowcase');
      if (mandalaSection) mandalaSection.style.display = '';
      loadProducts('all', '');
      return;
    }

    const mandalaSection = document.getElementById('mandalaShowcase');
    if (mandalaSection) mandalaSection.style.display = 'none';

    debounceTimer = setTimeout(async () => {
      loadProducts('all', q);
      if (input && document.activeElement === input) {
        try {
          const res = await fetch(`/api/products?search=${encodeURIComponent(q)}`);
          const data = await res.json();
          const products = (data && data.success && data.products) ? data.products : [];
          renderSearchDropdown(products, q);
        } catch (err) {
          console.error("Search dropdown error:", err);
        }
      }
    }, 180);
  }

  if (input) {
    input.addEventListener('input', (e) => handleQueryInput(e.target.value));
    input.addEventListener('focus', () => {
      const q = input.value.trim();
      if (q && dropdown && dropdown.innerHTML.trim()) {
        dropdown.style.display = 'block';
      }
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const q = input.value.trim();
        if (dropdown) dropdown.style.display = 'none';
        if (q) loadProducts('all', q);
      } else if (e.key === 'Escape') {
        if (dropdown) dropdown.style.display = 'none';
      }
    });
  }

  if (mobileInput) {
    mobileInput.addEventListener('input', (e) => handleQueryInput(e.target.value));
    mobileInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const q = mobileInput.value.trim();
        if (q) {
          loadProducts('all', q);
          mobileInput.blur();
        }
      }
    });
  }

  if (bannerInput) {
    bannerInput.addEventListener('input', (e) => handleQueryInput(e.target.value));
    bannerInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const q = bannerInput.value.trim();
        if (q) {
          loadProducts('all', q);
          bannerInput.blur();
        }
      }
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      clearGlobalSearch();
      if (input) input.focus();
    });
  }
  if (mobileClearBtn) {
    mobileClearBtn.addEventListener('click', () => {
      clearGlobalSearch();
      if (mobileInput) mobileInput.focus();
    });
  }
  if (bannerClearBtn) {
    bannerClearBtn.addEventListener('click', () => {
      clearGlobalSearch();
      if (input) input.focus();
      else if (mobileInput) mobileInput.focus();
    });
  }

  // Restore cycle when clicking top nav "Home" or "Herbal Core"
  document.querySelectorAll('a[href="index.html"], a[href="#mandalaShowcase"]').forEach(link => {
    link.addEventListener('click', () => {
      if (input && input.value) {
        clearGlobalSearch();
      }
    });
  });

  // Close dropdown on click outside
  document.addEventListener('click', (e) => {
    if (dropdown && !e.target.closest('.search-bar-wrap')) {
      dropdown.style.display = 'none';
    }
  });
}

function renderSearchDropdown(products, query) {
  const dropdown = document.getElementById('searchResultsDropdown');
  if (!dropdown) return;

  if (products.length === 0) {
    dropdown.innerHTML = `
      <div class="search-dropdown-empty">
        <i class="fa-solid fa-leaf" style="font-size: 1.6rem; color: var(--green-light); margin-bottom: 8px; display:block;"></i>
        <span>No products found matching "<strong>${escapeHtml(query)}</strong>"</span>
        <div style="margin-top: 6px; font-size: 0.75rem; color: #888;">Try searching: Hair Oil, Shampoo, or Face Wash</div>
      </div>
    `;
    dropdown.style.display = 'block';
    return;
  }

  const itemsHtml = products.map(p => {
    const rVal = Number(p.rating);
    const rCnt = Number(p.ratingCount);
    const hasRating = Number.isFinite(rVal) && rVal > 0 && Number.isFinite(rCnt) && rCnt > 0;
    return `
    <a href="product.html?id=${encodeURIComponent(p.id)}" class="search-dropdown-item">
      <img src="${escapeHtml(p.image)}" class="search-item-thumb" alt="${escapeHtml(p.name)}">
      <div class="search-item-info">
        <span class="search-item-name">${highlightMatch(p.name, query)}</span>
        <div class="search-item-cat">
          <span>🌿 ${escapeHtml(p.category)}</span>
          ${hasRating ? `<span>&bull;</span><span>★ ${escapeHtml(rVal.toFixed(1))} (${escapeHtml(rCnt)})</span>` : '<span>&bull;</span><span>No reviews yet</span>'}
        </div>
      </div>
      <div class="search-item-price">₹${escapeHtml(p.price)}</div>
    </a>
  `;
  }).join('');

  dropdown.innerHTML = `
    <div class="search-dropdown-header">
      <span>Suggested Ayurvedic Products</span>
      <span style="color:var(--gold-deep);">${products.length} found</span>
    </div>
    ${itemsHtml}
    <div class="search-dropdown-footer" id="searchDropdownViewAll">
      View all in product catalog &darr;
    </div>
  `;
  dropdown.style.display = 'block';

  const viewAllBtn = document.getElementById('searchDropdownViewAll');
  if (viewAllBtn) {
    viewAllBtn.addEventListener('click', () => {
      scrollToProductsAndFilter(query);
    });
  }
}

function scrollToProductsAndFilter(query) {
  const dropdown = document.getElementById('searchResultsDropdown');
  if (dropdown) dropdown.style.display = 'none';
  loadProducts('all', query);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

window.clearGlobalSearch = function() {
  const input = document.getElementById('globalSearchInput');
  if (input) input.value = '';
  const mobileInput = document.getElementById('mobileSearchInput');
  if (mobileInput) mobileInput.value = '';
  const bannerInput = document.getElementById('bannerSearchInput');
  if (bannerInput) bannerInput.value = '';
  const drawerInput = document.getElementById('drawerSearchInput');
  if (drawerInput) drawerInput.value = '';
  const clearBtn = document.getElementById('searchClearBtn');
  if (clearBtn) clearBtn.style.display = 'none';
  const mobileClearBtn = document.getElementById('mobileSearchClearBtn');
  if (mobileClearBtn) mobileClearBtn.style.display = 'none';
  const bannerClearBtn = document.getElementById('bannerSearchClearBtn');
  if (bannerClearBtn) bannerClearBtn.style.display = 'none';
  const drawerClearBtn = document.getElementById('drawerSearchClearBtn');
  if (drawerClearBtn) drawerClearBtn.style.display = 'none';
  const dropdown = document.getElementById('searchResultsDropdown');
  if (dropdown) dropdown.style.display = 'none';
  const searchBanner = document.getElementById('activeSearchBanner');
  if (searchBanner) searchBanner.style.display = 'none';

  // Restore the revolving herbs cycle!
  const mandalaSection = document.getElementById('mandalaShowcase');
  if (mandalaSection) mandalaSection.style.display = '';

  // Reset category tabs to 'All'
  const tabs = document.querySelectorAll('.cat-tab-btn');
  tabs.forEach(t => {
    if (t.getAttribute('data-cat') === 'all') t.classList.add('active');
    else t.classList.remove('active');
  });

  loadProducts('all', '');
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

function highlightMatch(text, query) {
  if (!query) return escapeHtml(text);
  const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return escapeHtml(text).replace(regex, '<strong style="color:var(--green-sage); background:rgba(197,160,89,0.18); padding:0 2px; border-radius:2px;">$1</strong>');
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/* ==========================================================================
   CART SYSTEM & TOAST
   ========================================================================== */
function updateCartBadge() {
  const cart = getCartItems();
  const count = cart.reduce((sum, item) => sum + (Number(item.quantity ?? item.qty ?? 1) || 0), 0);
  const badge = document.getElementById('cartBadgeCount');
  if (badge) {
    badge.textContent = count;
    badge.style.display = count > 0 ? 'flex' : 'none';
  }
  const drawerBadge = document.getElementById('mobileDrawerCartCount');
  if (drawerBadge) drawerBadge.textContent = String(count);
}

function showToast(message) {
  let toast = document.getElementById('ayurToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'ayurToast';
    toast.style.cssText = `
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%) translateY(50px);
      background: #1B4332;
      color: #FFF;
      padding: 12px 24px;
      border-radius: 9999px;
      font-size: 0.9rem;
      font-weight: 600;
      box-shadow: 0 10px 30px rgba(0,0,0,0.25);
      border: 1px solid var(--gold-primary);
      z-index: 2000;
      opacity: 0;
      transition: all 0.3s cubic-bezier(0.34, 1.56, 0.64, 1);
      display: flex;
      align-items: center;
      gap: 8px;
    `;
    document.body.appendChild(toast);
  }

  toast.innerHTML = `<i class="fa-solid fa-circle-check" style="color: #2ECC71;"></i> <span>${escapeHtml(message)}</span>`;
  toast.style.opacity = '1';
  toast.style.transform = 'translateX(-50%) translateY(0)';

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(-50%) translateY(50px)';
  }, 2800);
}

window.showToast = showToast;
window.updateCartBadge = updateCartBadge;
window.UM_HOME_CATALOG = {
  filterCategory(cat) {
    const cleanCat = cat || 'all';
    document.querySelectorAll('.cat-tab-btn').forEach((t) => {
      t.classList.toggle('active', t.getAttribute('data-cat') === cleanCat);
    });
    loadProducts(cleanCat);
  },
  adjustCartQty: adjustCardCartQty,
  getProductById(id) {
    return allProducts.find((p) => String(p.id) === String(id)) || null;
  },
  getCartQty: getCartItemQuantity,
  resolveVisualMeta
};
