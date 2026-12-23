/**
 * UMANARAYNI AYURVEDA — Comprehensive Mobile-First UI, Layout, A11y & Performance Audit
 * Drives local Google Chrome via DevTools Protocol (CDP) across desktop, tablet, and phone viewports.
 * Usage:
 *   node scripts/audit-mobile-ui.js --phase=before
 *   node scripts/audit-mobile-ui.js --phase=after
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium'
].filter(Boolean);

const WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920];
const MOBILE_HEIGHT = 844;
const TABLET_HEIGHT = 1024;
const DESKTOP_HEIGHT = 900;

function parseArgs() {
  const args = { phase: 'before', url: process.env.AUDIT_BASE_URL || '', cold: false, throttle: false, widths: WIDTHS, failOnGeometry: false, skipZoom: false };
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--phase=')) args.phase = arg.slice(8).replace(/[^a-z0-9_-]/gi, '');
    if (arg.startsWith('--url=')) args.url = arg.slice(6);
    if (arg === '--cold') args.cold = true;
    if (arg === '--throttle') args.throttle = true;
    if (arg === '--fail-on-geometry' || arg === '--ci') args.failOnGeometry = true;
    if (arg === '--skip-zoom') args.skipZoom = true;
    if (arg.startsWith('--widths=')) {
      const parsed = arg.slice(9).split(',').map((n) => parseInt(n.trim(), 10)).filter((n) => Number.isFinite(n) && n >= 280);
      if (parsed.length > 0) args.widths = parsed;
    }
  }
  return args;
}

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chrome/Edge executable found on this machine.');
}

function waitForHttp(url, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      http.get(url, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }).on('error', () => {
        if (Date.now() - started > timeoutMs) {
          return reject(new Error(`Timeout waiting for ${url}`));
        }
        setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    }).on('error', reject);
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (err) => reject(err));
      this.ws.addEventListener('message', (event) => {
        const msg = JSON.parse(event.data.toString());
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(`${msg.error.message} (${msg.error.code})`));
          else res(msg.result);
        } else if (msg.method && this.listeners.has(msg.method)) {
          for (const cb of this.listeners.get(msg.method)) cb(msg.params || {});
        }
      });
    });
  }

  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(cb);
  }

  send(method, params = {}, timeoutMs = 30000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout after ${timeoutMs}ms on ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => { clearTimeout(timer); resolve(val); },
        reject: (err) => { clearTimeout(timer); reject(err); }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Runtime evaluation error');
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    try { this.ws.close(); } catch (_) {}
  }
}

async function seedTestCartBeforeNav(cdp, firstProduct) {
  if (!firstProduct) return;
  await cdp.eval(`(() => {
    try {
      localStorage.setItem('umanarayani_cart', JSON.stringify([{
        id: ${JSON.stringify(firstProduct.id)},
        name: ${JSON.stringify(firstProduct.name)},
        price: ${Number(firstProduct.price) || 649},
        mrp: ${Number(firstProduct.mrp) || Number(firstProduct.price) || 849},
        image: ${JSON.stringify(firstProduct.image || '/images/hair-oil.jpg')},
        volume: ${JSON.stringify(firstProduct.volume || '200 ml')},
        quantity: 1
      }]));
    } catch (_) {}
  })()`);
}

async function collectPageMetrics(cdp, slug, width) {
  return await cdp.eval(`(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docEl = document.documentElement;
    const scrollW = docEl.scrollWidth;
    const overflowPx = Math.max(0, scrollW - vw);

    // Find overflowing elements if any
    const overflowEls = [];
    if (overflowPx > 0) {
      document.querySelectorAll('body *').forEach((el) => {
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') return;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && (r.right > vw + 1 || r.left < -1)) {
          overflowEls.push({
            tag: el.tagName.toLowerCase(),
            id: el.id || '',
            cls: (el.className || '').toString().slice(0, 60),
            right: Math.round(r.right),
            left: Math.round(r.left)
          });
        }
      });
    }

    const isVisible = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    // Tap targets check (strict 44x44 for controls/buttons/inputs; prose inline links reported separately)
    const smallControls = [];
    const smallInlineLinks = [];
    const clippedControls = [];
    const selector = 'a, button, input:not([type="hidden"]), select, textarea, [role="button"]';
    document.querySelectorAll(selector).forEach((el) => {
      if (!isVisible(el)) return;
      if (el.classList.contains('file-input-hidden')) return;
      const r = el.getBoundingClientRect();
      const inHorizontalTrack = Boolean(el.closest('.category-filter-tabs, .related-scroller, .table-scroll-wrap, .gallery-swipe-track, .dp-cat-grid, .dp-reels-rail, .dp-herbs-cards'));
      if (!inHorizontalTrack && (r.right > vw + 1 || r.left < -1)) {
        clippedControls.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: (el.className || '').toString().slice(0, 45),
          left: Math.round(r.left),
          right: Math.round(r.right)
        });
      }
      if (r.right <= 0 || r.left >= vw) return;
      const w = Math.round(r.width * 10) / 10;
      const h = Math.round(r.height * 10) / 10;
      if (w < 43.5 || h < 43.5) {
        const isInlineProseLink = el.tagName === 'A' && el.closest('p, li, footer, .policy-section, .breadcrumb-list, .amazon-rating-bar');
        const info = {
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: (el.className || '').toString().slice(0, 50),
          text: (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').trim().slice(0, 30),
          w,
          h
        };
        if (isInlineProseLink) smallInlineLinks.push(info);
        else smallControls.push(info);
      }
    });

    // Fixed element overlap check against visible key content/inputs/CTAs currently in viewport
    const fixedEls = [];
    document.querySelectorAll('body *').forEach((el) => {
      if (!isVisible(el)) return;
      const st = getComputedStyle(el);
      if (st.position === 'fixed') {
        const r = el.getBoundingClientRect();
        // Exclude full-viewport backdrops (accounts for desktop/tablet scrollbar width)
        const cw = docEl.clientWidth || vw;
        if (r.width >= cw - 2 && r.height >= vh - 2) return;
        fixedEls.push({ el, r, id: el.id || '', cls: (el.className || '').toString().slice(0, 50) });
      }
    });

    const overlapHits = [];
    const keyTargets = document.querySelectorAll('button, a, input:not([type="hidden"]), select, textarea, h1, h2, .price-current, .deal-price');
    for (const fx of fixedEls) {
      keyTargets.forEach((target) => {
        if (fx.el === target || fx.el.contains(target) || target.contains(fx.el)) return;
        if (!isVisible(target)) return;
        const tr = target.getBoundingClientRect();
        // Check only targets currently in initial viewport
        if (tr.bottom <= 0 || tr.top >= vh) return;
        const ix = Math.max(0, Math.min(fx.r.right, tr.right) - Math.max(fx.r.left, tr.left));
        const iy = Math.max(0, Math.min(fx.r.bottom, tr.bottom) - Math.max(fx.r.top, tr.top));
        if (ix > 4 && iy > 4) {
          overlapHits.push({
            fixed: fx.id || fx.cls || fx.el.tagName,
            covered: target.id || (target.className || '').toString().slice(0, 40) || target.tagName,
            text: (target.innerText || '').trim().slice(0, 25),
            area: Math.round(ix * iy)
          });
        }
      });
    }

    // Inputs < 16px check (causes iOS Safari zoom)
    const smallFontInputs = [];
    document.querySelectorAll('input:not([type="hidden"]), select, textarea').forEach((el) => {
      if (!isVisible(el)) return;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 16) {
        smallFontInputs.push({ id: el.id || '', type: el.type || el.tagName.toLowerCase(), fontSize: fs });
      }
    });

    // Broken or oversized unsized images check
    const brokenImgs = [];
    const unsizedImgs = [];
    document.querySelectorAll('img').forEach((img) => {
      if (!isVisible(img)) return;
      const r = img.getBoundingClientRect();
      const isLazyOffscreen = img.getAttribute('loading') === 'lazy' && (r.top > vh * 1.1 || r.left >= vw || r.right <= 0);
      if (!isLazyOffscreen && (!img.complete || img.naturalWidth === 0)) {
        brokenImgs.push(img.getAttribute('src') || img.id || 'unknown');
      }
      if (!img.getAttribute('width') || !img.getAttribute('height')) {
        unsizedImgs.push((img.getAttribute('src') || '').slice(-32));
      }
    });

    // Fonts & Font Awesome icon verification metrics
    const bodyFontSize = parseFloat(getComputedStyle(document.body).fontSize);
    const navTiming = performance.getEntriesByType('navigation')[0];
    const paintEntries = performance.getEntriesByName('first-contentful-paint');
    const fcpMs = paintEntries && paintEntries[0] ? Math.round(paintEntries[0].startTime) : null;
    const resources = performance.getEntriesByType('resource');
    const totalTransferBytes = resources.reduce((sum, r) => sum + (r.transferSize || 0), 0) + (navTiming?.transferSize || 0);
    const imageBytes = resources.filter(r => r.initiatorType === 'img' || /\.(png|jpe?g|webp|gif|svg)/i.test(r.name)).reduce((s, r) => s + (r.transferSize || 0), 0);

    const missingIcons = [];
    document.querySelectorAll('i[class*="fa-"]').forEach((iconEl) => {
      if (!isVisible(iconEl)) return;
      const beforeStyle = getComputedStyle(iconEl, '::before');
      const rawContent = beforeStyle ? beforeStyle.content : '';
      const hasGlyph = Boolean(rawContent && rawContent !== 'none' && rawContent !== '""' && rawContent !== "''" && rawContent !== 'normal');
      const fam = (getComputedStyle(iconEl).fontFamily || '').toLowerCase();
      if (!hasGlyph || !fam.includes('font awesome')) {
        missingIcons.push({ cls: (iconEl.className || '').slice(0, 60), fam: fam.slice(0, 40), content: rawContent });
      }
    });
    const fontsLoadedCount = document.fonts ? Array.from(document.fonts).filter((f) => f.status === 'loaded').length : 0;

    // (a) Search field geometry check: icon vertical center matches input within 2px, inside wrapper box
    const searchWraps = Array.from(document.querySelectorAll('.search-bar-wrap')).filter(isVisible);
    let searchChecked = 0;
    const searchFails = [];
    for (const wrap of searchWraps) {
      searchChecked += 1;
      const wr = wrap.getBoundingClientRect();
      const ico = wrap.querySelector('.search-icon');
      const inp = wrap.querySelector('input.search-input, input[type="search"], input[type="text"]');
      if (!ico || !inp) {
        searchFails.push({ reason: 'missing icon or input', id: inp ? inp.id : '' });
        continue;
      }
      const ir = ico.getBoundingClientRect();
      const inr = inp.getBoundingClientRect();
      const icoCy = ir.top + ir.height / 2;
      const inCy = inr.top + inr.height / 2;
      const yDelta = Math.abs(icoCy - inCy);
      const insideWrap =
        ir.left >= wr.left - 1 &&
        ir.right <= wr.right + 1 &&
        ir.top >= wr.top - 1 &&
        ir.bottom <= wr.bottom + 1 &&
        inr.left >= wr.left - 1 &&
        inr.right <= wr.right + 1 &&
        inr.top >= wr.top - 1 &&
        inr.bottom <= wr.bottom + 1;
      if (!insideWrap || yDelta > 2.05 || ir.width < 14 || ir.height < 14 || inr.width < 40) {
        searchFails.push({
          inputId: inp.id || '',
          yDelta: Number(yDelta.toFixed(2)),
          insideWrap,
          wrapRect: { l: Math.round(wr.left), t: Math.round(wr.top), r: Math.round(wr.right), b: Math.round(wr.bottom) },
          iconRect: { l: Math.round(ir.left), t: Math.round(ir.top), r: Math.round(ir.right), b: Math.round(ir.bottom) },
          inputRect: { l: Math.round(inr.left), t: Math.round(inr.top), r: Math.round(inr.right), b: Math.round(inr.bottom) }
        });
      }
    }

    const describeSel = (node) => {
      if (!node || !node.tagName) return '';
      const tag = node.tagName.toLowerCase();
      const id = node.id ? '#' + node.id : '';
      const rawCls = typeof node.className === 'string' ? node.className : (node.className && typeof node.className.baseVal === 'string' ? node.className.baseVal : '');
      const cls = rawCls.trim() ? '.' + rawCls.trim().split(/\s+/).slice(0, 3).join('.') : '';
      return tag + id + cls;
    };

    // (b) Decorative / child containment inside card, tile and slide stage containers
    const stageContainers = Array.from(
      document.querySelectorAll('.dp-cat-card, .dp-cat-stage, .product-card.dp-card, .dp-card-media, .dp-qv-media, .dp-reel-card, .dp-reel-poster, .dp-banner-frame')
    ).filter(isVisible);
    let stageContainersChecked = 0;
    let decorElementsChecked = 0;
    const decorFails = [];
    for (const box of stageContainers) {
      stageContainersChecked += 1;
      const cr = box.getBoundingClientRect();
      const children = box.matches('.dp-banner-frame')
        ? Array.from(box.querySelectorAll('img'))
        : Array.from(box.querySelectorAll(':scope > *, :scope > .dp-cat-stage > *, :scope > .dp-card-media > *, .dp-cat-disc, .dp-card-arch, .dp-card-sprig, .dp-corner-foil, img'));
      const seen = new Set();
      for (const el of children) {
        if (seen.has(el) || el === box || !isVisible(el)) continue;
        seen.add(el);
        decorElementsChecked += 1;
        const dr = el.getBoundingClientRect();
        const overTop = Math.max(0, cr.top - dr.top);
        const overBottom = Math.max(0, dr.bottom - cr.bottom);
        const overLeft = Math.max(0, cr.left - dr.left);
        const overRight = Math.max(0, dr.right - cr.right);
        const maxOver = Math.max(overTop, overBottom, overLeft, overRight);
        const allowed = el.hasAttribute('data-overhang') ? 12.5 : 1.8;
        if (maxOver > allowed) {
          decorFails.push({
            selector: describeSel(el),
            ancSelector: describeSel(box),
            container: (box.className || box.tagName).toString().slice(0, 45),
            child: (el.className || el.tagName).toString().slice(0, 45),
            txt: (el.textContent || el.getAttribute('alt') || el.getAttribute('aria-label') || '').trim().slice(0, 40),
            overhangPx: Math.round(maxOver * 10) / 10,
            allowedPx: allowed
          });
        }
      }
    }

    // (c) Clipped text or icon inside overflow:hidden ancestors
    let clipChecked = 0;
    const clipFails = [];
    const textIconSelector = 'h1, h2, h3, h4, button, a, input:not([type="hidden"]), span, strong, small, p, label, svg, i[class*="fa-"]';
    document.querySelectorAll(textIconSelector).forEach((el) => {
      if (!isVisible(el)) return;
      if (el.closest('.dp-hero-slide:not(.is-active), .dp-marquee-viewport, .dp-bleed-branch, .mobile-nav-drawer[aria-hidden="true"]')) return;
      if (el.classList.contains('dp-bleed-branch') || el.classList.contains('dp-heading-mandala') || el.classList.contains('quick-view-overlay')) return;
      const st = getComputedStyle(el);
      const webkitClamp = st.webkitLineClamp || st.getPropertyValue('-webkit-line-clamp');
      if ((webkitClamp && webkitClamp !== 'none' && webkitClamp !== '0') || st.textOverflow === 'ellipsis') return;
      const r = el.getBoundingClientRect();
      clipChecked += 1;

      if (el.children.length === 0 && (el.textContent || '').trim().length > 0 && st.whiteSpace === 'nowrap') {
        if (el.scrollWidth > el.clientWidth + 2 && st.overflowX === 'hidden') {
          clipFails.push({
            reason: 'nowrap scrollWidth clip',
            selector: describeSel(el),
            el: el.tagName.toLowerCase(),
            cls: (el.className || '').toString().slice(0, 35),
            txt: el.textContent.trim().slice(0, 40),
            deltaX: Math.round((el.scrollWidth - el.clientWidth) * 10) / 10,
            deltaY: Math.round((el.scrollHeight - el.clientHeight) * 10) / 10
          });
          return;
        }
      }

      let anc = el.parentElement;
      let depth = 0;
      let crossedHorizontalScroller = false;
      while (anc && anc !== document.body && depth < 5) {
        const ast = getComputedStyle(anc);
        const ar = anc.getBoundingClientRect();
        const isScrollStrip = anc.matches('.dp-cat-grid, .dp-herbs-cards, .dp-reels-rail, .category-filter-tabs, .related-scroller, .table-scroll-wrap, .gallery-swipe-slides');
        if (isScrollStrip) crossedHorizontalScroller = true;
        const clipX = ast.overflowX === 'hidden' && !isScrollStrip && !crossedHorizontalScroller;
        const clipY = ast.overflowY === 'hidden';
        if (clipX || clipY) {
          const overX = clipX ? Math.max(0, ar.left - r.left, r.right - ar.right) : 0;
          const overY = clipY ? Math.max(0, ar.top - r.top, r.bottom - ar.bottom) : 0;
          const hitX = clipX && (r.left < ar.left - 2 || r.right > ar.right + 2);
          const hitY = clipY && (r.top < ar.top - 2 || r.bottom > ar.bottom + 2);
          if ((hitX || hitY) && ar.width > 0 && ar.height > 0 && !(el.hasAttribute('data-overhang') && Math.max(ar.top - r.top, r.bottom - ar.bottom, ar.left - r.left, r.right - ar.right) <= 12.5)) {
            clipFails.push({
              reason: hitX ? 'overflow-x hidden clip' : 'overflow-y hidden clip',
              selector: describeSel(el),
              ancSelector: describeSel(anc),
              el: (el.tagName + (el.id ? '#' + el.id : '')).toLowerCase(),
              cls: (el.className || '').toString().slice(0, 32),
              anc: (anc.className || anc.tagName).toString().slice(0, 32),
              txt: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40),
              deltaX: Math.round(overX * 10) / 10,
              deltaY: Math.round(overY * 10) / 10,
              selfScrollDX: Math.round((el.scrollWidth - el.clientWidth) * 10) / 10,
              selfScrollDY: Math.round((el.scrollHeight - el.clientHeight) * 10) / 10,
              ancScrollDX: Math.round((anc.scrollWidth - anc.clientWidth) * 10) / 10,
              ancScrollDY: Math.round((anc.scrollHeight - anc.clientHeight) * 10) / 10
            });
            break;
          }
        }
        anc = anc.parentElement;
        depth += 1;
      }
    });

    // (d) Horizontal viewport bounds check across all visible elements
    let boundsChecked = 0;
    const horizontalFails = [];
    document.querySelectorAll('body *').forEach((el) => {
      if (!isVisible(el)) return;
      if (el.closest('.category-filter-tabs, .related-scroller, .table-scroll-wrap, .gallery-swipe-slides, .dp-cat-grid, .dp-herbs-cards, .dp-reels-rail, .dp-marquee-viewport, .dp-hero-slide:not(.is-active), .mobile-nav-drawer[aria-hidden="true"]')) return;
      if (el.closest('.dp-bleed-branch, .dp-heading-mandala, .leaves-container')) return;
      boundsChecked += 1;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1.5 || r.left < -1.5) {
        horizontalFails.push({
          selector: describeSel(el),
          tag: el.tagName.toLowerCase(),
          cls: (el.className || '').toString().slice(0, 40),
          txt: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40),
          deltaX: Math.round((el.scrollWidth - el.clientWidth) * 10) / 10,
          deltaY: Math.round((el.scrollHeight - el.clientHeight) * 10) / 10,
          left: Math.round(r.left),
          right: Math.round(r.right),
          vw
        });
      }
    });

    // (e) Static hero banner framing, width cap (<= 1.25x native), ambient wings & CTA bar check
    let heroChecked = 0;
    const heroFails = [];
    if (${JSON.stringify(slug)} === 'home') {
      const heroBox = document.getElementById('heroSlider');
      const heroStage = document.getElementById('dpHeroStage');
      const heroFrame = document.getElementById('heroBannerFrame');
      const heroImg = document.getElementById('heroBannerImg');
      const heroAmb = document.getElementById('heroAmbientImg');
      const heroCta = document.getElementById('heroCtaLink');
      if (!heroBox || !heroStage || !heroFrame || !heroImg || !heroCta) {
        heroChecked += 1;
        heroFails.push({ reason: 'missing static hero banner or CTA element' });
      } else {
        heroChecked += 1;
        const sr = heroStage.getBoundingClientRect();
        const fr = heroFrame.getBoundingClientRect();
        const ir = heroImg.getBoundingClientRect();
        const cr = heroCta.getBoundingClientRect();
        const stImg = getComputedStyle(heroImg);
        const capW = parseFloat(getComputedStyle(heroBox).getPropertyValue('--hero-cap-w')) || 1280;
        const naturalRatio = heroImg.naturalHeight > 0 ? heroImg.naturalWidth / heroImg.naturalHeight : 0;
        const renderedRatio = ir.height > 0 ? ir.width / ir.height : 0;
        const ratioDiff = Math.abs(renderedRatio - naturalRatio);
        if (!heroImg.complete || heroImg.naturalWidth === 0 || ir.height < 120) {
          heroFails.push({ reason: 'Hero banner failed to load or collapsed height', imgH: Math.round(ir.height), natW: heroImg.naturalWidth });
        }
        if (stImg.objectFit !== 'cover') {
          heroFails.push({ reason: 'Hero banner object-fit must be cover', objectFit: stImg.objectFit });
        }
        if (!naturalRatio || ratioDiff > 0.025) {
          heroFails.push({ reason: 'Hero banner rendered ratio differs from natural ratio', renderedRatio: Number(renderedRatio.toFixed(4)), naturalRatio: Number(naturalRatio.toFixed(4)) });
        }
        if (sr.width <= capW + 2) {
          if (Math.abs(ir.width - sr.width) > 2 || ir.left > sr.left + 1.5 || ir.right < sr.right - 1.5) {
            heroFails.push({ reason: 'Hero banner must fill 100% width when viewport <= cap', imgW: Math.round(ir.width), heroW: Math.round(sr.width), capW });
          }
        } else {
          if (ir.width > capW + 2) {
            heroFails.push({ reason: 'Hero banner exceeds 1.25x native width cap', imgW: Math.round(ir.width), capW });
          }
          const leftMargin = ir.left - sr.left;
          const rightMargin = sr.right - ir.right;
          if (Math.abs(leftMargin - rightMargin) > 3) {
            heroFails.push({ reason: 'Hero banner not centered above width cap', left: Math.round(leftMargin), right: Math.round(rightMargin) });
          }
          if (!heroAmb || !heroAmb.complete || heroAmb.naturalWidth === 0) {
            heroFails.push({ reason: 'Blurred ambient wing image failed to load on wide screen' });
          } else {
            const ar = heroAmb.getBoundingClientRect();
            if (ar.width < sr.width - 2 || ar.height < sr.height - 2) {
              heroFails.push({ reason: 'Blurred ambient backdrop does not fill hero stage', imgW: Math.round(ar.width), heroW: Math.round(sr.width), imgH: Math.round(ar.height), heroH: Math.round(sr.height) });
            }
          }
        }
        if (cr.height < 43.5) {
          heroFails.push({ reason: 'Hero CTA height < 44px', imgH: Math.round(cr.height), heroH: 44 });
        }
        if (cr.top < fr.bottom - 1.5) {
          heroFails.push({ reason: 'Hero CTA overlaps banner image instead of sitting cleanly beneath it', top: Math.round(cr.top), bannerBottom: Math.round(fr.bottom) });
        }
        if (vw <= 768 && cr.width < sr.width - 36) {
          heroFails.push({ reason: 'Mobile hero CTA should span full width under banner', imgW: Math.round(cr.width), heroW: Math.round(sr.width) });
        }
      }
    }

    return {
      slug: ${JSON.stringify(slug)},
      width: ${width},
      vw,
      scrollW,
      overflowPx,
      overflowSample: overflowEls.slice(0, 5),
      geometry: {
        searchChecked,
        searchFailCount: searchFails.length,
        searchFails: searchFails.slice(0, 10),
        stageContainersChecked,
        decorElementsChecked,
        decorFailCount: decorFails.length,
        decorFails: decorFails.slice(0, 10),
        clipChecked,
        clipFailCount: clipFails.length,
        clipFails: clipFails.slice(0, 10),
        boundsChecked,
        horizontalFailCount: horizontalFails.length,
        horizontalFails: horizontalFails.slice(0, 10),
        heroChecked,
        heroFailCount: heroFails.length,
        heroFails: heroFails.slice(0, 10)
      },
      smallControlsCount: smallControls.length,
      smallControlsSample: smallControls.slice(0, 8),
      clippedControlsCount: clippedControls.length,
      clippedSample: clippedControls.slice(0, 5),
      smallInlineLinksCount: smallInlineLinks.length,
      fixedOverlapCount: overlapHits.length,
      overlapSample: overlapHits.slice(0, 5),
      smallFontInputs,
      brokenImgs,
      unsizedImgCount: unsizedImgs.length,
      missingIconsCount: missingIcons.length,
      missingIconsSample: missingIcons.slice(0, 5),
      fontsLoadedCount,
      bodyFontSize,
      cls: window.__auditCLS ?? null,
      clsSources: (window.__auditCLSSources || []).slice(0, 8),
      fcpMs,
      lcpMs: window.__auditLCP ?? null,
      lcpElement: window.__auditLCPElement || null,
      dclMs: navTiming ? Math.round(navTiming.domContentLoadedEventEnd) : null,
      loadMs: navTiming ? Math.round(navTiming.loadEventEnd) : null,
      totalTransferKB: Math.round(totalTransferBytes / 1024),
      imageTransferKB: Math.round(imageBytes / 1024),
      perfResources: resources.map(r => ({
        url: r.name,
        initiator: r.initiatorType,
        transferSize: r.transferSize || 0,
        encodedBodySize: r.encodedBodySize || 0,
        durationMs: Math.round(r.duration || 0)
      }))
    };
  })()`);
}

async function collectBottomClearance(cdp) {
  await cdp.eval(`window.scrollTo(0, document.documentElement.scrollHeight)`);
  await new Promise((r) => setTimeout(r, 140));
  return await cdp.eval(`(() => {
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const docEl = document.documentElement;
    const cw = docEl.clientWidth || vw;
    const isVisible = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const fixedBottomBars = [];
    document.querySelectorAll('body *').forEach((el) => {
      if (!isVisible(el)) return;
      const st = getComputedStyle(el);
      if (st.position === 'fixed') {
        const r = el.getBoundingClientRect();
        if (r.width >= cw - 2 && r.height >= vh - 2) return;
        if (r.bottom >= vh - 120 && r.top >= vh * 0.5) {
          fixedBottomBars.push({ el, r, id: el.id || (el.className || '').toString().slice(0, 40) });
        }
      }
    });
    if (fixedBottomBars.length === 0) return { bottomCoveredCount: 0, bottomCoveredSample: [] };
    const hits = [];
    const checkNodes = document.querySelectorAll('footer a, footer span, footer p, main > *:last-child, .policy-container a, .policy-container details:last-of-type, .order-summary-card button, .order-summary-card p:last-child, .admin-card:last-child');
    for (const fx of fixedBottomBars) {
      checkNodes.forEach((node) => {
        if (fx.el === node || fx.el.contains(node) || node.contains(fx.el)) return;
        if (!isVisible(node)) return;
        const tr = node.getBoundingClientRect();
        if (tr.height <= 0 || tr.bottom <= fx.r.top + 2 || tr.top >= vh) return;
        const ix = Math.max(0, Math.min(fx.r.right, tr.right) - Math.max(fx.r.left, tr.left));
        if (ix > 4) {
          hits.push({
            bar: fx.id,
            covered: node.id || (node.className || '').toString().slice(0, 35) || node.tagName,
            text: (node.innerText || '').trim().slice(0, 28),
            overlapPx: Math.round(tr.bottom - fx.r.top)
          });
        }
      });
    }
    return { bottomCoveredCount: hits.length, bottomCoveredSample: hits.slice(0, 5) };
  })()`);
}

async function inspectQrImage(cdp, baseUrl) {
  try {
    await cdp.send('Page.navigate', { url: `${baseUrl}/cart.html` });
    await new Promise((r) => setTimeout(r, 900));
    const decoded = await cdp.eval(`(async () => {
      if (typeof BarcodeDetector === 'undefined') return { supported: false };
      try {
        const img = document.getElementById('qrDisplayImage');
        if (!img || !img.complete) return { supported: true, error: 'img not ready' };
        const detector = new BarcodeDetector({ formats: ['qr_code'] });
        const codes = await detector.detect(img);
        return { supported: true, codes: codes.map(c => c.rawValue) };
      } catch (e) {
        return { supported: true, error: e.message };
      }
    })()`);
    return decoded;
  } catch (err) {
    return { error: err.message };
  }
}

async function run() {
  const args = parseArgs();
  const outDir = path.join(ROOT_DIR, 'screenshots-audit', args.phase);
  fs.mkdirSync(outDir, { recursive: true });

  let serverProc = null;
  let baseUrl = args.url;

  if (!baseUrl) {
    const port = 3199;
    baseUrl = `http://127.0.0.1:${port}`;
    serverProc = spawn(process.execPath, ['server.js'], {
      cwd: ROOT_DIR,
      env: { ...process.env, PORT: String(port), PHONEPE_ENABLED: 'false' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    serverProc.stdout.resume();
    let serverErr = '';
    serverProc.stderr.on('data', (d) => { serverErr += d.toString(); if (serverErr.length > 8192) serverErr = serverErr.slice(-8192); });
    try {
      await waitForHttp(`${baseUrl}/api/health`, 15000);
    } catch (err) {
      if (serverProc) serverProc.kill();
      throw new Error(`Failed to start local server: ${err.message}\n${serverErr}`);
    }
  }

  let firstProduct = { id: 'ayurvedic-hair-oil', name: 'UMANARAYNI AYURVEDIC HAIR OIL', price: 649, image: '/images/hair-oil.jpg', volume: '200 ml' };
  try {
    const prodRes = await httpGetJson(`${baseUrl}/api/products`);
    if (prodRes && Array.isArray(prodRes.products) && prodRes.products.length > 0) {
      firstProduct = prodRes.products[0];
    }
  } catch (_) {}

  const pages = [
    { slug: 'home', path: '/index.html' },
    { slug: 'product', path: `/product.html?id=${encodeURIComponent(firstProduct.id)}` },
    { slug: 'cart', path: '/cart.html' },
    { slug: 'signin', path: '/signin.html' },
    { slug: 'success', path: '/success.html' },
    { slug: 'contact', path: '/contact.html' },
    { slug: 'privacy', path: '/privacy.html' },
    { slug: 'terms', path: '/terms.html' },
    { slug: 'shipping', path: '/shipping.html' },
    { slug: 'refund', path: '/refund.html' },
    { slug: 'admin', path: '/admin.html' }
  ];

  const chromePath = findChrome();
  const cspIssues = [];
  const runtimeErrors = [];

  async function withFreshChrome(tag, fn) {
    const userDataDir = fs.mkdtempSync(path.join(ROOT_DIR, 'screenshots-audit', `.chrome-${args.phase}-${tag}-`));
    const chromeProc = spawn(chromePath, [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--mute-audio',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let cdpWsUrl = '';
    let cdp = null;
    try {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Chrome DevTools startup timeout')), 15000);
        const onData = (chunk) => {
          const text = chunk.toString();
          const m = text.match(/DevTools listening on (ws:\/\/[^\s]+)/);
          if (m) {
            clearTimeout(timeout);
            cdpWsUrl = m[1];
            resolve();
          }
        };
        chromeProc.stderr.on('data', onData);
        chromeProc.stdout.on('data', onData);
      });

      const pagesList = await httpGetJson(cdpWsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list'));
      const tab = pagesList.find((t) => t.type === 'page') || pagesList[0];
      cdp = new CDPClient(tab.webSocketDebuggerUrl);
      await cdp.connect();
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Audits.enable');
      await cdp.send('Performance.enable');
      const httpErrors = [];
      const failedRequests = [];
      const requestMap = new Map();
      let pageRequests = [];
      let currentAuditPage = 'init';
      await cdp.send('Network.enable');
      if (args.cold) {
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      }
      cdp.on('Network.requestWillBeSent', (params) => {
        requestMap.set(params.requestId, {
          url: params.request?.url || '',
          type: params.type || '',
          encodedDataLength: 0,
          status: null,
          mimeType: ''
        });
      });
      cdp.on('Network.responseReceived', (params) => {
        const st = params.response?.status;
        const u = params.response?.url || '';
        const rec = requestMap.get(params.requestId) || { url: u, type: params.type || '', encodedDataLength: 0 };
        rec.status = st;
        rec.mimeType = params.response?.mimeType || '';
        rec.type = params.type || rec.type || '';
        rec.encodedDataLength = params.response?.encodedDataLength || rec.encodedDataLength || 0;
        requestMap.set(params.requestId, rec);
        if (st >= 400) {
          httpErrors.push({ page: currentAuditPage, status: st, url: u });
        }
      });
      cdp.on('Network.loadingFinished', (params) => {
        const rec = requestMap.get(params.requestId);
        if (rec) {
          if (typeof params.encodedDataLength === 'number' && params.encodedDataLength > 0) {
            rec.encodedDataLength = params.encodedDataLength;
          }
          pageRequests.push(rec);
          requestMap.delete(params.requestId);
        }
      });
      cdp.on('Network.loadingFailed', (params) => {
        requestMap.delete(params.requestId);
        if (!params.canceled) {
          failedRequests.push({ page: currentAuditPage, error: params.errorText || 'failed', type: params.type || '' });
        }
      });
      if (args.throttle) {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 400,
          downloadThroughput: Math.floor((400 * 1024) / 8),
          uploadThroughput: Math.floor((400 * 1024) / 8),
          connectionType: 'cellular4g'
        });
      }
      cdp.on('Audits.issueAdded', (params) => {
        const code = params.issue?.code;
        if (code === 'ContentSecurityPolicyIssue') {
          cspIssues.push(params.issue.details?.contentSecurityPolicyIssueDetails || {});
        }
      });
      cdp.on('Runtime.exceptionThrown', (params) => {
        runtimeErrors.push(params.exceptionDetails?.text || 'Uncaught exception');
      });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          window.__auditCLS = 0;
          window.__auditCLSSources = [];
          window.__auditLCP = null;
          window.__auditLCPElement = null;
          const describeNode = (n) => {
            if (!n || !n.tagName) return 'unknown';
            const tag = n.tagName.toLowerCase();
            const id = n.id ? '#' + n.id : '';
            const cls = (typeof n.className === 'string' && n.className.trim()) ? '.' + n.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
            return tag + id + cls;
          };
          try {
            new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                if (!entry.hadRecentInput) {
                  window.__auditCLS += entry.value;
                  if (entry.value >= 0.001) {
                    const srcs = (entry.sources || []).map(s => ({
                      node: describeNode(s.node),
                      prevY: s.previousRect ? Math.round(s.previousRect.y) : null,
                      currY: s.currentRect ? Math.round(s.currentRect.y) : null,
                      prevH: s.previousRect ? Math.round(s.previousRect.height) : null,
                      currH: s.currentRect ? Math.round(s.currentRect.height) : null
                    }));
                    window.__auditCLSSources.push({ value: Number(entry.value.toFixed(4)), t: Math.round(entry.startTime), sources: srcs });
                  }
                }
              }
            }).observe({ type: 'layout-shift', buffered: true });
          } catch (_) {}
          try {
            new PerformanceObserver((list) => {
              const entries = list.getEntries();
              const last = entries[entries.length - 1];
              if (last) {
                window.__auditLCP = Math.round(last.startTime);
                window.__auditLCPElement = {
                  node: describeNode(last.element),
                  url: last.url || '',
                  size: last.size || 0
                };
              }
            }).observe({ type: 'largest-contentful-paint', buffered: true });
          } catch (_) {}
        })()`
      });

      return await fn(cdp, {
        setPageLabel: (lbl) => { currentAuditPage = lbl; },
        resetPageRequests: () => { pageRequests = []; requestMap.clear(); },
        getPageRequests: () => pageRequests.slice(),
        httpErrors,
        failedRequests
      });
    } finally {
      if (cdp) {
        try { await cdp.send('Browser.close', {}, 2000); } catch (_) {}
        cdp.close();
      }
      try { chromeProc.stderr.destroy(); chromeProc.stdout.destroy(); } catch (_) {}
      if (process.platform === 'win32' && chromeProc.pid) {
        try { execFileSync('taskkill', ['/PID', String(chromeProc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
      } else {
        try { chromeProc.kill('SIGKILL'); } catch (_) {}
      }
      await new Promise((r) => setTimeout(r, 100));
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  try {
    // First decode PhonePe QR if BarcodeDetector is supported (so we never guess UPI VPA!)
    const qrDecoded = await withFreshChrome('qr', (cdp) => inspectQrImage(cdp, baseUrl));
    console.log('[QR Decode Check]', JSON.stringify(qrDecoded));

    const results = [];
    const allHttpErrors = [];
    const allFailedRequests = [];
    const screenshotPages = new Set(['home', 'product', 'cart', 'signin', 'contact', 'admin']);
    const screenshotWidths = new Set([360, 390, 768, 1280, 1440]);

    async function waitForPageReady(cdp, timeoutMs = 35000, slug = '') {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        try {
          const readyCheck = await cdp.eval(`(() => {
            if (document.readyState !== 'complete') return false;
            const slug = ${JSON.stringify(slug)};
            if (slug === 'home') {
              const cards = document.querySelectorAll('#productsGrid .product-card');
              if (cards.length === 0) return false;
              const vh = window.innerHeight || 800;
              const activeHomeImgs = Array.from(document.querySelectorAll('#productsGrid img')).filter((im) => {
                const st = getComputedStyle(im);
                if (st.display === 'none' || im.offsetParent === null) return false;
                const r = im.getBoundingClientRect();
                return im.getAttribute('loading') !== 'lazy' || r.top < vh * 1.1;
              });
              return activeHomeImgs.every((im) => im.complete && im.naturalWidth > 0);
            }
            if (slug === 'product') {
              const title = document.getElementById('productTitle')?.textContent || '';
              if (!title || /Loading Product/i.test(title)) return false;
              const relatedCards = document.querySelectorAll('#relatedProductsGrid .related-card');
              if (relatedCards.length === 0) return false;
              const activeImgs = Array.from(document.querySelectorAll('#mainImageStage img')).filter((im) => {
                const st = getComputedStyle(im);
                return st.display !== 'none' && im.offsetParent !== null && im.getAttribute('loading') !== 'lazy';
              });
              if (activeImgs.length === 0) return false;
              return activeImgs.every((im) => im.complete && im.naturalWidth > 0);
            }
            return true;
          })()`);
          if (readyCheck) {
            await cdp.eval(`Promise.race([document.fonts ? document.fonts.ready : Promise.resolve(), new Promise(r => setTimeout(r, 4000))])`).catch(() => {});
            await new Promise((r) => setTimeout(r, args.throttle ? 450 : 250));
            return;
          }
        } catch (_) {}
        await new Promise((r) => setTimeout(r, 200));
      }
    }

    for (const width of args.widths) {
      await withFreshChrome(`w${width}`, async (cdp, tracker) => {
        const isMobile = width <= 480;
        const height = isMobile ? MOBILE_HEIGHT : (width <= 768 ? TABLET_HEIGHT : (width >= 1920 ? 1080 : (width >= 1440 ? 900 : (width >= 1280 ? 800 : DESKTOP_HEIGHT))));
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor: isMobile ? 2 : 1,
          mobile: isMobile,
          screenWidth: width,
          screenHeight: height
        });

        const tStart = Date.now();
        for (const p of pages) {
          tracker.setPageLabel(`${p.slug}@${width}`);
          tracker.resetPageRequests();
          console.log(`[nav +${Math.round((Date.now() - tStart) / 1000)}s] ${width}px ${p.slug}`);
          const targetUrl = `${baseUrl}${p.path}`;
          try {
            await cdp.send('Page.navigate', { url: targetUrl }, 45000);
          } catch (navErr) {
            console.warn(`[retry nav] ${width}px ${p.slug}: ${navErr.message}`);
            await cdp.send('Page.navigate', { url: 'about:blank' }, 5000).catch(() => {});
            await cdp.send('Page.navigate', { url: targetUrl }, 45000);
          }
          await waitForPageReady(cdp, args.throttle ? 45000 : 15000, p.slug);

          if (p.slug === 'cart') {
            await seedTestCartBeforeNav(cdp, firstProduct);
            tracker.resetPageRequests();
            await cdp.send('Page.reload', { ignoreCache: Boolean(args.cold) });
            await waitForPageReady(cdp, args.throttle ? 45000 : 15000, p.slug);
          }

          const metrics = await collectPageMetrics(cdp, p.slug, width);

          // Check dynamic search surfaces (menu drawer search & active results banner) on home viewport
          if (p.slug === 'home' && !args.cold && !args.throttle) {
            const extraSearch = await cdp.eval(`(async () => {
              const out = { checked: 0, fails: [] };
              const checkWrap = (wrap, label) => {
                if (!wrap) return;
                const wr = wrap.getBoundingClientRect();
                const ico = wrap.querySelector('.search-icon');
                const inp = wrap.querySelector('input');
                if (!wr.width || !ico || !inp) return;
                out.checked += 1;
                const ir = ico.getBoundingClientRect();
                const inr = inp.getBoundingClientRect();
                const dy = Math.abs((ir.top + ir.height / 2) - (inr.top + inr.height / 2));
                const inside = ir.left >= wr.left - 1 && ir.right <= wr.right + 1 && ir.top >= wr.top - 1 && ir.bottom <= wr.bottom + 1;
                if (!inside || dy > 2.05) {
                  out.fails.push({ label, dy: Number(dy.toFixed(2)), inside });
                }
              };
              const menuBtn = document.getElementById('mobileMenuBtn');
              if (menuBtn && getComputedStyle(menuBtn).display !== 'none') {
                menuBtn.click();
                await new Promise(r => setTimeout(r, 320));
                checkWrap(document.querySelector('#mobileDrawerSearchForm .search-bar-wrap'), 'drawer');
                document.getElementById('mobileDrawerCloseBtn')?.click();
                await new Promise(r => setTimeout(r, 280));
              }
              const sInp = (document.querySelector('.mobile-search-strip') && getComputedStyle(document.querySelector('.mobile-search-strip')).display !== 'none')
                ? document.getElementById('mobileSearchInput')
                : document.getElementById('globalSearchInput');
              if (sInp) {
                sInp.value = 'Hair Oil';
                sInp.dispatchEvent(new Event('input', { bubbles: true }));
                await new Promise(r => setTimeout(r, 420));
                checkWrap(document.querySelector('#activeSearchBanner .search-bar-wrap'), 'results-banner');
                document.getElementById('btnClearSearchGlobal')?.click();
                await new Promise(r => setTimeout(r, 280));
              }
              return out;
            })()`);
            if (extraSearch) {
              metrics.geometry.searchChecked += extraSearch.checked;
              metrics.geometry.searchFailCount += extraSearch.fails.length;
              metrics.geometry.searchFails.push(...extraSearch.fails);
            }
          }
          const wireReqs = tracker.getPageRequests();
          const netTotalBytes = wireReqs.reduce((s, r) => s + (r.encodedDataLength || 0), 0);
          const netImageBytes = wireReqs.filter(r => r.type === 'Image' || /\.(png|jpe?g|webp|gif|svg)/i.test(r.url)).reduce((s, r) => s + (r.encodedDataLength || 0), 0);
          metrics.netTotalKB = Math.round(netTotalBytes / 1024);
          metrics.netImageKB = Math.round(netImageBytes / 1024);
          metrics.topRequests = wireReqs
            .slice()
            .sort((a, b) => (b.encodedDataLength || 0) - (a.encodedDataLength || 0))
            .slice(0, 8)
            .map(r => ({
              url: r.url.replace(baseUrl, ''),
              type: r.type,
              bytes: r.encodedDataLength || 0,
              kb: Number(((r.encodedDataLength || 0) / 1024).toFixed(1))
            }));

          if (!args.cold && !args.throttle && screenshotPages.has(p.slug) && screenshotWidths.has(width)) {
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, 30000);
            const shotPath = path.join(outDir, `${p.slug}-${width}.png`);
            fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
          }

          const bottomCheck = await collectBottomClearance(cdp);
          metrics.bottomCoveredCount = bottomCheck.bottomCoveredCount;
          metrics.bottomCoveredSample = bottomCheck.bottomCoveredSample;
          results.push(metrics);
        }
        allHttpErrors.push(...tracker.httpErrors);
        allFailedRequests.push(...tracker.failedRequests);
        console.log(`[Audit progress] completed viewport ${width}px (${results.length} checks so far)`);
      });
    }

    // Text zoom 125% & 150% search-bar geometry verification on key widths
    const zoomResults = [];
    if (!args.skipZoom && !args.cold && !args.throttle) {
      const zoomWidths = [320, 360, 390, 412, 768, 1024, 1280, 1920].filter((w) => args.widths.includes(w));
      await withFreshChrome('zoom', async (cdp) => {
        for (const zw of zoomWidths) {
          const isMob = zw <= 480;
          const zh = isMob ? MOBILE_HEIGHT : (zw <= 768 ? TABLET_HEIGHT : DESKTOP_HEIGHT);
          await cdp.send('Emulation.setDeviceMetricsOverride', { width: zw, height: zh, deviceScaleFactor: isMob ? 2 : 1, mobile: isMob });
          for (const pct of [125, 150]) {
            await cdp.send('Page.setFontSizes', { fontSizes: { standard: Math.round(16 * (pct / 100)) } });
            await cdp.send('Page.navigate', { url: `${baseUrl}/index.html` }, 30000);
            await waitForPageReady(cdp, 15000, 'home');
            const zr = await collectPageMetrics(cdp, `home-zoom${pct}`, zw);
            zoomResults.push({
              width: zw,
              zoomPct: pct,
              overflowPx: zr.overflowPx,
              searchChecked: zr.geometry.searchChecked,
              searchFailCount: zr.geometry.searchFailCount,
              searchFails: zr.geometry.searchFails,
              clipFailCount: zr.geometry.clipFailCount,
              horizontalFailCount: zr.geometry.horizontalFailCount
            });
          }
          await cdp.send('Page.setFontSizes', { fontSizes: { standard: 16 } });
        }
      });
    }

    const summary = {
      phase: args.phase,
      throttled: Boolean(args.throttle),
      coldCache: Boolean(args.cold),
      timestamp: new Date().toISOString(),
      qrDecoded,
      cspIssueCount: cspIssues.length,
      cspIssues: cspIssues.slice(0, 10),
      runtimeErrorCount: runtimeErrors.length,
      runtimeErrors: runtimeErrors.slice(0, 10),
      httpErrorCount: allHttpErrors.length,
      httpErrors: allHttpErrors.slice(0, 20),
      failedRequestCount: allFailedRequests.length,
      failedRequests: allFailedRequests.slice(0, 20),
      zoomResults,
      results
    };

    const outJson = path.join(ROOT_DIR, 'screenshots-audit', args.cold ? `audit-${args.phase}-cold.json` : `audit-${args.phase}.json`);
    fs.writeFileSync(outJson, JSON.stringify(summary, null, 2));

    console.log(`\n=== AUDIT SUMMARY (${args.phase.toUpperCase()}) ===`);
    console.log(`CSP Issues: ${cspIssues.length} | Runtime Errors: ${runtimeErrors.length} | HTTP Errors: ${allHttpErrors.length} | Failed Requests: ${allFailedRequests.length}`);
    let geomFailTotal = 0;
    const perViewportCounts = new Map();
    for (const r of results) {
      const g = r.geometry || {};
      const vpStat = perViewportCounts.get(r.width) || { search: 0, decor: 0, clip: 0, bounds: 0, hero: 0, fails: 0 };
      vpStat.search += g.searchChecked || 0;
      vpStat.decor += g.decorElementsChecked || 0;
      vpStat.clip += g.clipChecked || 0;
      vpStat.bounds += g.boundsChecked || 0;
      vpStat.hero += g.heroChecked || 0;
      const gFails = (g.searchFailCount || 0) + (g.decorFailCount || 0) + (g.clipFailCount || 0) + (g.horizontalFailCount || 0) + (g.heroFailCount || 0);
      vpStat.fails += gFails;
      perViewportCounts.set(r.width, vpStat);
      geomFailTotal += gFails;
      if (gFails > 0 || r.overflowPx > 0 || r.clippedControlsCount > 0 || r.fixedOverlapCount > 0 || r.bottomCoveredCount > 0 || (r.width <= 412 && r.smallControlsCount > 0) || r.smallFontInputs.length > 0 || r.brokenImgs.length > 0 || r.missingIconsCount > 0) {
        console.log(
          `[${gFails > 0 || r.overflowPx > 0 ? 'FAIL' : 'WARN'} ${r.slug} @ ${r.width}px] overflow=${r.overflowPx}px geomFails=${gFails} (s=${g.searchFailCount},d=${g.decorFailCount},c=${g.clipFailCount},h=${g.horizontalFailCount},hero=${g.heroFailCount || 0}) smallBtns=${r.smallControlsCount} overlap=${r.fixedOverlapCount} botCov=${r.bottomCoveredCount || 0} missingIcons=${r.missingIconsCount} CLS=${r.cls !== null ? r.cls.toFixed(3) : 'n/a'} KB=${r.totalTransferKB} (imgKB=${r.imageTransferKB}, wireKB=${r.netTotalKB})`
        );
        if (gFails > 0) {
          const printBucket = (bucket, items) => {
            if (!Array.isArray(items) || items.length === 0) return;
            for (const item of items) {
              const sel = item.selector || item.inputId || item.el || item.child || item.tag || '';
              const anc = item.ancSelector || item.anc || item.container || '';
              const txt = item.txt ? ` text=${JSON.stringify(item.txt)}` : '';
              const deltas = [];
              if (item.deltaX !== undefined) deltas.push(`dX=${item.deltaX}px`);
              if (item.deltaY !== undefined) deltas.push(`dY=${item.deltaY}px`);
              if (item.selfScrollDX !== undefined && item.selfScrollDX > 0) deltas.push(`selfSW-CW=${item.selfScrollDX}px`);
              if (item.selfScrollDY !== undefined && item.selfScrollDY > 0) deltas.push(`selfSH-CH=${item.selfScrollDY}px`);
              if (item.ancScrollDX !== undefined && item.ancScrollDX > 0) deltas.push(`ancSW-CW=${item.ancScrollDX}px`);
              if (item.ancScrollDY !== undefined && item.ancScrollDY > 0) deltas.push(`ancSH-CH=${item.ancScrollDY}px`);
              if (item.yDelta !== undefined) deltas.push(`yDelta=${item.yDelta}px`);
              if (item.overhangPx !== undefined) deltas.push(`overhang=${item.overhangPx}px/${item.allowedPx}px`);
              if (item.left !== undefined && item.right !== undefined) deltas.push(`left=${item.left}px right=${item.right}px vw=${item.vw}px`);
              if (item.imgW !== undefined && item.heroW !== undefined) deltas.push(`imgW=${item.imgW} heroW=${item.heroW}`);
              if (item.imgH !== undefined && item.heroH !== undefined) deltas.push(`imgH=${item.imgH} heroH=${item.heroH}`);
              if (item.renderedRatio !== undefined) deltas.push(`rendered=${item.renderedRatio} natural=${item.naturalRatio}`);
              const reasonStr = item.reason ? ` (${item.reason})` : '';
              const ancStr = anc ? ` in ${anc}` : '';
              console.log(`    -> [${bucket}] ${sel}${ancStr}${reasonStr}${txt}${deltas.length ? ' ' + deltas.join(' ') : ''}`);
            }
          };
          printBucket('search', g.searchFails);
          printBucket('decor', g.decorFails);
          printBucket('clip', g.clipFails);
          printBucket('horiz', g.horizontalFails);
          printBucket('hero', g.heroFails);
        }
      } else {
        console.log(
          `[PASS ${r.slug} @ ${r.width}px] overflow=0 geomFails=0 (checked s=${g.searchChecked},d=${g.decorElementsChecked},c=${g.clipChecked},h=${g.boundsChecked},hero=${g.heroChecked || 0}) smallBtns=${r.smallControlsCount} overlap=0 botCov=0 missingIcons=${r.missingIconsCount} FCP=${r.fcpMs}ms LCP=${r.lcpMs}ms CLS=${r.cls !== null ? r.cls.toFixed(3) : 'n/a'} KB=${r.totalTransferKB} (imgKB=${r.imageTransferKB}, wireKB=${r.netTotalKB})`
        );
      }
    }
    console.log('\n=== GEOMETRY CHECK COUNTS PER VIEWPORT ===');
    for (const [vwKey, st] of perViewportCounts.entries()) {
      console.log(`  Viewport ${vwKey}px: search=${st.search}, decor=${st.decor}, clip=${st.clip}, bounds=${st.bounds}, hero=${st.hero}, fails=${st.fails}`);
    }
    if (zoomResults.length > 0) {
      console.log('\n=== TEXT ZOOM VERIFICATION (125% & 150%) ===');
      for (const z of zoomResults) {
        const zFail = z.overflowPx > 0 || z.searchFailCount > 0 || z.horizontalFailCount > 0;
        if (zFail) geomFailTotal += 1;
        console.log(`  [${zFail ? 'FAIL' : 'PASS'} ${z.zoomPct}% @ ${z.width}px] search=${z.searchChecked} searchFails=${z.searchFailCount} overflow=${z.overflowPx} horizFails=${z.horizontalFailCount}`);
        if (zFail && Array.isArray(z.searchFails) && z.searchFails.length > 0) {
          z.searchFails.forEach((f) => console.log(`    -> [zoom-search] ${JSON.stringify(f)}`));
        }
      }
    }
    if (args.failOnGeometry && (geomFailTotal > 0 || cspIssues.length > 0 || runtimeErrors.length > 0 || allHttpErrors.length > 0)) {
      throw new Error(`Geometry/audit gate failed (geomFails=${geomFailTotal}, csp=${cspIssues.length}, runtimeErr=${runtimeErrors.length}, httpErr=${allHttpErrors.length})`);
    }
  } finally {
    if (serverProc) {
      if (process.platform === 'win32' && serverProc.pid) {
        try { execFileSync('taskkill', ['/PID', String(serverProc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (_) {}
      } else {
        try { serverProc.kill(); } catch (_) {}
      }
    }
  }
}

run().then(() => process.exit(0)).catch((err) => {
  console.error('Audit failed:', err);
  process.exit(1);
});
