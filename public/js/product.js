/**
 * UMANARAYNI AYURVEDA — AMAZON-STYLE PRODUCT DETAIL PAGE SCRIPT
 * Features interactive image loupe zoom lens, delivery pincode calculator,
 * quantity selector, buy box, tabs navigation, reviews, and direct WhatsApp query.
 */

const WHATSAPP_NUMBER = "918641033514";

document.addEventListener('DOMContentLoaded', () => {
  const urlParams = new URLSearchParams(window.location.search);
  const productId = urlParams.get('id') || 'ayurvedic-hair-oil';

  loadShippingConfig();
  loadProductDetails(productId);
  setupPincodeChecker();
  setupTabs();
  setupReviewForm(productId);
  updateCartBadge();
  setupActiveUsersTracker();
  checkUserState();
  setupSearch();

  const askAiBtn = document.getElementById('btnAskAiAboutProduct');
  if (askAiBtn) {
    askAiBtn.addEventListener('click', () => {
      if (window.innerWidth <= 767 && typeof window.openAiFloatingSheet === 'function') {
        const title = currentProduct ? currentProduct.name : 'this formulation';
        window.openAiFloatingSheet(`Tell me how to use ${title} and its key botanical benefits.`);
        return;
      }
      const aiTabBtn = document.querySelector('[data-target="tabAiConsultant"]');
      if (aiTabBtn) {
        aiTabBtn.click();
        aiTabBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => {
          const inp = document.getElementById('prodAiInput');
          if (inp) inp.focus();
        }, 500);
      }
    });
  }

  // Hide sticky mobile action bar when typing inside inputs
  document.addEventListener('focusin', (e) => {
    if (e.target && e.target.matches('input, textarea, select')) {
      document.body.classList.add('keyboard-open');
    }
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      const a = document.activeElement;
      if (!a || !a.matches('input, textarea, select')) {
        document.body.classList.remove('keyboard-open');
      }
    }, 150);
  });

  // Attach back button listeners without inline onclick
  document.querySelectorAll('#floatingBackBtn, .btn-back-to-store, .breadcrumb-back-pill').forEach(btn => {
    btn.addEventListener('click', handleSmartBack);
  });
});

let currentProduct = null;
let freeShippingThreshold = 999;
let standardShippingFee = 100;

async function loadShippingConfig() {
  try {
    const res = await fetch('/api/config');
    const cfg = await res.json();
    if (window.UM_SHARE && typeof window.UM_SHARE.setShareEnabled === 'function') {
      window.UM_SHARE.setShareEnabled(Boolean(cfg && cfg.shareEnabled), { fromConfig: true });
    }
    if (cfg && Number.isFinite(Number(cfg.freeShippingThreshold))) {
      freeShippingThreshold = Number(cfg.freeShippingThreshold);
    }
    if (cfg && Number.isFinite(Number(cfg.shippingFee))) {
      standardShippingFee = Number(cfg.shippingFee);
    }
    const resultMsg = document.getElementById('pincodeResultMsg');
    if (resultMsg && !document.getElementById('pincodeInput')?.value) {
      resultMsg.textContent = 'Enter your 6-digit PIN code to check estimated dispatch & delivery.';
    }
    const deliveryFeeRule = document.getElementById('tabDeliveryFeeRule');
    if (deliveryFeeRule) {
      deliveryFeeRule.textContent = `Free standard delivery on orders ₹${freeShippingThreshold} and above; ₹${standardShippingFee} flat fee below ₹${freeShippingThreshold}.`;
    }
  } catch (_) {}
}

async function loadProductDetails(productId) {
  try {
    const res = await fetch(`/api/products/${productId}`);
    const data = await res.json();

    if (!data.success || !data.product) {
      document.getElementById('productDetailContainer').innerHTML = `
        <div style="text-align: center; padding: 60px;">
          <h2>Product not found</h2>
          <p><a href="index.html" style="color: #2D6A4F; text-decoration: underline;">Return to Umanarayni Homepage</a></p>
        </div>
      `;
      return;
    }

    currentProduct = data.product;
    injectLcpPreload(currentProduct.image);
    renderProductPage(currentProduct);
    loadReviews(productId);
    loadReviewEligibility(productId);
    loadRelatedProducts(currentProduct);
  } catch (err) {
    console.error("Error loading product:", err);
  }
}

function updateProductJsonLd(p) {
  if (!p) return;
  const rScore = Number(p.rating);
  const rCount = Number(p.ratingCount);
  const hasRealReviews = Number.isFinite(rScore) && rScore > 0 && Number.isFinite(rCount) && rCount > 0;

  const imgUrl = p.image
    ? (String(p.image).startsWith('http') ? p.image : new URL(p.image.startsWith('/') ? p.image : `/${p.image}`, window.location.origin).href)
    : undefined;

  const ld = {
    '@context': 'https://schema.org/',
    '@type': 'Product',
    name: p.name,
    description: p.shortDescription || p.description || '',
    sku: p.id,
    brand: {
      '@type': 'Brand',
      name: 'UMANARAYNI'
    },
    offers: {
      '@type': 'Offer',
      priceCurrency: 'INR',
      price: String(p.price),
      availability: (p.inStock !== false && p.inStock !== 0)
        ? 'https://schema.org/InStock'
        : 'https://schema.org/OutOfStock',
      url: window.location.href
    }
  };
  if (imgUrl) ld.image = imgUrl;
  if (hasRealReviews) {
    ld.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: Number(rScore.toFixed(2)),
      reviewCount: rCount
    };
  }

  let script = document.getElementById('productJsonLd');
  if (!script) {
    script = document.createElement('script');
    script.id = 'productJsonLd';
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(ld);
}

