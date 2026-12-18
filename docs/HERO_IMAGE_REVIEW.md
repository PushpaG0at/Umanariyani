# Hero Image Text, Spelling & Supply Audit (`HERO_IMAGE_REVIEW.md`)

Final approved audit of Slide 1 brand banner imagery for **UMANARAYNI AYURVEDA** on branch `creative-live`.

---

## 1. Slide 1 — Approved Brand Banner v3 (`hero-1-desktop-v3.jpg`, Active Live Asset)

- **Source File (`gitignored`, untracked)**: `public/design-preview/source/hero-1-desktop-v3.jpg` (`1344 x 756`, exact `16:9` aspect ratio `1.7778`, `693,515` bytes).
- **Approval Decision**: Native `1344 x 756` frame approved without artificial upscaling (`max desktop width capped cleanly at 1344w`).
- **Crop Rectangles**:
  - **Desktop (`16:9`, full native frame)**: `x: 0..1344, y: 0..756` (`no bottom crop needed`; corner sparkle watermark already absent).
  - **Mobile (`5:4`-like crop, full height)**: `x: 202..1142, y: 0..756` (`940 x 756`, exact `15.0%..85.0%` horizontal crop keeping the full title, subtitle, all three bottles, and symmetric aloe leaves inside with zero side strips).

### Every Visible Text Item Inspected at 100% Zoom (`1344 x 756`, 1:1 Pixels)

| Region | Exact Visible Text in Pixels | 100% Zoom Inspection Status |
|---|---|---|
| Top Sky (Headline) | `Umanarayni herbal` | Crisp, zero misspellings, zero smudges or backdrop artifacts. |
| Top Sky (Tagline) | `pure nature, pure care.` | Crisp, centered cleanly beneath headline. |
| Left Bottle (White Shampoo) | `Umanarayni` / `AYURVEDIC SHAMPOO` | Brand and product type crisp; small-print paragraph removed cleanly onto the triangle-pattern label paper with zero smudges or stray glyphs. |
| Center Bottle (Black Face Wash) | `Umanarayni` / `AYURVEDIC FACE WASH` / `Orange` / `Face Wash` | Brand and product type crisp; `"Tanning And Darkness Also Pimples Removal"` removed cleanly onto smooth ivory label paper with zero smudges or re-garbled text. |
| Right Bottle (Black Hair Oil) | `Umanarayni` / `AYURVEDIC HAIR OIL` | Brand and product type crisp; small-print paragraph removed cleanly onto white/gold swirl label paper with zero smudges or leftover characters. |
| Bottom-Right Corner | *(None — natural aloe spine & rock)* | Bottom-right 4-point sparkle watermark completely absent; foliage/rock texture intact (`no bottom crop required`). |

### Generated Responsive WebP Variants (`public/images/hero/`, All Under Budgets)

| Variant File | Dimensions | Quality | Bytes | Size (KB) | Budget Check |
|---|---|---:|---:|---:|---|
| `hero-1-v3-desktop-640w.webp` | `640 x 360` | 85 | 39,384 | 38.46 KB | PASS (`<= 120 KB` target) |
| `hero-1-v3-desktop-960w.webp` | `960 x 540` | 84 | 71,042 | 69.38 KB | PASS (`<= 120 KB` target) |
| `hero-1-v3-desktop-1280w.webp` | `1280 x 720` | 82 | 89,002 | 86.92 KB | PASS (`<= 120 KB` target) |
| `hero-1-v3-desktop-1344w.webp` | `1344 x 756` | 82 | 105,566 | 103.09 KB | PASS (`<= 120 KB` target, `<= 150 KB` cap) |
| `hero-1-v3-mobile-480w.webp` | `480 x 386` | 84 | 34,638 | 33.83 KB | PASS (`<= 90 KB` cap) |
| `hero-1-v3-mobile-720w.webp` | `720 x 579` | 82 | 51,430 | 50.22 KB | PASS (`<= 90 KB` cap) |
| `hero-1-v3-mobile-940w.webp` | `940 x 756` | 82 | 77,438 | 75.62 KB | PASS (`<= 90 KB` cap) |

---

## 2. Retired Assets
- Removed obsolete `public/images/hero/hero-1-v2-*` variants from `creative-live` after replacing all references in `public/index.html` and `public/data/hero-slides.json`.
- Original full-size sources remain gitignored under `public/design-preview/source/` (`hero-1-desktop.jpg`, `hero-1-desktop-v2.jpg`, `hero-1-desktop-v3.jpg`).
