# Hero Image Text, Spelling & Supply Audit (`HERO_IMAGE_REVIEW.md`)

Final approved audit of Slide 1 brand banner imagery for **UMANARAYNI AYURVEDA** on branch `creative-live`.

---

## 1. Slide 1 — Approved Brand Banner v4 (`hero-1-desktop-v4.jpg`, Active Live Asset)

- **Source File (`gitignored`, untracked)**: `public/design-preview/source/hero-1-desktop-v4.jpg` (`1024 x 576`, exact un-stretched `16:9` aspect ratio `1.7778`, `119,966` bytes).
- **Upscaling Policy**: Desktop variants use **only native widths up to `1024px`** (`640w`, `960w`, `1024w` — zero upscaling). Mobile crop (`18%..82%` horizontal = `656 x 576`) uses **only native widths up to `656px`** (`480w`, `656w` — zero upscaling).
- **Crop Rectangles**:
  - **Desktop (`16:9`, full native frame)**: `x: 0..1024, y: 0..576`.
  - **Mobile (`18%..82%` centered crop, full height)**: `x: 184..840, y: 0..576` (`656 x 576`, natural tall bottle proportions, full headline/subtitle and all three bottles cleanly centered with edge breathing room).

### Every Visible Text Item Inspected at 100% Zoom (`1024 x 576` + `480x360` Label Zoom)

| Region | Exact Visible Text in Pixels | 100% Zoom Inspection Status |
|---|---|---|
| Top Sky (Headline) | `Umanarayni herbal` | Crisp, zero misspellings, centered cleanly over sky. |
| Top Sky (Tagline) | `pure nature, pure care.` | Crisp, centered cleanly beneath headline. |
| Left Bottle (White Shampoo) | `Umanarayni` / `AYURVEDIC SHAMPOO` | Brand and product type clean; small-print bottom paragraph completely absent. |
| Center Bottle (Black Face Wash) | `Umanarayni` / `AYURVEDIC FACE WASH` / `Orange` / `Face Wash` | Brand and product type crisp; `"Tanning And Darkness Also Pimples Removal"` claim completely absent. |
| Right Bottle (Black Hair Oil) | `Umanarayni` / `AYURVEDIC HAIR OIL` | Brand and product type crisp; small-print bottom paragraph completely absent. |
| Bottom-Right Corner (Desktop Only) | *(Small 4-point Gemini sparkle mark on lower-right aloe leaf)* | Sits outside mobile crop (`x > 840`); unobtrusive in outer desktop corner. Retained uncut per no-paint / full-frame spec. |

### Generated Responsive WebP Variants (`public/images/hero/`, All Under Budgets)

| Variant File | Dimensions | Quality | Bytes | Size (KB) | Budget Check |
|---|---|---:|---:|---:|---|
| `hero-1-v4-desktop-640w.webp` | `640 x 360` | 85 | 50,238 | 49.06 KB | PASS (`<= 120 KB` target) |
| `hero-1-v4-desktop-960w.webp` | `960 x 540` | 84 | 75,676 | 73.90 KB | PASS (`<= 120 KB` target) |
| `hero-1-v4-desktop-1024w.webp` | `1024 x 576` | 84 | 89,274 | 87.18 KB | PASS (`<= 120 KB` target, `<= 150 KB` cap) |
| `hero-1-v4-mobile-480w.webp` | `480 x 421` | 84 | 37,088 | 36.22 KB | PASS (`<= 90 KB` cap) |
| `hero-1-v4-mobile-656w.webp` | `656 x 576` | 84 | 57,994 | 56.63 KB | PASS (`<= 90 KB` cap) |

---

## 2. Retired Assets
- Removed obsolete `public/images/hero/hero-1-v2-*` and `public/images/hero/hero-1-v3-*` variants from `creative-live`.
- Original full-size sources remain gitignored under `public/design-preview/source/`.