function renderProductPage(p) {
  // Page Title & Structured Data (never emit aggregateRating unless real reviews exist)
  document.title = `${p.name} — Umanarayni Ayurveda`;
  updateProductJsonLd(p);

  // Breadcrumbs
  document.getElementById('breadcrumbCategory').textContent = p.category;
  document.getElementById('breadcrumbProduct').textContent = p.name;

  // Title, Share Control & Subtitle
  document.getElementById('productTitle').textContent = p.name;
  document.getElementById('productSubtitle').textContent = p.subtitle || '';
  const shareBtn = document.getElementById('productShareBtn');
  if (shareBtn) {
    shareBtn.setAttribute('data-share-id', p.id);
    shareBtn.setAttribute('data-share-name', p.name);
    shareBtn.setAttribute('aria-label', `Share ${p.name}`);
    const shareOn = Boolean(window.UM_SHARE && typeof window.UM_SHARE.isShareEnabled === 'function' && window.UM_SHARE.isShareEnabled());
    shareBtn.hidden = !shareOn;
    shareBtn.setAttribute('aria-hidden', shareOn ? 'false' : 'true');
  }
  if (window.UM_SHARE) {
    window.UM_SHARE.registerProducts([p]);
    if (typeof window.UM_SHARE.applyShareVisibility === 'function') {
      window.UM_SHARE.applyShareVisibility();
    }
  }

  // Rating Stars (strictly data-driven; hide stars cleanly and show product prompt when 0 reviews)
  const ratingBar = document.getElementById('amazonRatingBar');
  const starTextEl = document.getElementById('starRatingText');
  const starsEl = document.getElementById('starsContainer');
  const countLinkEl = document.getElementById('ratingsCountLink');
  const badgeEl = document.getElementById('productChoiceBadge');
  const rScore = Number(p.rating);
  const rCount = Number(p.ratingCount);
  const hasRealReviews = Number.isFinite(rScore) && rScore > 0 && Number.isFinite(rCount) && rCount > 0;
  const rawBadge = typeof p.badge === 'string' ? p.badge.trim() : '';
  const safeBadge = rawBadge && !/bestseller|amazon'?s choice/i.test(rawBadge) ? rawBadge : '';

  if (ratingBar) {
    ratingBar.classList.remove('rating-placeholder');
    ratingBar.style.display = 'flex';
    ratingBar.style.visibility = 'visible';

    if (hasRealReviews) {
      const starsHtml = '★'.repeat(Math.floor(rScore)) + (rScore % 1 !== 0 ? '½' : '');
      if (starTextEl) {
        starTextEl.style.display = '';
        starTextEl.textContent = rScore.toFixed(1);
      }
      if (starsEl) {
        starsEl.style.display = '';
        starsEl.textContent = starsHtml;
      }
      if (countLinkEl) {
        countLinkEl.textContent = `${rCount} verified review${rCount === 1 ? '' : 's'}`;
      }
    } else {
      if (starTextEl) {
        starTextEl.textContent = '';
        starTextEl.style.display = 'none';
      }
      if (starsEl) {
        starsEl.textContent = '';
        starsEl.style.display = 'none';
      }
      if (countLinkEl) {
        countLinkEl.innerHTML = 'No reviews yet &bull; <strong>Be the first to review</strong>';
      }
    }

    if (badgeEl) {
      if (safeBadge) {
        badgeEl.style.display = 'inline-block';
        badgeEl.textContent = safeBadge;
      } else {
        badgeEl.style.display = 'none';
      }
    }
  }

  // Price & MRP (data-driven; only show discount when mrp > price)
  const priceNum = Number(p.price);
  const mrpNum = Number(p.mrp);
  const hasDiscount = Number.isFinite(mrpNum) && mrpNum > priceNum;
  const discPct = hasDiscount ? Math.round(((mrpNum - priceNum) / mrpNum) * 100) : 0;

  const dealFlag = document.getElementById('dealFlagBadge');
  const dealDiscEl = document.getElementById('dealDiscount');
  const mrpLine = document.getElementById('mrpLine');
  const mrpPriceEl = document.getElementById('mrpPrice');
  const savEl = document.getElementById('savingsAmount');

  document.getElementById('dealPrice').textContent = priceNum;
  document.getElementById('buyBoxPrice').textContent = `₹${priceNum}.00`;

  if (hasDiscount && discPct > 0) {
    if (dealFlag) dealFlag.style.display = 'inline-block';
    if (dealDiscEl) dealDiscEl.textContent = `-${discPct}%`;
    if (mrpLine) mrpLine.style.display = 'block';
    if (mrpPriceEl) mrpPriceEl.textContent = `₹${mrpNum}`;
    if (savEl) savEl.textContent = ` • You Save: ₹${mrpNum - priceNum} (${discPct}%)`;
  } else {
    if (dealFlag) dealFlag.style.display = 'none';
    if (dealDiscEl) dealDiscEl.textContent = '';
    if (mrpLine) mrpLine.style.display = 'none';
    if (savEl) savEl.textContent = '';
  }

  // Gallery (Desktop Zoom Stage + Mobile Scroll-Snap Slides & Dots + Video Poster Support)
  const mainImg = document.getElementById('mainStageImg');
  const thumbsCol = document.getElementById('galleryThumbsCol');
  const galleryImgs = p.gallery && p.gallery.length ? p.gallery : [p.image];
  let activeStageMedia = p.image;
  const isMobileViewport = () => window.innerWidth <= 767;

  const ensureDesktopMedia = (mediaUrl) => {
    if (!isMobileViewport() && mediaUrl) {
      setDesktopStageMedia(mediaUrl, p.name);
    } else if (mainImg) {
      mainImg.alt = p.name;
    }
  };

  ensureDesktopMedia(p.image);

  const renderThumbs = () => {
    if (!thumbsCol || thumbsCol.dataset.renderedProductId === String(p.id)) return;
    if (isMobileViewport()) {
      thumbsCol.innerHTML = '';
      return;
    }
    thumbsCol.dataset.renderedProductId = String(p.id);
    thumbsCol.innerHTML = galleryImgs.map((img, idx) => {
      const thumbPic = window.UM_IMG
        ? window.UM_IMG.pictureHtml(img, `${p.name} view ${idx + 1}`, { width: 58, height: 58, sizes: '58px', loading: 'lazy' })
        : `<img src="${escapeHtml(img)}" alt="${escapeHtml(p.name)} view ${idx + 1}" width="58" height="58" loading="lazy">`;
      return `<button type="button" class="thumb-item ${idx === 0 ? 'active' : ''}" data-img="${escapeHtml(img)}" data-idx="${idx}" aria-label="View image ${idx + 1} of ${galleryImgs.length}">${thumbPic}</button>`;
    }).join('');
  };
  thumbsCol.dataset.renderedProductId = '';
  renderThumbs();

  const swipeSlides = document.getElementById('gallerySwipeSlides');
  const dotsWrap = document.getElementById('galleryDots');

  const renderMobileSwipeSlides = () => {
    if (!swipeSlides || !dotsWrap) return;
    if (!isMobileViewport()) {
      swipeSlides.innerHTML = '';
      dotsWrap.innerHTML = '';
      swipeSlides.dataset.renderedProductId = '';
      return;
    }
    if (swipeSlides.dataset.renderedProductId === String(p.id)) return;
    swipeSlides.dataset.renderedProductId = String(p.id);
    swipeSlides.innerHTML = galleryImgs.map((mediaUrl, idx) => {
      const isVideo = /\.(mp4|webm|ogg)$/i.test(mediaUrl);
      if (isVideo) {
        const posterPic = window.UM_IMG
          ? window.UM_IMG.pictureHtml(p.image, `${p.name} video preview`, {
              width: 400,
              height: 400,
              sizes: '(max-width: 767px) 92vw, 460px',
              fetchpriority: idx === 0 ? 'high' : undefined,
              loading: idx === 0 ? 'eager' : 'lazy'
            })
          : `<img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)} video preview" width="400" height="400" loading="${idx === 0 ? 'eager' : 'lazy'}">`;
        return `
          <div class="gallery-swipe-slide" data-idx="${idx}">
            <div class="gallery-video-poster-card">
              ${posterPic}
              <button type="button" class="gallery-video-play-btn" data-video-src="${escapeHtml(mediaUrl)}" aria-label="Play product video">
                <i class="fa-solid fa-play"></i> Play Video
              </button>
            </div>
          </div>
        `;
      }
      const slidePic = window.UM_IMG
        ? window.UM_IMG.pictureHtml(mediaUrl, `${p.name} view ${idx + 1}`, {
            width: 400,
            height: 400,
            sizes: '(max-width: 767px) 92vw, 460px',
            fetchpriority: idx === 0 ? 'high' : undefined,
            loading: idx === 0 ? 'eager' : 'lazy'
          })
        : `<img src="${escapeHtml(mediaUrl)}" alt="${escapeHtml(p.name)} view ${idx + 1}" width="400" height="400" loading="${idx === 0 ? 'eager' : 'lazy'}">`;
      return `<div class="gallery-swipe-slide" data-idx="${idx}">${slidePic}</div>`;
    }).join('');

    if (galleryImgs.length > 1) {
      dotsWrap.innerHTML = galleryImgs.map((_, idx) => `
        <button type="button" class="gallery-dot-btn ${idx === 0 ? 'active' : ''}" data-idx="${idx}" aria-label="Show slide ${idx + 1}"></button>
      `).join('');
    } else {
      dotsWrap.innerHTML = '';
    }
  };

  if (swipeSlides && dotsWrap) {
    swipeSlides.dataset.renderedProductId = '';
    renderMobileSwipeSlides();

    if (!window._umGalleryMqBound && window.matchMedia) {
      window._umGalleryMqBound = true;
      const mq = window.matchMedia('(max-width: 767px)');
      const onMqChange = () => {
        renderThumbs();
        renderMobileSwipeSlides();
        ensureDesktopMedia(activeStageMedia);
      };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMqChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onMqChange);
    }

    const syncActiveSlide = (idx) => {
      dotsWrap.querySelectorAll('.gallery-dot-btn').forEach((d, i) => d.classList.toggle('active', i === idx));
      thumbsCol.querySelectorAll('.thumb-item').forEach((t, i) => t.classList.toggle('active', i === idx));
      if (galleryImgs[idx] && !/\.(mp4|webm|ogg)$/i.test(galleryImgs[idx])) {
        activeStageMedia = galleryImgs[idx];
        ensureDesktopMedia(activeStageMedia);
      }
    };

    if (!swipeSlides.dataset.eventsBound) {
      swipeSlides.dataset.eventsBound = 'true';
      let scrollTimer;
      swipeSlides.addEventListener('scroll', () => {
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(() => {
          const w = swipeSlides.clientWidth || 1;
          const idx = Math.max(0, Math.min(galleryImgs.length - 1, Math.round(swipeSlides.scrollLeft / w)));
          syncActiveSlide(idx);
        }, 60);
      }, { passive: true });

      dotsWrap.addEventListener('click', (e) => {
        const dot = e.target.closest('.gallery-dot-btn');
        if (!dot) return;
        const idx = Number(dot.getAttribute('data-idx')) || 0;
        swipeSlides.scrollTo({ left: idx * swipeSlides.clientWidth, behavior: 'smooth' });
        syncActiveSlide(idx);
      });

      swipeSlides.addEventListener('click', (e) => {
        const playBtn = e.target.closest('.gallery-video-play-btn');
        if (!playBtn) return;
        const vSrc = playBtn.getAttribute('data-video-src');
        const card = playBtn.closest('.gallery-video-poster-card');
        if (vSrc && card) {
          card.innerHTML = `<video src="${escapeHtml(vSrc)}" controls autoplay playsinline preload="none" style="width:100%; height:100%; max-height:100%; border-radius:10px;"></video>`;
        }
      });
    }
  }

  if (!thumbsCol.dataset.eventsBound) {
    thumbsCol.dataset.eventsBound = 'true';
    thumbsCol.addEventListener('click', (e) => {
      const item = e.target.closest('.thumb-item');
      if (item) {
        const imgUrl = item.getAttribute('data-img');
        const idx = Number(item.getAttribute('data-idx')) || 0;
        if (imgUrl) switchGalleryImage(imgUrl, item);
        if (swipeSlides && window.innerWidth <= 767) {
          swipeSlides.scrollTo({ left: idx * swipeSlides.clientWidth, behavior: 'smooth' });
          dotsWrap?.querySelectorAll('.gallery-dot-btn').forEach((d, i) => d.classList.toggle('active', i === idx));
        }
      }
    });
  }

  // Setup Loupe Magnifier
  setupImageZoom(p.image);

  // Bullet Points (About this item)
  const bulletsList = document.getElementById('aboutItemBullets');
  const benefits = p.keyBenefits || [];
  bulletsList.innerHTML = benefits.map(b => `<li>${b}</li>`).join('') + `
    <li><strong>Volume:</strong> ${p.volume || '200 ml'}</li>
    <li><strong>Authentic Guarantee:</strong> Crafted with pure natural Ayurvedic botanicals, free from parabens, mineral oils, and harsh chemicals.</li>
  `;

  // Specs Table
  document.getElementById('specVolume').textContent = p.volume || '200 ml';
  document.getElementById('specCategory').textContent = p.category;
  document.getElementById('specAsin').textContent = p.asin || 'B09AYURV01';

  // Tabs Content
  document.getElementById('tabOverviewText').textContent = p.description || p.shortDescription;

  // Key Benefits Tab
  const benefitsGrid = document.getElementById('tabBenefitsList');
  benefitsGrid.innerHTML = benefits.map(b => `
    <li style="display:flex; align-items:flex-start; gap:10px; margin-bottom:12px; font-size:0.95rem;">
      <i class="fa-solid fa-circle-check" style="color:#2D6A4F; font-size:1.1rem; margin-top:2px;"></i>
      <span>${b}</span>
    </li>
  `).join('');

  // Ingredients Tab
  const ingredientsGrid = document.getElementById('tabIngredientsGrid');
  const ingDetails = p.ingredientsDetails || (p.featuredIngredients || []).map(name => ({
    name,
    role: "Herbal Botanical Active",
    description: "Traditional botanical active revered in classical Ayurveda."
  }));

  ingredientsGrid.innerHTML = ingDetails.map(ing => `
    <div class="ingredient-detail-card">
      <h4 class="ing-name">🌿 ${ing.name}</h4>
      <div class="ing-role">${ing.role}</div>
      <p class="ing-desc">${ing.description}</p>
    </div>
  `).join('');

  // How to Use Tab (Numbered Steps)
  const stepsContainer = document.getElementById('tabUsageSteps');
  const usageSteps = p.usageSteps || [
    { step: 1, title: "Apply", text: p.howToUse || "Apply evenly on scalp/skin." }
  ];

  stepsContainer.innerHTML = usageSteps.map(s => `
    <div class="usage-step-card">
      <div class="step-num-pill">${s.step}</div>
      <h4 class="step-title">${s.title}</h4>
      <p class="step-desc">${s.text}</p>
    </div>
  `).join('');

  // Suitable For
  document.getElementById('tabSuitableFor').textContent = p.suitableFor || "Suitable for all regular personal care routines.";

  // Certifications list
  const certsList = document.getElementById('tabCertifications');
  certsList.innerHTML = (p.certifications || [
    "100% Ayurvedic Formula",
    "Cruelty Free",
    "Paraben Free",
    "Dermatologically Tested"
  ]).map(c => `<span class="trust-chip"><i class="fa-solid fa-shield-halved" style="color:var(--green-sage);"></i> ${c}</span>`).join('');

  // Buy Box Buttons
  const cartBtn = document.getElementById('btnAddToCart');
  const buyNowBtn = document.getElementById('btnBuyNow');
  const waBtn = document.getElementById('btnWhatsAppInquiry');

  cartBtn.onclick = () => handleAddToCart(p);
  buyNowBtn.onclick = () => handleBuyNow(p);

  // Dedicated WhatsApp Inquiry with context-aware message
  const waMessage = `Hello Umanarayni! I have a question regarding *${p.name}* (Price: ₹${p.price}). Could you please guide me on this product?`;
  waBtn.onclick = () => {
    const url = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(waMessage)}`;
    window.open(url, '_blank');
  };

  const tabAiWa = document.getElementById('tabAiSupportWaBtn');
  if (tabAiWa) {
    tabAiWa.href = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(waMessage)}`;
  }

  // Sticky Mobile Bar
  const mobPrice = document.getElementById('mobStickyPrice');
  if (mobPrice) mobPrice.textContent = `₹${p.price}`;
  const mobCart = document.getElementById('mobStickyCart');
  if (mobCart) mobCart.onclick = () => handleAddToCart(p);
  const mobWa = document.getElementById('mobStickyWa');
  if (mobWa) mobWa.onclick = () => {
    window.open(`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(waMessage)}`, '_blank');
  };
}

/* ==========================================================================
   IMAGE GALLERY & INTERACTIVE MAGNIFIER ZOOM LENS (AMAZON LOUPE)
   ========================================================================== */
function injectLcpPreload(imgUrl) {
  if (!imgUrl || document.getElementById('dynamicProductLcpPreload')) return;
  const info = window.UM_IMG ? window.UM_IMG.webpInfo(imgUrl) : { normalized: imgUrl, srcset: '' };
  const link = document.createElement('link');
  link.id = 'dynamicProductLcpPreload';
  link.rel = 'preload';
  link.as = 'image';
  link.setAttribute('fetchpriority', 'high');
  if (info.srcset) {
    link.type = 'image/webp';
    link.imageSrcset = info.srcset;
    link.imageSizes = '(max-width: 767px) 92vw, 460px';
  } else {
    link.href = info.normalized;
  }
  document.head.appendChild(link);
}

function setDesktopStageMedia(imgSrc, altText) {
  const mainImg = document.getElementById('mainStageImg');
  if (!mainImg) return;
  const info = window.UM_IMG ? window.UM_IMG.webpInfo(imgSrc) : { normalized: imgSrc, srcset: '' };
  let mainWebpSource = document.getElementById('mainStageWebpSource');
  mainImg.dataset.webpFallbackApplied = '';

  if (info.srcset) {
    if (!mainWebpSource) {
      mainWebpSource = document.createElement('source');
      mainWebpSource.id = 'mainStageWebpSource';
      mainWebpSource.type = 'image/webp';
      mainImg.parentNode?.insertBefore(mainWebpSource, mainImg);
    }
    mainWebpSource.srcset = info.srcset;
    mainWebpSource.sizes = '460px';
  } else if (mainWebpSource) {
    mainWebpSource.removeAttribute('srcset');
    mainWebpSource.removeAttribute('sizes');
  }

  mainImg.src = info.normalized;
  if (altText) mainImg.alt = altText;
}

function switchGalleryImage(imgSrc, thumbEl) {
  document.querySelectorAll('.thumb-item').forEach(t => t.classList.remove('active'));
  if (thumbEl) thumbEl.classList.add('active');

  setDesktopStageMedia(imgSrc, currentProduct?.name || 'Product Photo');
  setupImageZoom(imgSrc);
}

function setupImageZoom(imgSrc) {
  const stage = document.getElementById('mainImageStage');
  const img = document.getElementById('mainStageImg');
  const lens = document.getElementById('zoomLens');
  const result = document.getElementById('zoomResultWindow');

  if (!stage || !img || !lens || !result) return;

  // Defer high-res zoom image fetch strictly until hover/click/tap on desktop
  result.style.backgroundImage = '';
  let zoomLoaded = false;
  const safeUrl = String(imgSrc || '').replace(/['"\\]/g, '\\$&');
  const ensureZoomLoaded = () => {
    if (!zoomLoaded && safeUrl) {
      result.style.backgroundImage = `url('${safeUrl}')`;
      zoomLoaded = true;
    }
  };

  stage.onmouseenter = () => {
    if (window.innerWidth > 1080) {
      ensureZoomLoaded();
      lens.style.display = 'block';
      result.style.display = 'block';
    }
  };

  stage.onclick = () => {
    if (window.innerWidth > 1080) {
      ensureZoomLoaded();
      const open = result.style.display === 'block';
      lens.style.display = open ? 'none' : 'block';
      result.style.display = open ? 'none' : 'block';
    }
  };

  stage.ontouchstart = () => {
    if (window.innerWidth > 1080) {
      ensureZoomLoaded();
    }
  };

  stage.onmouseleave = () => {
    lens.style.display = 'none';
    result.style.display = 'none';
  };

  stage.onmousemove = (e) => {
    if (window.innerWidth <= 1080) return;
    ensureZoomLoaded();

    const rect = stage.getBoundingClientRect();
    const x = e.clientX - rect.left - (lens.offsetWidth / 2);
    const y = e.clientY - rect.top - (lens.offsetHeight / 2);

    const maxX = stage.offsetWidth - lens.offsetWidth;
    const maxY = stage.offsetHeight - lens.offsetHeight;

    const boundedX = Math.max(0, Math.min(x, maxX));
    const boundedY = Math.max(0, Math.min(y, maxY));

    lens.style.left = `${boundedX}px`;
    lens.style.top = `${boundedY}px`;

    // Zoom factor: 2.5x
    const cx = result.offsetWidth / lens.offsetWidth;
    const cy = result.offsetHeight / lens.offsetHeight;

    result.style.backgroundSize = `${stage.offsetWidth * cx}px ${stage.offsetHeight * cy}px`;
    result.style.backgroundPosition = `-${boundedX * cx}px -${boundedY * cy}px`;
  };
}

/* ==========================================================================
   DELIVERY PINCODE CHECKER
   ========================================================================== */
function setupPincodeChecker() {
  const btn = document.getElementById('btnCheckPincode');
  const input = document.getElementById('pincodeInput');
  const resultMsg = document.getElementById('pincodeResultMsg');

  if (!btn || !input) return;

  btn.addEventListener('click', () => {
    const code = input.value.trim();
    if (!/^\d{6}$/.test(code)) {
      resultMsg.innerHTML = `<span style="color:#C7511F;">Please enter a valid 6-digit Indian PIN code.</span>`;
      return;
    }

    // Delivery calculation
    const daysToAdd = code.startsWith('11') || code.startsWith('20') ? 2 : 3;
    const deliveryDate = new Date();
    deliveryDate.setDate(deliveryDate.getDate() + daysToAdd);
    const dateStr = deliveryDate.toLocaleDateString('en-IN', { weekday: 'long', month: 'short', day: 'numeric' });

    const qtySelect = document.getElementById('buyBoxQty');
    const qty = qtySelect ? parseInt(qtySelect.value, 10) || 1 : 1;
    const estSubtotal = currentProduct ? Number(currentProduct.price || 0) * qty : 0;
    const isFree = estSubtotal >= freeShippingThreshold;
    const deliveryLabel = isFree
      ? `FREE Delivery`
      : `Standard Delivery (₹${standardShippingFee}, FREE above ₹${freeShippingThreshold})`;

    resultMsg.innerHTML = `
      <span style="color: #007600; font-weight: 700;">✓ In Stock for PIN ${code}</span><br>
      <span>${deliveryLabel} by <strong>${dateStr}</strong>.</span>
    `;
  });
}

/* ==========================================================================
   TABS & MOBILE ACCORDIONS SWITCHER
   ========================================================================== */
function setupTabs() {
  const tabs = document.querySelectorAll('.product-tab-btn');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-content-panel').forEach(p => {
        p.classList.remove('active');
        p.classList.remove('accordion-open');
      });

      tab.classList.add('active');
      const targetId = tab.getAttribute('data-target');
      const targetPanel = document.getElementById(targetId);
      if (targetPanel) {
        targetPanel.classList.add('active');
        targetPanel.classList.add('accordion-open');
      }
      document.querySelectorAll('.mobile-accordion-trigger').forEach(btn => {
        btn.setAttribute('aria-expanded', btn.getAttribute('data-acc-target') === targetId ? 'true' : 'false');
      });
    });
  });

  const accTriggers = document.querySelectorAll('.mobile-accordion-trigger');
  accTriggers.forEach(trigger => {
    trigger.addEventListener('click', () => {
      const targetId = trigger.getAttribute('data-acc-target');
      const panel = document.getElementById(targetId);
      if (!panel) return;
      const isOpen = panel.classList.contains('accordion-open');
      panel.classList.toggle('accordion-open', !isOpen);
      trigger.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
    });
  });
}

async function loadRelatedProducts(current) {
  const section = document.getElementById('relatedProductsSection');
  const grid = document.getElementById('relatedProductsGrid');
  if (!section || !grid || !current) return;

  try {
    const res = await fetch('/api/products');
    const data = await res.json();
    if (!data.success || !Array.isArray(data.products)) return;

    const others = data.products.filter(p => p.id !== current.id);
    const sameCategory = others.filter(p => p.categorySlug === current.categorySlug || p.category === current.category);
    const remaining = others.filter(p => !sameCategory.includes(p));
    const list = [...sameCategory, ...remaining].slice(0, 4);

    if (list.length === 0) return;

    grid.innerHTML = list.map(p => {
      const pic = window.UM_IMG
        ? window.UM_IMG.pictureHtml(p.image, p.name, { width: 240, height: 240, sizes: '(max-width: 767px) 46vw, 240px', loading: 'lazy' })
        : `<img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" width="240" height="240" loading="lazy">`;
      return `
        <a href="product.html?id=${encodeURIComponent(p.id)}" class="related-card">
          <div class="related-card-img-wrap">${pic}</div>
          <div class="related-card-name">${escapeHtml(p.name)}</div>
          <div class="related-card-price">₹${escapeHtml(p.price)}</div>
        </a>
      `;
    }).join('');
    section.style.display = 'block';
  } catch (_) {}
}

/* ==========================================================================
   CART & BUY NOW HANDLERS
   ========================================================================== */
function handleAddToCart(product) {
  const qtySelect = document.getElementById('buyBoxQty');
  const qty = qtySelect ? parseInt(qtySelect.value, 10) : 1;

  let cart = JSON.parse(localStorage.getItem('umanarayani_cart') || '[]');
  const existingIdx = cart.findIndex(item => item.id === product.id);

  if (existingIdx > -1) {
    cart[existingIdx].quantity += qty;
  } else {
    cart.push({
      id: product.id,
      name: product.name,
      price: product.price,
      mrp: product.mrp,
      image: product.image,
      volume: product.volume,
      quantity: qty
    });
  }

  localStorage.setItem('umanarayani_cart', JSON.stringify(cart));
  updateCartBadge();
  showToast(`Added ${qty} item(s) of ${product.name} to cart! 🌿`);
}

function handleBuyNow(product) {
  handleAddToCart(product);
  window.location.href = 'cart.html';
}

/* ==========================================================================
   CUSTOMER REVIEWS & RATING SUBMISSION (Data-Driven Only)
   ========================================================================== */
function openReviewsSectionAndScroll() {
  const revTabBtn = document.getElementById('reviewsTab');
  if (revTabBtn) revTabBtn.click();
  const revAccBtn = document.querySelector('.mobile-accordion-trigger[data-acc-target="tabReviews"]');
  const revPanel = document.getElementById('tabReviews');
  if (revPanel) revPanel.classList.add('accordion-open');
  if (revAccBtn) revAccBtn.setAttribute('aria-expanded', 'true');
  const formEl = document.getElementById('reviewFormSection') || revPanel;
  if (formEl) formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderDynamicReviewBreakdown(reviews) {
  const box = document.getElementById('ratingOverviewBox');
  if (!box) return;
  if (!Array.isArray(reviews) || reviews.length === 0) {
    box.innerHTML = `
      <div class="big-rating-number" style="font-size:1.35rem; color:#43594F;">No reviews yet</div>
      <div style="font-size:0.88rem; color:#43594F; margin-top:6px;">Be the first to review this formulation below.</div>
    `;
    return;
  }
  const counts = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  let sum = 0;
  for (const r of reviews) {
    const val = Math.max(1, Math.min(5, Math.round(Number(r.rating) || 1)));
    counts[val]++;
    sum += val;
  }
  const total = reviews.length;
  const avg = (sum / total).toFixed(1);
  const fullStars = '★'.repeat(Math.round(sum / total));
  box.innerHTML = `
    <div class="big-rating-number">${avg}</div>
    <div style="color:#FFA41C; font-size:1.2rem; margin-bottom:4px;">${fullStars}</div>
    <div style="font-size:0.85rem; color:#43594F; margin-bottom:16px;">Based on ${total} verified review${total === 1 ? '' : 's'}</div>
    ${[5, 4, 3, 2, 1].map(star => {
      const pct = Math.round((counts[star] / total) * 100);
      return `
        <div class="rating-bar-row">
          <span>${star} star</span>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
          <span>${pct}%</span>
        </div>
      `;
    }).join('')}
  `;
}

async function loadReviewEligibility(productId) {
  const statusEl = document.getElementById('reviewEligibilityStatus');
  const formEl = document.getElementById('newReviewForm');
  const orderWrap = document.getElementById('reviewOrderSelectWrap');
  const orderSel = document.getElementById('reviewOrderSelect');
  const authorEl = document.getElementById('reviewAuthor');
  if (!statusEl || !formEl) return;

  try {
    const res = await fetch(`/api/reviews/${encodeURIComponent(productId)}/eligibility`, {
      credentials: 'include'
    });
    const data = await res.json();

    if (!data || !data.authenticated) {
      formEl.style.display = 'none';
      statusEl.innerHTML = `Only customers with a delivered order for this product can leave a review. <a href="signin.html" style="color:var(--green-primary); font-weight:700; text-decoration:underline;">Sign in to your account</a> to check eligibility.`;
      return;
    }

    if (data.eligible && Array.isArray(data.eligibleOrders) && data.eligibleOrders.length > 0) {
      statusEl.textContent = `Eligible delivered order${data.eligibleOrders.length > 1 ? 's' : ''} found (${data.eligibleOrders.length} order item remaining to review). Submitted reviews are published after moderation approval.`;
      if (orderWrap && orderSel) {
        orderSel.innerHTML = data.eligibleOrders.map((o) => {
          const dt = o.createdAt ? new Date(o.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
          return `<option value="${escapeHtml(o.orderId)}">Order #${escapeHtml(o.orderId)}${dt ? ` (${escapeHtml(dt)})` : ''} — ${escapeHtml(o.orderStatus || o.paymentStatus)}</option>`;
        }).join('');
        orderWrap.style.display = 'block';
      }
      if (authorEl && data.userName && !authorEl.value) {
        authorEl.value = data.userName;
      }
      formEl.style.display = 'block';
    } else if (Number(data.alreadyReviewedCount) > 0) {
      formEl.style.display = 'none';
      statusEl.textContent = 'Thank you! You have already submitted a review for each delivered order of this formulation.';
    } else {
      formEl.style.display = 'none';
      statusEl.textContent = 'Reviews are limited to verified customers with a delivered order for this product.';
    }
  } catch (err) {
    formEl.style.display = 'none';
    statusEl.textContent = 'Reviews are limited to verified purchasers of this formulation.';
  }
}

function sanitizeReviewInputText(raw, maxLen = 2000) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/(?:https?:\/\/|ftp:\/\/|mailto:|tel:|javascript:|vbscript:|data:)\S*/gi, '')
    .replace(/\bwww\.[^\s]+/gi, '')
    .replace(/\b(?=[a-z0-9.-]*[a-z])[a-z0-9-]{2,}(?:\.[a-z0-9-]+)*\.(?:com|org|net|co\.in|in|co|io|ly|me|biz|info|xyz|top|site|online|shop|store|link|click|app|dev|ai)\b(?:\/\S*)?/g, '')
    .replace(/\b(?=[A-Z0-9.-]*[A-Z])[A-Z0-9-]{2,}(?:\.[A-Z0-9-]+)*\.(?:COM|ORG|NET|CO\.IN|IN|CO|IO|LY|BIZ|INFO|XYZ)\b(?:\/\S*)?/g, '')
    .replace(/\b(?=[a-zA-Z0-9.-]*[a-zA-Z])[a-zA-Z0-9-]{2,}(?:\.[a-zA-Z0-9-]+)*\.(?:com|org|net|co\.in|in|co|io|ly|me|biz|info|xyz|top|site|online|shop|store|link|click|app|dev|ai)\/\S*/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function createTextEl(tag, className, text, styleText = '') {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (styleText) el.setAttribute('style', styleText);
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

async function loadReviews(productId) {
  const container = document.getElementById('customerReviewsContainer');
  if (!container) return;

  try {
    const res = await fetch(`/api/reviews/${productId}`);
    const data = await res.json();
    const reviews = (data.success && Array.isArray(data.reviews)) ? data.reviews : [];
    renderDynamicReviewBreakdown(reviews);

    container.replaceChildren();

    if (reviews.length) {
      const frag = document.createDocumentFragment();
      reviews.forEach(r => {
        const cleanAuthor = sanitizeReviewInputText(r.author || 'Verified Customer', 80) || 'Verified Customer';
        const cleanLocation = sanitizeReviewInputText(r.location || 'India', 100) || 'India';
        const cleanTitle = sanitizeReviewInputText(r.title || '', 150);
        const cleanBody = sanitizeReviewInputText(r.body || '', 2000);
        const cleanDate = String(r.date || '');

        const item = createTextEl('div', 'customer-review-item');

        const authorLine = createTextEl('div', 'review-author-line');
        authorLine.appendChild(createTextEl('div', 'review-avatar-circ', cleanAuthor.charAt(0).toUpperCase() || 'U'));
        authorLine.appendChild(createTextEl('span', 'review-author-name', cleanAuthor));
        if (r.verifiedPurchase) {
          authorLine.appendChild(createTextEl('span', 'review-badge-verified', '✓ Verified purchase'));
        }
        item.appendChild(authorLine);

        const ratingRow = createTextEl('div', '', null, 'display:flex; align-items:center; gap:8px;');
        const starsSpan = createTextEl('span', '', '★'.repeat(Math.max(1, Math.min(5, Number(r.rating) || 1))), 'color:#FFA41C; font-size:0.9rem;');
        ratingRow.appendChild(starsSpan);
        ratingRow.appendChild(createTextEl('span', 'review-title-bold', cleanTitle));
        item.appendChild(ratingRow);

        const metaDiv = createTextEl('div', '', `Reviewed in ${cleanLocation} on ${cleanDate}`, 'font-size:0.75rem; color:#565959; margin-bottom:6px;');
        item.appendChild(metaDiv);

        item.appendChild(createTextEl('p', 'review-text-content', cleanBody));
        frag.appendChild(item);
      });
      container.appendChild(frag);
    } else {
      container.appendChild(createTextEl('p', '', 'No reviews yet. Be the first to review this Ayurvedic preparation!', 'color:#43594F; font-size:0.92rem;'));
    }
  } catch (err) {
    console.error("Error loading reviews:", err);
  }
}

function setupReviewForm(productId) {
  const countLink = document.getElementById('ratingsCountLink');
  if (countLink) {
    countLink.addEventListener('click', (e) => {
      e.preventDefault();
      openReviewsSectionAndScroll();
    });
  }

  const form = document.getElementById('newReviewForm');
  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msgEl = document.getElementById('reviewSubmitMsg');
    const rawAuthor = document.getElementById('reviewAuthor').value.trim();
    const rating = document.getElementById('reviewRating').value;
    const rawTitle = document.getElementById('reviewTitle').value.trim();
    const rawBody = document.getElementById('reviewBody').value.trim();
    const orderId = document.getElementById('reviewOrderSelect')?.value || '';

    const showMsg = (txt, ok) => {
      if (!msgEl) return;
      msgEl.style.display = 'block';
      msgEl.style.background = ok ? '#DCFCE7' : '#FEE2E2';
      msgEl.style.color = ok ? '#14532D' : '#991B1B';
      msgEl.textContent = txt;
    };

    if (rawAuthor.length > 80 || rawTitle.length > 150 || rawBody.length > 2000) {
      showMsg('Review text exceeds maximum allowed length (Name: 80, Headline: 150, Review: 2000 characters).', false);
      return;
    }

    const author = sanitizeReviewInputText(rawAuthor, 80);
    const title = sanitizeReviewInputText(rawTitle, 150);
    const body = sanitizeReviewInputText(rawBody, 2000);

    if (author.length < 2 || !rating || body.length < 10) {
      showMsg('Please provide your name, a star rating (1–5), and at least 10 characters without HTML tags or web links.', false);
      return;
    }

    try {
      const res = await fetch(`/api/reviews/${encodeURIComponent(productId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ author, rating: Number(rating), title, body, orderId: orderId || undefined })
      });
      const data = await res.json();
      if (res.ok && data.success) {
        showMsg(data.message || 'Review submitted and awaiting moderation approval.', true);
        showToast('Verified review submitted for moderation approval 🌿');
        form.reset();
        loadReviewEligibility(productId);
        loadReviews(productId);
      } else {
        showMsg(data.message || 'Could not submit review.', false);
      }
    } catch (err) {
      console.error("Error submitting review:", err);
      showMsg('Network error submitting review. Please try again.', false);
    }
  });
}

function getClientSessionId() {
  let sid = sessionStorage.getItem('umanarayani_session_id');
  if (!sid) {
    sid = 'sess_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now();
    sessionStorage.setItem('umanarayani_session_id', sid);
  }
  return sid;
}

function setupActiveUsersTracker() {
  const el = document.getElementById('liveUsersCount');
  if (!el) return;
  const pillEl = el.closest('.live-users-pill');
  if (pillEl && (pillEl.hasAttribute('hidden') || window.getComputedStyle(pillEl).display === 'none')) {
    return;
  }

  const sessionId = getClientSessionId();

  if (window.EventSource) {
    try {
      const evtSource = new EventSource(`/api/users/stream?sessionId=${encodeURIComponent(sessionId)}`);
      evtSource.onmessage = function(e) {
        try {
          const data = JSON.parse(e.data);
          if (data && typeof data.activeUsers === 'number') {
            updateProductUserDisplay(data.activeUsers, data.totalUsers);
          }
        } catch (err) {}
      };
      evtSource.onerror = function() {
        evtSource.close();
        pollActiveUsers(sessionId);
      };
      return;
    } catch (e) {
      pollActiveUsers(sessionId);
    }
  } else {
    pollActiveUsers(sessionId);
  }
}

function pollActiveUsers(sessionId) {
  const fetchCount = async () => {
    try {
      const res = await fetch(`/api/users/active?sessionId=${encodeURIComponent(sessionId)}`);
      const data = await res.json();
      if (data && data.success && typeof data.activeUsers === 'number') {
        updateProductUserDisplay(data.activeUsers, data.totalUsers);
      }
    } catch (e) {}
  };
  fetchCount();
  setInterval(fetchCount, 5000);
}

function updateProductUserDisplay(activeCount, totalCount) {
  const el = document.getElementById('liveUsersCount');
  if (el && typeof activeCount === 'number') {
    el.textContent = activeCount;
  }
  const totalEl = document.getElementById('totalUsersCount');
  if (totalEl && totalCount !== undefined && totalCount !== null) {
    totalEl.textContent = typeof totalCount === 'number' ? totalCount.toLocaleString('en-IN') : String(totalCount);
  }
}

function updateCartBadge() {
  const badge = document.getElementById('cartBadgeCount');
  const cart = JSON.parse(localStorage.getItem('umanarayani_cart') || '[]');
  const count = cart.reduce((sum, item) => sum + (Number(item.quantity ?? item.qty ?? 1) || 0), 0);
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
      border: 1px solid #C5A059;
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

// Smart Back Navigation Helper
window.handleSmartBack = function(event) {
  if (window.history.length > 1 && document.referrer && document.referrer.includes(window.location.host)) {
    if (event) event.preventDefault();
    window.history.back();
    return;
  }
};

/* ==========================================================================
   USER AUTH STATE & HEADER SYNCHRONIZATION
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
    signinBtn.title = `${user.name} (${user.dosha || 'Ayurvedic Profile'}) — View sanctuary profile / logout`;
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

  // Auto-fill review author if present
  const reviewAuthor = document.getElementById('reviewAuthor');
  if (reviewAuthor && localUser && localUser.name && !reviewAuthor.value) {
    reviewAuthor.value = localUser.name;
  }

  try {
    const res = await fetch('/api/auth/me', { credentials: 'include' });
    const data = await res.json();
    if (data && data.authenticated && data.user) {
      localStorage.setItem('umanarayani_user', JSON.stringify(data.user));
      updateUserHeaderButton(data.user);
      if (reviewAuthor && !reviewAuthor.value) {
        reviewAuthor.value = data.user.name;
      }
    } else if (data && !data.authenticated && !localUser) {
      updateUserHeaderButton(null);
    }
  } catch (e) {}
}

/* ==========================================================================
   PRODUCT SEARCH & INSTANT AUTOCOMPLETE DROPDOWN
   ========================================================================== */
function setupSearch() {
  const input = document.getElementById('globalSearchInput');
  const clearBtn = document.getElementById('searchClearBtn');
  const dropdown = document.getElementById('searchResultsDropdown');
  if (!input) return;

  let debounceTimer;

  input.addEventListener('input', (e) => {
    const q = e.target.value.trim();
    if (clearBtn) clearBtn.style.display = q ? 'inline-flex' : 'none';

    clearTimeout(debounceTimer);
    if (!q) {
      if (dropdown) dropdown.style.display = 'none';
      return;
    }

    debounceTimer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/products?search=${encodeURIComponent(q)}`);
        const data = await res.json();
        const products = (data && data.success && data.products) ? data.products : [];
        renderSearchDropdown(products, q);
      } catch (err) {
        console.error("Product search error:", err);
      }
    }, 220);
  });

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
      if (q) {
        window.location.href = `index.html?search=${encodeURIComponent(q)}`;
      }
    } else if (e.key === 'Escape') {
      if (dropdown) dropdown.style.display = 'none';
    }
  });

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      input.value = '';
      clearBtn.style.display = 'none';
      if (dropdown) dropdown.style.display = 'none';
      input.focus();
    });
  }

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
      <span>Matching Ayurvedic Formulations</span>
      <span style="color:var(--gold-deep);">${products.length} found</span>
    </div>
    ${itemsHtml}
    <div class="search-dropdown-footer" id="productSearchDropdownFooter">
      View all in product catalog &rarr;
    </div>
  `;
  dropdown.style.display = 'block';

  const footerBtn = document.getElementById('productSearchDropdownFooter');
  if (footerBtn) {
    footerBtn.addEventListener('click', () => {
      window.location.href = `index.html?search=${encodeURIComponent(query)}#productsSection`;
    });
  }
}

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
