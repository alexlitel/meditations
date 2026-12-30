/**
 * Meditations Canvas Engine (High-Performance Edition)
 * Pure HTML5 <canvas> generative layered gradient renderer going beyond CSS gradient limits
 * with sculpted non-linear gradient cutoffs (waves, sweeping S-curves, scalloped arches,
 * stepped terraces, curved lenses, and folded facets) + vivid solid pigment mixing:
 * - Pre-baked dual offscreen scene buffers with zero-copy A/B buffer swap on transition end
 * - Zero-CPU idle hold timer (RAF runs only during active crossfades or optional drift)
 * - Strict 15-card history cap with automatic cache pruning for inactive cards
 * - Cached offscreen tiles + cached CanvasPatterns with reused DOMMatrix (zero per-frame allocations)
 * - Arbitrary high-resolution offscreen export (HD, 4K, Square, Phone, Viewport)
 */
(function (global) {
    'use strict';

    // ---------- Math & Random Utilities ----------

    function rand(min, max) {
        return min + Math.random() * (max - min);
    }

    function randInt(min, max) {
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }

    function pick(arr) {
        return arr[Math.floor(Math.random() * arr.length)];
    }

    function shuffle(arr) {
        const out = arr.slice();
        for (let i = out.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = out[i];
            out[i] = out[j];
            out[j] = tmp;
        }
        return out;
    }

    function clamp(val, min, max) {
        return Math.min(max, Math.max(min, val));
    }

    function easeInOutCubic(t) {
        return t < 0.5
            ? 4 * t * t * t
            : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }

    function hslToRgba(h, s, l, a) {
        const hue = ((h % 360) + 360) % 360;
        const sat = clamp(s, 0, 100) / 100;
        const lig = clamp(l, 0, 100) / 100;
        const c = (1 - Math.abs(2 * lig - 1)) * sat;
        const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
        const m = lig - c / 2;
        let r = 0, g = 0, b = 0;

        if (hue < 60) { r = c; g = x; }
        else if (hue < 120) { r = x; g = c; }
        else if (hue < 180) { g = c; b = x; }
        else if (hue < 240) { g = x; b = c; }
        else if (hue < 300) { r = x; b = c; }
        else { r = c; b = x; }

        const R = Math.round((r + m) * 255);
        const G = Math.round((g + m) * 255);
        const B = Math.round((b + m) * 255);
        if (a >= 0.999) {
            return `rgb(${R}, ${G}, ${B})`;
        }
        return `rgba(${R}, ${G}, ${B}, ${+a.toFixed(3)})`;
    }

    function hexToRgba(hex, a = 1) {
        if (a >= 0.999) return hex;
        const clean = hex.replace('#', '');
        const r = parseInt(clean.slice(0, 2), 16);
        const g = parseInt(clean.slice(2, 4), 16);
        const b = parseInt(clean.slice(4, 6), 16);
        return `rgba(${r}, ${g}, ${b}, ${+a.toFixed(3)})`;
    }

    function parseRgb(colorStr) {
        if (!colorStr) return [128, 128, 128];
        if (colorStr.startsWith('#')) {
            const clean = colorStr.slice(1);
            return [
                parseInt(clean.slice(0, 2), 16),
                parseInt(clean.slice(2, 4), 16),
                parseInt(clean.slice(4, 6), 16)
            ];
        }
        const m = colorStr.match(/\d+/g);
        if (m && m.length >= 3) {
            return [+m[0], +m[1], +m[2]];
        }
        return [128, 128, 128];
    }

    function luminance(colorStr) {
        const [r, g, b] = parseRgb(colorStr);
        return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    }

    function colorDist(c1, c2) {
        const [r1, g1, b1] = parseRgb(c1);
        const [r2, g2, b2] = parseRgb(c2);
        return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
    }

    function withAlpha(colorStr, alpha) {
        const a = clamp(alpha, 0, 1);
        const [r, g, b] = parseRgb(colorStr);
        if (a >= 0.999) return `rgb(${r}, ${g}, ${b})`;
        return `rgba(${r}, ${g}, ${b}, ${+a.toFixed(3)})`;
    }

    /**
     * Curates a tight, gallery-grade 5-role color chord from any paletteContext:
     * - ground: anchors the painting
     * - primary: dominant field color (guaranteed distinct from ground)
     * - secondary: counter-field color (distinct from ground & primary)
     * - accent: high-contrast punctuation color (for zips / focal planes)
     * - glow: luminous highlight/midtone for soft internal radiance
     */
    function buildColorChord(paletteCtx) {
        const ground = paletteCtx.ground;
        const pickDistinct = (avoidList, minDist = 75) => {
            let best = paletteCtx.sampleSolid();
            let bestScore = -1;
            for (let attempt = 0; attempt < 12; attempt++) {
                const cand = paletteCtx.sampleSolid();
                let minD = Infinity;
                for (let j = 0; j < avoidList.length; j++) {
                    const d = colorDist(cand, avoidList[j]);
                    if (d < minD) minD = d;
                }
                if (minD >= minDist) return cand;
                if (minD > bestScore) {
                    bestScore = minD;
                    best = cand;
                }
            }
            return best;
        };

        const primary = pickDistinct([ground], 85);
        const secondary = pickDistinct([ground, primary], 80);
        const accent = pickDistinct([ground, primary, secondary], 110);
        const glow = pickDistinct([ground, accent], 65);
        return { ground, primary, secondary, accent, glow, list: [primary, secondary, accent, glow] };
    }

    function createOffscreen(w, h) {
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w));
        c.height = Math.max(1, Math.round(h));
        return c;
    }

    function releaseCanvas(c) {
        if (c) {
            c.width = 0;
            c.height = 0;
        }
    }

    const HAS_DOM_MATRIX = typeof DOMMatrix === 'function';
    const SHARED_MATRIX = HAS_DOM_MATRIX ? new DOMMatrix() : null;

    // ---------- Expansive Curated Pigment Swatches ----------

    const BAUHAUS_SPECTRUM = [
        '#e63222', '#ff5a1f', '#ff8811', '#f4b400', '#ffd60a', '#c5e01b',
        '#4cb944', '#008f5a', '#00a896', '#00b4d8', '#1982c4', '#0047ab',
        '#1b2cc1', '#3a0ca3', '#6a2c91', '#b5179e', '#e63973', '#ff758f',
        '#c8553d', '#b07d2b', '#5f7a4b', '#2a4d69', '#8ecae6', '#ffcad4',
        '#f6f2e9', '#e7e1d3', '#1d1e22', '#34363c'
    ];

    const ALBERS_PIGMENTS = [
        '#c92a2a', '#d9480f', '#e67700', '#f08c00', '#d4a329', '#74b816',
        '#2b8a3e', '#0b7285', '#1864ab', '#1c3879', '#4c3a7d', '#862e9c',
        '#c2255c', '#e8596e', '#a63d2f', '#7f4f24', '#6b705c', '#4a6fa5',
        '#72a1e5', '#a5d8ff', '#ffe066', '#f4efe6', '#dfd7c8', '#16181d'
    ];

    // Deep glowing mineral & veil pigments (Rothko / Scully / Steir / Marden)
    const ROTHKO_SCULLY_PIGMENTS = [
        '#5a121b', '#8c1d2c', '#b53a2a', '#c96f28', '#e3a63b', '#f2cf7e',
        '#231c1a', '#3d2b24', '#6d4c3d', '#9b846d', '#d8cec0', '#162038',
        '#243d6b', '#415f8a', '#244b4d', '#3e6e68', '#4c264a', '#7c456c'
    ];

    // Expansive 70s–90s Post-Painterly / Neo-Geo simultaneous-contrast pigments (Kelly / Herrera / Heilmann / Halley)
    const POST_PAINTERLY_PIGMENTS = [
        '#e31c23', '#ff4d2e', '#ff7b00', '#ffd000', '#b8e100', '#00a84f',
        '#008060', '#00a6b4', '#0072ce', '#0033a0', '#3f1a8c', '#8e1c8e',
        '#e01e6b', '#ff6e91', '#9c5a75', '#2f455c', '#586f7c', '#c5d5d9',
        '#e8dcc8', '#faf7f0', '#141519', '#2b2d34'
    ];

    // 1980s Silicon Dreams / Bosch FGS-4000 / Quantel Paintbox / early SGI phosphor & chrome pigments
    const SILICON_DREAMS_PIGMENTS = [
        '#0c1026', '#161233', '#1b2448', '#2a1a4e',
        '#0055ff', '#2a7bff', '#00d4ff', '#38e8d6',
        '#ff1e8e', '#ff4d2e', '#ff8500', '#ffb800',
        '#c8f000', '#00c47a', '#6d28d9', '#4a145c',
        '#006d77', '#cfd8e3', '#8fa0b5', '#f4efe4'
    ];

    // 1990s Global Village Coffeehouse pigments (espresso, roasted sienna, terracotta, mustard ochre, faded sage, muted teal, dusty plum, kraft parchment)
    const COFFEEHOUSE_PIGMENTS = [
        '#2e1b14', '#4a2c20', '#6b3f2b', '#8f4f33',
        '#b85d38', '#c97a40', '#d49a3a', '#e2b857',
        '#6f7b58', '#8a9670', '#3e6259', '#537a76',
        '#5a394b', '#8c5666', '#b57b78', '#d7b89c',
        '#e8d8be', '#f2e8d5'
    ];

    // Memphis Milano 1981–1986 pigments (pale mint, coral, lemon, cobalt, cyan, bubblegum pink, warm cream, lavender, graphic ink black)
    const MEMPHIS_PIGMENTS = [
        '#9ef0d0', '#ff6b6b', '#ffe66d', '#2b59c3', '#4ecdc4', '#ff8fab',
        '#faf3e0', '#cdb4db', '#ff9f1c', '#18181b', '#f4f1de', '#e63946'
    ];

    // Giorgio Morandi pigments (chalky titanium white, raw linen, warm putty, muted celadon, pale slate, dusty clay, soft taupe, graphite)
    const MORANDI_PIGMENTS = [
        '#f6f4ee', '#eae4d8', '#d6ccc0', '#c2bcb0', '#b7c4b8', '#9fb0a4',
        '#a6b2bd', '#8b99a6', '#c7a796', '#b08f7e', '#9c9288', '#5c5a58'
    ];

    // Risograph soy-ink pigments (fluorescent pink, federal blue, sunflower yellow, hunter green, bright red, teal, soy black)
    const RISOGRAPH_PIGMENTS = [
        '#ff48b0', '#2d5da1', '#ffb511', '#007856', '#f15060', '#00838a',
        '#765ba7', '#ff6c2f', '#1d1d1b'
    ];

    // 1970s Supergraphics pigments (burnt orange, harvest gold, avocado, espresso brown, rust, ochre, warm cream, mustard)
    const SUPERGRAPHICS_PIGMENTS = [
        '#d95d24', '#e6a82e', '#6b7f36', '#3d251e', '#b03a24', '#cc8b2c',
        '#f4ead5', '#d49a2a', '#8c4a27', '#4e5d2a', '#261814'
    ];

    function mixColor(c1, c2, t) {
        const [r1, g1, b1] = parseRgb(c1);
        const [r2, g2, b2] = parseRgb(c2);
        const k = clamp(t, 0, 1);
        const r = Math.round(r1 + (r2 - r1) * k);
        const g = Math.round(g1 + (g2 - g1) * k);
        const b = Math.round(b1 + (b2 - b1) * k);
        return `rgb(${r}, ${g}, ${b})`;
    }

    const SUPPORTS_CTX_FILTER = (() => {
        try {
            const c = document.createElement('canvas');
            c.width = 1;
            c.height = 1;
            const t = c.getContext('2d');
            return Boolean(t && 'filter' in t);
        } catch {
            return false;
        }
    })();

    function computeLayerFeather(layer, edgeSoftness, minDim) {
        const s = clamp(edgeSoftness ?? 0.5, 0, 1);
        // Keep Hard (0–10%) razor-sharp so hard edges stay crisp at 0%
        if (s <= 0.12) return 0;

        const bias = layer.edgeBias || (layer.softFlag ? 'soft' : 'hard');
        let px = 0;

        if (bias === 'soft') {
            // Smooth ramp from 0.12 to 1.0, max blur ~5.5% of minDim
            px = Math.pow((s - 0.12) / 0.88, 1.15) * (minDim * 0.055);
        } else if (bias === 'asymmetric') {
            // Smooth ramp starting at 0.18, max blur ~4.2% of minDim (visible at 50%)
            px = s > 0.18 ? Math.pow((s - 0.18) / 0.82, 1.3) * (minDim * 0.042) : 0;
        } else {
            // 'hard' bias starts softening smoothly at 0.25 instead of 0.65, preserving hierarchy
            px = s > 0.25 ? Math.pow((s - 0.25) / 0.75, 1.45) * (minDim * 0.032) : 0;
        }

        const rounded = Math.round(px);
        if (rounded < 1) return 0;
        return clamp(rounded, 1, 48);
    }

    // ---------- Palette Generation ----------

    function createPaletteContext(paletteName) {
        const baseHue = rand(0, 360);

        switch (paletteName) {
            case 'spectrum': {
                const pool = shuffle(BAUHAUS_SPECTRUM).slice(0, randInt(8, 15));
                const ground = pick(['#f6f2e9', '#16171a', pool[0], pool[1]]);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? (Math.random() < 0.35 ? rand(0.75, 1.0) : rand(0.24, 0.62));
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'albers': {
                const pool = shuffle(ALBERS_PIGMENTS).slice(0, randInt(7, 13));
                const ground = pick(['#f4efe6', '#16181d', pool[0], pool[1]]);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? (Math.random() < 0.35 ? rand(0.78, 1.0) : rand(0.24, 0.62));
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'chromatic': {
                const count = randInt(10, 18);
                const pool = [];
                for (let i = 0; i < count; i++) {
                    const h = (baseHue + i * (360 / count) + rand(-14, 14)) % 360;
                    pool.push(hslToRgba(h, rand(64, 98), rand(34, 72), 1));
                }
                pool.push('#f7f5ef', '#141518');
                const ground = pick(['#f7f5ef', '#141518', pool[0]]);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const h = rand(0, 360);
                        const a = alphaOverride ?? (Math.random() < 0.35 ? rand(0.78, 1.0) : rand(0.24, 0.6));
                        return hslToRgba(h, rand(64, 96), rand(36, 70), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'painterly': {
                const schemes = [
                    [baseHue, baseHue + 32, baseHue + 155, baseHue + 205, baseHue + 90],
                    [baseHue, baseHue + 115, baseHue + 235, baseHue + 25, baseHue + 175],
                    [baseHue, baseHue + 50, baseHue + 180, baseHue + 220, baseHue + 300],
                ];
                const hues = pick(schemes);
                const groundHue = hues[0];
                const isLightGround = Math.random() > 0.25;
                const ground = isLightGround
                    ? hslToRgba(groundHue, rand(12, 26), rand(88, 95), 1)
                    : hslToRgba(groundHue, rand(18, 34), rand(11, 18), 1);
                return {
                    name: paletteName,
                    isPigment: false,
                    ground,
                    sample(alphaOverride) {
                        const h = pick(hues) + rand(-18, 18);
                        const s = rand(38, 78);
                        const l = isLightGround ? rand(36, 72) : rand(42, 76);
                        const a = alphaOverride ?? rand(0.16, 0.52);
                        return hslToRgba(h, s, l, a);
                    },
                    sampleSolid() {
                        if (Math.random() < 0.14) return isLightGround ? '#f6f4ee' : '#17171a';
                        const h = pick(hues) + rand(-22, 22);
                        return hslToRgba(h, rand(50, 88), rand(32, 72), 1);
                    }
                };
            }

            case 'warm': {
                const hues = [rand(345, 360), rand(5, 32), rand(32, 54), rand(320, 345), rand(14, 24)];
                return {
                    name: paletteName,
                    isPigment: false,
                    ground: hslToRgba(rand(22, 42), rand(28, 45), rand(90, 96), 1),
                    sample(alphaOverride) {
                        const h = pick(hues) + rand(-12, 12);
                        return hslToRgba(h, rand(52, 88), rand(42, 72), alphaOverride ?? rand(0.16, 0.5));
                    },
                    sampleSolid() {
                        if (Math.random() < 0.12) return '#fbf6ee';
                        const h = pick(hues) + rand(-14, 14);
                        return hslToRgba(h, rand(58, 92), rand(36, 72), 1);
                    }
                };
            }

            case 'cool': {
                const hues = [rand(175, 205), rand(205, 235), rand(235, 265), rand(150, 175), rand(265, 290)];
                return {
                    name: paletteName,
                    isPigment: false,
                    ground: hslToRgba(rand(195, 225), rand(22, 38), rand(90, 96), 1),
                    sample(alphaOverride) {
                        const h = pick(hues) + rand(-12, 12);
                        return hslToRgba(h, rand(42, 82), rand(36, 72), alphaOverride ?? rand(0.16, 0.5));
                    },
                    sampleSolid() {
                        if (Math.random() < 0.12) return '#f2f7fa';
                        const h = pick(hues) + rand(-14, 14);
                        return hslToRgba(h, rand(48, 88), rand(30, 72), 1);
                    }
                };
            }

            case 'pastel': {
                const hues = [baseHue, baseHue + 55, baseHue + 125, baseHue + 195, baseHue + 270];
                return {
                    name: paletteName,
                    isPigment: false,
                    ground: hslToRgba(baseHue, 24, 96, 1),
                    sample(alphaOverride) {
                        const h = pick(hues) + rand(-20, 20);
                        return hslToRgba(h, rand(42, 72), rand(72, 88), alphaOverride ?? rand(0.22, 0.55));
                    },
                    sampleSolid() {
                        const h = pick(hues) + rand(-24, 24);
                        return hslToRgba(h, rand(46, 78), rand(68, 88), 1);
                    }
                };
            }

            case 'nocturne': {
                const hues = [baseHue, baseHue + 45, baseHue + 140, baseHue + 190, baseHue + 250];
                return {
                    name: paletteName,
                    isPigment: false,
                    ground: hslToRgba(baseHue, rand(22, 38), rand(6, 12), 1),
                    sample(alphaOverride) {
                        const h = pick(hues) + rand(-16, 16);
                        return hslToRgba(h, rand(42, 84), rand(24, 58), alphaOverride ?? rand(0.18, 0.54));
                    },
                    sampleSolid() {
                        const h = pick(hues) + rand(-18, 18);
                        return hslToRgba(h, rand(44, 86), rand(18, 56), 1);
                    }
                };
            }

            case 'earth': {
                const hues = [14, 26, 38, 52, 82, 148, 202];
                return {
                    name: paletteName,
                    isPigment: false,
                    ground: hslToRgba(38, rand(22, 34), rand(89, 94), 1),
                    sample(alphaOverride) {
                        const h = pick(hues) + rand(-10, 10);
                        return hslToRgba(h, rand(26, 58), rand(34, 66), alphaOverride ?? rand(0.18, 0.52));
                    },
                    sampleSolid() {
                        if (Math.random() < 0.14) return '#f3ede1';
                        const h = pick(hues) + rand(-10, 10);
                        return hslToRgba(h, rand(30, 64), rand(28, 66), 1);
                    }
                };
            }

            case 'random':
            default: {
                return {
                    name: 'random',
                    isPigment: false,
                    ground: '#ffffff',
                    sample(alphaOverride) {
                        const r = randInt(0, 255);
                        const g = randInt(0, 255);
                        const b = randInt(0, 255);
                        const raw = +Math.random().toFixed(2);
                        const a = alphaOverride ?? (raw > 0.5 ? 0.5 : raw < 0.14 ? 0.14 : raw);
                        return `rgba(${r}, ${g}, ${b}, ${+a.toFixed(3)})`;
                    },
                    sampleSolid() {
                        return `rgb(${randInt(0, 255)}, ${randInt(0, 255)}, ${randInt(0, 255)})`;
                    }
                };
            }

            case 'rothko': {
                const pool = shuffle(ROTHKO_SCULLY_PIGMENTS).slice(0, randInt(6, 11));
                const ground = pick(['#1e1718', '#162038', '#3d2b24', pool[0]]);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? (Math.random() < 0.45 ? rand(0.62, 0.94) : rand(0.32, 0.68));
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'hardedge': {
                const pool = shuffle(POST_PAINTERLY_PIGMENTS).slice(0, randInt(7, 13));
                const ground = pick(['#faf7f0', '#141519', pool[0], pool[1]]);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? (Math.random() < 0.55 ? rand(0.84, 1.0) : rand(0.38, 0.72));
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'silicon': {
                const accents = shuffle(SILICON_DREAMS_PIGMENTS.slice(4));
                const pool = accents.slice(0, randInt(6, 10));
                const ground = pick(['#0c1026', '#161233', '#1b2448', '#2a1a4e', '#dce3ec']);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? (Math.random() < 0.55 ? rand(0.82, 1.0) : rand(0.4, 0.78));
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'coffeehouse': {
                const pool = shuffle(COFFEEHOUSE_PIGMENTS).slice(0, randInt(7, 12));
                const ground = pick(['#f2e8d5', '#e8d8be', '#2e1b14', '#4a2c20', '#d7b89c']);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? (Math.random() < 0.45 ? rand(0.72, 0.96) : rand(0.32, 0.64));
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'memphis': {
                const pool = shuffle(MEMPHIS_PIGMENTS).slice(0, randInt(6, 10));
                const ground = pick(['#faf3e0', '#f4f1de', '#e8f7f0', '#ffeef2', '#18181b']);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? (Math.random() < 0.7 ? rand(0.88, 1.0) : rand(0.55, 0.85));
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'morandi': {
                const pool = shuffle(MORANDI_PIGMENTS).slice(0, randInt(6, 10));
                const ground = pick(['#f6f4ee', '#eae4d8', '#e2ded6', '#d9dfd9']);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? (Math.random() < 0.5 ? rand(0.62, 0.92) : rand(0.28, 0.58));
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'risograph': {
                const pool = shuffle(RISOGRAPH_PIGMENTS).slice(0, randInt(4, 7));
                const ground = pick(['#f7f3e8', '#f2ede1', '#fbf9f3']);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? rand(0.55, 0.88);
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }

            case 'supergraphics': {
                const pool = shuffle(SUPERGRAPHICS_PIGMENTS).slice(0, randInt(6, 10));
                const ground = pick(['#f4ead5', '#ebd9b7', '#3d251e', '#261814']);
                return {
                    name: paletteName,
                    isPigment: true,
                    ground,
                    sample(alphaOverride) {
                        const a = alphaOverride ?? (Math.random() < 0.65 ? rand(0.84, 1.0) : rand(0.45, 0.78));
                        return hexToRgba(pick(pool), a);
                    },
                    sampleSolid() {
                        return pick(pool);
                    }
                };
            }
        }
    }

    function pickBlendMode(blendProfile, layerIndex) {
        if (layerIndex === 0 || blendProfile === 'solidgrad') return 'source-over';
        switch (blendProfile) {
            case 'luminous':
                return pick(['source-over', 'source-over', 'soft-light', 'screen', 'lighten']);
            case 'watercolor':
                return pick(['multiply', 'source-over', 'multiply', 'source-over', 'darken']);
            case 'vivid':
                return pick(['overlay', 'hard-light', 'source-over', 'soft-light', 'source-over']);
            case 'overprint':
                return pick(['multiply', 'source-over', 'darken', 'multiply', 'source-over']);
            case 'solarize':
                return pick(['source-over', 'source-over', 'source-over', 'difference', 'exclusion', 'overlay']);
            case 'normal':
            default:
                return 'source-over';
        }
    }

    const heroBlend = (profile, idx, fallback = 'source-over') =>
        (idx === 0 || profile === 'normal' || profile === 'solidgrad') ? fallback : pickBlendMode(profile, idx);

    // ---------- CSS-Accurate Linear Gradient Helper ----------

    function createAngleLinearGradient(ctx, w, h, angleDeg) {
        const rad = (angleDeg * Math.PI) / 180;
        const dx = Math.sin(rad);
        const dy = -Math.cos(rad);
        const halfLen = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
        const cx = w / 2;
        const cy = h / 2;
        return ctx.createLinearGradient(
            cx - dx * halfLen,
            cy - dy * halfLen,
            cx + dx * halfLen,
            cy + dy * halfLen
        );
    }

    // ---------- Abstract Expressionism Layer (1950s–1990s Hard-Edge & Soft-Edge) ----------

    class AbExLayer {
        constructor(spec) {
            Object.assign(this, spec);
            this._fullCanvas = null;
            this._fullKey = '';
            this._featherCanvas = null;
            this._featherKey = '';
        }

        clearCache() {
            releaseCanvas(this._fullCanvas);
            this._fullCanvas = null;
            this._fullKey = '';
            releaseCanvas(this._featherCanvas);
            this._featherCanvas = null;
            this._featherKey = '';
        }

        _fillWithGradientOrSolid(ctx, w, h) {
            if (this.fillMode === 'solid') {
                return this.color;
            }
            const grad = this.gradType === 'radial'
                ? ctx.createRadialGradient(
                    w * (this.cx ?? 0.5), h * (this.cy ?? 0.5), 0,
                    w * (this.cx ?? 0.5), h * (this.cy ?? 0.5),
                    Math.max(1, Math.hypot(w, h) * (this.gradRadius ?? 0.55))
                )
                : createAngleLinearGradient(ctx, w, h, this.gradAngle ?? 0);
            for (let i = 0; i < this.stops.length; i++) {
                grad.addColorStop(clamp(this.stops[i].pos, 0, 1), this.stops[i].color);
            }
            return grad;
        }

        draw(ctx, w, h, driftPhase, useCache, opts) {
            const soft = clamp(opts?.edgeSoftness ?? 0.5, 0, 1);
            const wave = driftPhase !== 0 ? Math.sin(driftPhase * 0.55) * 4 : 0;
            const ox = (this.vx || 0) * wave * w * 0.35;
            const oy = (this.vy || 0) * wave * h * 0.35;

            ctx.save();
            ctx.globalCompositeOperation = this.blendMode || 'source-over';

            if (useCache && driftPhase !== 0 && (this.vx || this.vy)) {
                const key = `${w}x${h}x${Math.round(soft * 100)}`;
                if (!this._fullCanvas || this._fullKey !== key) {
                    if (!this._fullCanvas || this._fullCanvas.width !== w || this._fullCanvas.height !== h) {
                        releaseCanvas(this._fullCanvas);
                        this._fullCanvas = createOffscreen(w, h);
                    }
                    const fCtx = this._fullCanvas.getContext('2d');
                    fCtx.clearRect(0, 0, w, h);
                    this._paint(fCtx, w, h, soft);
                    this._fullKey = key;
                }
                ctx.drawImage(this._fullCanvas, ox, oy);
                ctx.restore();
                return;
            }

            if (ox !== 0 || oy !== 0) {
                ctx.translate(ox, oy);
            }
            this._paint(ctx, w, h, soft);
            ctx.restore();
        }

        _paint(ctx, w, h, soft) {

            if (this.kind === 'zip') {
                // Barnett Newman full-bleed high-contrast zip slicing through a field
                const span = this.vertical ? w : h;
                const thick = Math.max(2, Math.round(span * this.thickness));
                const pos = (this.vertical ? w : h) * this.pos;

                if (this.vertical) {
                    const grad = ctx.createLinearGradient(pos - thick * 0.5, 0, pos + thick * 0.5, 0);
                    if (soft > 0.55 && this.softEdgeColor) {
                        grad.addColorStop(0, this.softEdgeColor);
                        grad.addColorStop(0.28, this.color);
                        grad.addColorStop(0.72, this.color);
                        grad.addColorStop(1, this.softEdgeColor);
                        ctx.fillStyle = grad;
                    } else {
                        ctx.fillStyle = this.color;
                    }
                    ctx.fillRect(pos - thick * 0.5, 0, thick, h);
                } else {
                    const grad = ctx.createLinearGradient(0, pos - thick * 0.5, 0, pos + thick * 0.5);
                    if (soft > 0.55 && this.softEdgeColor) {
                        grad.addColorStop(0, this.softEdgeColor);
                        grad.addColorStop(0.28, this.color);
                        grad.addColorStop(0.72, this.color);
                        grad.addColorStop(1, this.softEdgeColor);
                        ctx.fillStyle = grad;
                    } else {
                        ctx.fillStyle = this.color;
                    }
                    ctx.fillRect(0, pos - thick * 0.5, w, thick);
                }
            } else if (this.kind === 'fold') {
                // Dorothea Rockburne / Al Held folded architectural polygon plane
                ctx.beginPath();
                ctx.moveTo(this.pts[0][0] * w, this.pts[0][1] * h);
                for (let i = 1; i < this.pts.length; i++) {
                    ctx.lineTo(this.pts[i][0] * w, this.pts[i][1] * h);
                }
                ctx.closePath();
                ctx.fillStyle = this._fillWithGradientOrSolid(ctx, w, h);
                ctx.fill();
            } else if (this.kind === 'conduit') {
                // Peter Halley / Mary Heilmann stacked or tapering geometric conduit band
                const x = this.x * w;
                const y = this.y * h;
                const bw = this.w * w;
                const bh = this.h * h;
                const skew = this.skew || 0;
                ctx.beginPath();
                ctx.moveTo(x + skew * bw, y);
                ctx.lineTo(x + bw + skew * bw * 0.5, y + this.tilt * bh);
                ctx.lineTo(x + bw - skew * bw * 0.5, y + bh + this.tilt * bh);
                ctx.lineTo(x - skew * bw, y + bh);
                ctx.closePath();
                ctx.fillStyle = this._fillWithGradientOrSolid(ctx, w, h);
                ctx.fill();
            } else if (this.kind === 'quartercut') {
                // Ellsworth Kelly / Carmen Herrera monumental curved arc or corner field cut
                const r = Math.min(w, h) * this.r;
                ctx.beginPath();
                ctx.moveTo(this.cx * w, this.cy * h);
                ctx.arc(this.cx * w, this.cy * h, r, this.a0, this.a1);
                ctx.closePath();
                ctx.fillStyle = this._fillWithGradientOrSolid(ctx, w, h);
                ctx.fill();
            } else if (this.kind === 'rothko') {
                // Mark Rothko matte hovering color field: subtle top-to-bottom pigment weight,
                // soft feathered outer border (NO bright neon core stripe / fluorescent tube!)
                const x = this.x * w;
                const y = this.y * h;
                const bw = this.w * w;
                const bh = this.h * h;
                const feather = clamp(0.1 + soft * 0.14, 0.08, 0.22);

                const vGrad = ctx.createLinearGradient(0, y, 0, y + bh);
                vGrad.addColorStop(0, withAlpha(this.color, 0));
                vGrad.addColorStop(feather, this.color);
                vGrad.addColorStop(1 - feather, this.coreColor || this.color);
                vGrad.addColorStop(1, withAlpha(this.coreColor || this.color, 0));

                ctx.fillStyle = vGrad;
                ctx.fillRect(x, y, bw, bh);

                // Subtle asymmetric atmospheric veil (keeps field painterly & matte, never chrome/neon)
                const gx = x + bw * 0.5;
                const gy = y + bh * 0.45;
                const rad = Math.max(bw, bh) * 0.62;
                const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, rad);
                glow.addColorStop(0, withAlpha(this.glowColor || this.color, 0.18));
                glow.addColorStop(1, withAlpha(this.glowColor || this.color, 0));
                ctx.fillStyle = glow;
                ctx.fillRect(x, y, bw, bh);
            } else if (this.kind === 'scullybar') {
                // Sean Scully / Pat Steir matte pigment block with subtle directional tonal shift and soft outer bleed (NO glossy center tube!)
                const x = this.x * w;
                const y = this.y * h;
                const bw = this.w * w;
                const bh = this.h * h;
                const bleed = clamp(0.06 + soft * 0.14, 0.04, 0.2);

                const grad = this.vertical
                    ? ctx.createLinearGradient(x, 0, x + bw, 0)
                    : ctx.createLinearGradient(0, y, 0, y + bh);
                grad.addColorStop(0, this.edgeFade ? withAlpha(this.color, 0) : this.color);
                grad.addColorStop(bleed, this.color);
                grad.addColorStop(1 - bleed, this.color2 || this.color);
                grad.addColorStop(1, this.edgeFade ? withAlpha(this.color2 || this.color, 0) : (this.color2 || this.color));

                ctx.fillStyle = grad;
                ctx.fillRect(x, y, bw, bh);
            } else if (this.kind === 'drape') {
                // Sam Gilliam / Friedel Dzubas diagonal draped & pleated translucent field
                ctx.beginPath();
                ctx.moveTo(this.pts[0][0] * w, this.pts[0][1] * h);
                for (let i = 1; i < this.pts.length; i++) {
                    ctx.lineTo(this.pts[i][0] * w, this.pts[i][1] * h);
                }
                ctx.closePath();
                ctx.fillStyle = this._fillWithGradientOrSolid(ctx, w, h);
                ctx.fill();
            } else if (this.kind === 'tension') {
                // 1990s one-edge-hard / one-edge-soft tension curtain!
                // Clipped razor-sharp on one diagonal edge, dissolving smoothly into mist on the opposite side.
                const len = this.vertical ? h : w;
                const depth = this.vertical ? w : h;
                const pt = this.vertical ? (u, v) => [v, u] : (u, v) => [u, v];
                const v0 = depth * this.v0;
                const v1 = depth * this.v1;
                const farV = this.flipSide ? depth : 0;

                ctx.beginPath();
                let p = pt(0, v0); ctx.moveTo(p[0], p[1]);
                p = pt(len, v1); ctx.lineTo(p[0], p[1]);
                p = pt(len, farV); ctx.lineTo(p[0], p[1]);
                p = pt(0, farV); ctx.lineTo(p[0], p[1]);
                ctx.closePath();
                ctx.clip();

                // Gradient anchors intensely right at the hard cut edge and dissolves smoothly outward
                const midV = (v0 + v1) * 0.5;
                const endV = this.flipSide
                    ? midV + depth * this.fadeSpan
                    : midV - depth * this.fadeSpan;
                const startPt = pt(len * 0.5, midV);
                const endPt = pt(len * 0.5, endV);
                const grad = ctx.createLinearGradient(startPt[0], startPt[1], endPt[0], endPt[1]);
                grad.addColorStop(0, this.color);
                grad.addColorStop(clamp(0.28 + soft * 0.25, 0.2, 0.65), this.midColor || this.color);
                grad.addColorStop(1, 'rgba(0,0,0,0)');

                ctx.fillStyle = grad;
                ctx.fillRect(0, 0, w, h);
            } else if (this.kind === 'bloomclip') {
                // Early Katharina Grosse-inspired soft radial bloom cut sharply by a single horizon line
                const len = this.vertical ? h : w;
                const depth = this.vertical ? w : h;
                const pt = this.vertical ? (u, v) => [v, u] : (u, v) => [u, v];
                const farV = this.flipSide ? depth : 0;

                ctx.beginPath();
                let p = pt(0, depth * this.v0); ctx.moveTo(p[0], p[1]);
                p = pt(len, depth * this.v1); ctx.lineTo(p[0], p[1]);
                p = pt(len, farV); ctx.lineTo(p[0], p[1]);
                p = pt(0, farV); ctx.lineTo(p[0], p[1]);
                ctx.closePath();
                ctx.clip();

                const r = Math.hypot(w, h) * this.radius;
                const grad = ctx.createRadialGradient(this.cx * w, this.cy * h, 0, this.cx * w, this.cy * h, Math.max(1, r));
                grad.addColorStop(0, this.color);
                grad.addColorStop(0.55, this.midColor || this.color);
                grad.addColorStop(1, 'rgba(0,0,0,0)');
                ctx.fillStyle = grad;
                ctx.fillRect(0, 0, w, h);
            }
        }
    }

    function createHardEdgeAbExLayer(paletteCtx, blendProfile, index) {
        const kind = pick(['fold', 'fold', 'conduit', 'quartercut', 'zip', 'tension']);
        const blendMode = pickBlendMode(blendProfile === 'solidgrad' ? 'solidgrad' : 'normal', index);
        const vx = rand(-0.005, 0.005);
        const vy = rand(-0.005, 0.005);
        const fillMode = Math.random() < 0.62 ? 'solid' : 'gradient';
        const color = paletteCtx.sampleSolid();
        const gradType = Math.random() < 0.78 ? 'linear' : 'radial';
        const gradAngle = randInt(0, 360);
        const stops = [
            { pos: 0, color: paletteCtx.sampleSolid() },
            { pos: 1, color: Math.random() < 0.25 ? 'rgba(0,0,0,0)' : paletteCtx.sample(rand(0.65, 1)) }
        ];
        const base = { kind, fillMode, color, gradType, gradAngle, gradRadius: rand(0.5, 0.9), stops, blendMode, edgeBias: 'hard', softFlag: false, vx, vy };

        if (kind === 'zip') {
            return new AbExLayer(Object.assign(base, {
                vertical: Math.random() < 0.72,
                pos: rand(0.1, 0.9),
                thickness: rand(0.012, 0.055),
                softEdgeColor: hexToRgba('#000000', 0)
            }));
        }

        if (kind === 'quartercut') {
            const quarter = randInt(0, 3) * (Math.PI / 2);
            return new AbExLayer(Object.assign(base, {
                cx: pick([0, 1, rand(0.15, 0.85)]),
                cy: pick([0, 1, rand(0.15, 0.85)]),
                r: rand(0.32, 0.82),
                a0: quarter,
                a1: quarter + (Math.random() < 0.65 ? Math.PI / 2 : Math.PI)
            }));
        }

        if (kind === 'conduit') {
            const vertical = Math.random() < 0.55;
            const bw = vertical ? rand(0.09, 0.34) : rand(0.45, 1.05);
            const bh = vertical ? rand(0.45, 1.05) : rand(0.09, 0.34);
            return new AbExLayer(Object.assign(base, {
                x: rand(-0.06, 1.0 - bw * 0.6),
                y: rand(-0.06, 1.0 - bh * 0.6),
                w: bw,
                h: bh,
                skew: rand(-0.09, 0.09),
                tilt: rand(-0.06, 0.06)
            }));
        }

        if (kind === 'tension') {
            return new AbExLayer(Object.assign(base, {
                vertical: Math.random() < 0.5,
                flipSide: Math.random() < 0.5,
                v0: rand(0.18, 0.82),
                v1: rand(0.18, 0.82),
                fadeSpan: rand(0.32, 0.68),
                midColor: paletteCtx.sample(rand(0.45, 0.82)),
                edgeBias: 'asymmetric'
            }));
        }

        // 'fold': Rockburne / Held monumental angled polygon plane
        const x0 = rand(-0.1, 0.6);
        const y0 = rand(-0.1, 0.6);
        const spanX = rand(0.36, 0.92);
        const spanY = rand(0.36, 0.92);
        const tilt = rand(-0.18, 0.18);
        const pts = Math.random() < 0.48
            ? [[x0, y0], [x0 + spanX, y0 + tilt], [x0 + spanX * rand(0.45, 0.9), y0 + spanY], [x0 - tilt * 0.6, y0 + spanY * rand(0.65, 1.0)]]
            : [[x0, y0], [x0 + spanX, y0 + tilt], [x0 + spanX * 0.2, y0 + spanY]];
        return new AbExLayer(Object.assign(base, { pts }));
    }

    function createSoftEdgeAbExLayer(paletteCtx, blendProfile, index) {
        const kind = pick(['rothko', 'rothko', 'scullybar', 'drape', 'tension', 'bloomclip']);
        const defaultBlend = index === 0 ? 'source-over' : pick(['source-over', 'multiply', 'soft-light', 'screen']);
        const blendMode = blendProfile === 'normal' ? defaultBlend : pickBlendMode(blendProfile, index);
        const vx = rand(-0.004, 0.004);
        const vy = rand(-0.004, 0.004);

        if (kind === 'rothko') {
            const w = rand(0.64, 1.06);
            const h = rand(0.24, 0.54);
            return new AbExLayer({
                kind,
                x: rand(-0.04, 1.04 - w),
                y: rand(-0.04, 1.04 - h),
                w,
                h,
                color: paletteCtx.sample(rand(0.55, 0.88)),
                coreColor: paletteCtx.sample(rand(0.42, 0.8)),
                glowColor: paletteCtx.sample(rand(0.24, 0.58)),
                blendMode,
                edgeBias: 'asymmetric',
                softFlag: true,
                vx,
                vy
            });
        }

        if (kind === 'scullybar') {
            const vertical = Math.random() < 0.45;
            const bw = vertical ? rand(0.14, 0.36) : rand(0.55, 1.08);
            const bh = vertical ? rand(0.55, 1.08) : rand(0.14, 0.36);
            return new AbExLayer({
                kind,
                vertical,
                x: rand(-0.04, 1.04 - bw),
                y: rand(-0.04, 1.04 - bh),
                w: bw,
                h: bh,
                color: paletteCtx.sample(rand(0.52, 0.86)),
                midColor: paletteCtx.sample(rand(0.45, 0.82)),
                color2: paletteCtx.sample(rand(0.48, 0.84)),
                edgeFade: true,
                blendMode,
                edgeBias: 'asymmetric',
                softFlag: true,
                vx,
                vy
            });
        }

        if (kind === 'drape') {
            const u = rand(0.05, 0.72);
            const span = rand(0.28, 0.65);
            const pts = Math.random() < 0.5
                ? [[u, -0.05], [u + span, -0.05], [u + span * rand(0.55, 1.25) + rand(-0.2, 0.2), 1.05], [u + rand(-0.25, 0.25), 1.05]]
                : [[-0.05, u], [1.05, u + rand(-0.25, 0.25)], [1.05, u + span + rand(-0.2, 0.2)], [-0.05, u + span * rand(0.6, 1.3)]];
            return new AbExLayer({
                kind,
                pts,
                fillMode: 'gradient',
                gradType: 'linear',
                gradAngle: randInt(0, 360),
                stops: [
                    { pos: 0, color: 'rgba(0,0,0,0)' },
                    { pos: 0.32, color: paletteCtx.sample(rand(0.42, 0.78)) },
                    { pos: 0.68, color: paletteCtx.sample(rand(0.38, 0.74)) },
                    { pos: 1, color: 'rgba(0,0,0,0)' }
                ],
                blendMode,
                edgeBias: 'soft',
                softFlag: true,
                vx,
                vy
            });
        }

        if (kind === 'bloomclip') {
            return new AbExLayer({
                kind,
                vertical: Math.random() < 0.5,
                flipSide: Math.random() < 0.5,
                v0: rand(0.15, 0.85),
                v1: rand(0.15, 0.85),
                cx: rand(0.12, 0.88),
                cy: rand(0.12, 0.88),
                radius: rand(0.28, 0.62),
                color: paletteCtx.sample(rand(0.55, 0.88)),
                midColor: paletteCtx.sample(rand(0.3, 0.65)),
                blendMode,
                edgeBias: 'asymmetric',
                softFlag: true,
                vx,
                vy
            });
        }

        // 'tension': 1990s one-edge-hard / one-edge-soft atmospheric curtain
        return new AbExLayer({
            kind: 'tension',
            vertical: Math.random() < 0.5,
            flipSide: Math.random() < 0.5,
            v0: rand(0.16, 0.84),
            v1: rand(0.16, 0.84),
            fadeSpan: rand(0.38, 0.8),
            color: paletteCtx.sample(rand(0.56, 0.9)),
            midColor: paletteCtx.sample(rand(0.32, 0.66)),
            blendMode,
            edgeBias: 'asymmetric',
            softFlag: true,
            vx,
            vy
        });
    }

    // ---------- Sculpted Non-CSS Gradient Cutoff Layer ----------

    /**
     * Renders a full-bleed or seamlessly tiled gradient (or solid pigment plane)
     * whose hard cutoff edge is a sculpted Canvas clip path impossible in CSS gradients:
     * - wave: smooth undulating sine horizon (horizontal or vertical)
     * - bezier: dramatic sweeping S-curve or arched horizon
     * - scallop: repeating arched/scalloped edge
     * - stepped: architectural Bauhaus terraced staircase edge
     * - lens: curved two-edge sweeping ribbon/crescent swath
     * - facet: multi-segment folded/creased polygon horizon
     * - organic: smooth fluid cut-paper gradient island
     */
    class SculptedGradientLayer {
        constructor(spec) {
            Object.assign(this, spec);
            this._tileCanvas = null;
            this._tileKey = '';
            this._fullCanvas = null;
            this._fullKey = '';
            this._featherCanvas = null;
            this._featherKey = '';
            this._patternMap = new WeakMap();
        }

        _buildFillStyle(ctx, w, h) {
            if (this.fillMode === 'solid') {
                return this.solidColor;
            }
            let grad;
            if (this.gradType === 'radial') {
                const cx = w * this.gradCx;
                const cy = h * this.gradCy;
                const r = Math.hypot(w, h) * this.gradRadius;
                grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, r));
            } else if (this.gradType === 'conic' && typeof ctx.createConicGradient === 'function') {
                grad = ctx.createConicGradient((this.gradAngle * Math.PI) / 180, w * this.gradCx, h * this.gradCy);
            } else {
                grad = createAngleLinearGradient(ctx, w, h, this.gradAngle);
            }
            for (let i = 0; i < this.stops.length; i++) {
                const s = this.stops[i];
                grad.addColorStop(clamp(s.pos, 0, 1), s.color);
            }
            return grad;
        }

        _traceCutoffPath(ctx, w, h) {
            const cut = this.cutoff;
            const vertical = this.vertical;
            // Trace in canonical horizontal orientation (0..len across, 0..depth down), swapping axes if vertical
            const len = vertical ? h : w;
            const depth = vertical ? w : h;
            const pt = vertical ? (u, v) => [v, u] : (u, v) => [u, v];
            const moveTo = (u, v) => { const p = pt(u, v); ctx.moveTo(p[0], p[1]); };
            const lineTo = (u, v) => { const p = pt(u, v); ctx.lineTo(p[0], p[1]); };
            const bezierTo = (u1, v1, u2, v2, u3, v3) => {
                const p1 = pt(u1, v1); const p2 = pt(u2, v2); const p3 = pt(u3, v3);
                ctx.bezierCurveTo(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]);
            };
            const quadTo = (u1, v1, u2, v2) => {
                const p1 = pt(u1, v1); const p2 = pt(u2, v2);
                ctx.quadraticCurveTo(p1[0], p1[1], p2[0], p2[1]);
            };

            const closeSide = this.flipSide ? depth : 0;

            ctx.beginPath();

            if (cut === 'wave') {
                const base = depth * this.cutPos;
                const amp = depth * this.amp;
                const steps = 48;
                moveTo(0, closeSide);
                for (let i = 0; i <= steps; i++) {
                    const t = i / steps;
                    const v = base + Math.sin(t * Math.PI * 2 * this.cycles + this.phase) * amp;
                    lineTo(t * len, v);
                }
                lineTo(len, closeSide);
                ctx.closePath();
                return;
            }

            if (cut === 'bezier') {
                const v0 = depth * this.v0;
                const v1 = depth * this.v1;
                const c1v = depth * this.c1v;
                const c2v = depth * this.c2v;
                moveTo(0, closeSide);
                lineTo(0, v0);
                bezierTo(len * this.c1u, c1v, len * this.c2u, c2v, len, v1);
                lineTo(len, closeSide);
                ctx.closePath();
                return;
            }

            if (cut === 'scallop') {
                const base = depth * this.cutPos;
                const archH = depth * this.amp * (this.archDir ? 1 : -1);
                const count = this.scallops;
                const seg = len / count;
                moveTo(0, closeSide);
                lineTo(0, base);
                for (let i = 0; i < count; i++) {
                    const uStart = i * seg;
                    const uMid = uStart + seg * 0.5;
                    const uEnd = uStart + seg;
                    quadTo(uMid, base + archH, uEnd, base);
                }
                lineTo(len, closeSide);
                ctx.closePath();
                return;
            }

            if (cut === 'stepped') {
                const steps = this.stepCount;
                const seg = len / steps;
                moveTo(0, closeSide);
                for (let i = 0; i < steps; i++) {
                    const v = depth * this.stepLevels[i];
                    lineTo(i * seg, v);
                    lineTo((i + 1) * seg, v);
                }
                lineTo(len, closeSide);
                ctx.closePath();
                return;
            }

            if (cut === 'lens') {
                // Curved band / crescent lens bounded by TWO independent Bézier edges!
                const top0 = depth * this.v0;
                const top1 = depth * this.v1;
                const bot0 = depth * this.b0;
                const bot1 = depth * this.b1;
                moveTo(0, top0);
                bezierTo(len * this.c1u, depth * this.c1v, len * this.c2u, depth * this.c2v, len, top1);
                lineTo(len, bot1);
                bezierTo(len * this.c2u, depth * this.bc2v, len * this.c1u, depth * this.bc1v, 0, bot0);
                ctx.closePath();
                return;
            }

            if (cut === 'facet') {
                // Folded angular polygon horizon (2 to 4 crease joints instead of 1 CSS line)
                moveTo(0, closeSide);
                for (let i = 0; i < this.joints.length; i++) {
                    lineTo(this.joints[i][0] * len, this.joints[i][1] * depth);
                }
                lineTo(len, closeSide);
                ctx.closePath();
                return;
            }

            // 'organic': smooth closed curved gradient island (cut-paper silhouette, no outlines)
            const cx = this.cx * w;
            const cy = this.cy * h;
            const rx = Math.min(w, h) * this.radiusRatio * this.stretchX;
            const ry = Math.min(w, h) * this.radiusRatio * this.stretchY;
            const pts = this.lobes.map((lb) => [
                cx + Math.cos(lb.a) * rx * lb.r,
                cy + Math.sin(lb.a) * ry * lb.r
            ]);
            const n = pts.length;
            const last = pts[n - 1];
            const first = pts[0];
            ctx.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);
            for (let i = 0; i < n; i++) {
                const p = pts[i];
                const next = pts[(i + 1) % n];
                ctx.quadraticCurveTo(p[0], p[1], (p[0] + next[0]) / 2, (p[1] + next[1]) / 2);
            }
            ctx.closePath();
        }

        _paintClipped(ctx, w, h) {
            ctx.save();
            this._traceCutoffPath(ctx, w, h);
            ctx.clip();
            ctx.fillStyle = this._buildFillStyle(ctx, w, h);
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
        }

        clearCache() {
            releaseCanvas(this._tileCanvas);
            this._tileCanvas = null;
            this._tileKey = '';
            releaseCanvas(this._fullCanvas);
            this._fullCanvas = null;
            this._fullKey = '';
            releaseCanvas(this._featherCanvas);
            this._featherCanvas = null;
            this._featherKey = '';
            this._patternMap = new WeakMap();
        }

        draw(ctx, w, h, driftPhase, useCache = true) {
            // Tiled sculpted cutoff (seamless repeating waves / scallops / terraces across canvas!)
            if (this.tiled) {
                const pW = clamp(Math.round((w * this.measureX) / 100), 48, 4096);
                const pH = this.fullHeight
                    ? clamp(Math.round(h), 48, 4096)
                    : clamp(Math.round((h * this.measureY) / 100), 48, 4096);

                let tile;
                if (!useCache) {
                    tile = createOffscreen(pW, pH);
                    this._paintClipped(tile.getContext('2d'), pW, pH);
                } else {
                    const key = `${pW}x${pH}`;
                    if (!this._tileCanvas || this._tileKey !== key) {
                        releaseCanvas(this._tileCanvas);
                        this._tileCanvas = createOffscreen(pW, pH);
                        this._paintClipped(this._tileCanvas.getContext('2d'), pW, pH);
                        this._tileKey = key;
                        this._patternMap = new WeakMap();
                    }
                    tile = this._tileCanvas;
                }

                let pattern = useCache ? this._patternMap.get(ctx) : null;
                if (!pattern) {
                    pattern = ctx.createPattern(tile, 'repeat');
                    if (!pattern) {
                        if (!useCache) releaseCanvas(tile);
                        return;
                    }
                    if (useCache) this._patternMap.set(ctx, pattern);
                }

                const baseX = (w - pW) * this.alignX;
                const baseY = (h - pH) * this.alignY;
                const shiftX = (this.vx || 0) * driftPhase * w;
                const shiftY = (this.vy || 0) * driftPhase * h;

                if (typeof pattern.setTransform === 'function' && SHARED_MATRIX) {
                    SHARED_MATRIX.a = 1; SHARED_MATRIX.b = 0;
                    SHARED_MATRIX.c = 0; SHARED_MATRIX.d = 1;
                    SHARED_MATRIX.e = baseX + shiftX;
                    SHARED_MATRIX.f = baseY + shiftY;
                    pattern.setTransform(SHARED_MATRIX);
                    ctx.globalCompositeOperation = this.blendMode || 'source-over';
                    ctx.fillStyle = pattern;
                    ctx.fillRect(0, 0, w, h);
                } else {
                    const ox = ((baseX + shiftX) % pW + pW) % pW;
                    const oy = ((baseY + shiftY) % pH + pH) % pH;
                    ctx.save();
                    ctx.globalCompositeOperation = this.blendMode || 'source-over';
                    ctx.translate(ox - pW, oy - pH);
                    ctx.fillStyle = pattern;
                    ctx.fillRect(0, 0, w + pW * 2, h + pH * 2);
                    ctx.restore();
                }
                if (!useCache) releaseCanvas(tile);
                return;
            }

            // Full-bleed sculpted gradient plane: cache offscreen during active drift so we never
            // re-trace Bézier clip paths or rebuild gradients every animation frame
            ctx.save();
            ctx.globalCompositeOperation = this.blendMode || 'source-over';
            const wave = driftPhase !== 0 ? Math.sin(driftPhase * 0.55) * 4 : 0;
            const dx = wave !== 0 && (this.vx || this.vy) ? (this.vx || 0) * wave * w * 0.4 : 0;
            const dy = wave !== 0 && (this.vx || this.vy) ? (this.vy || 0) * wave * h * 0.4 : 0;
            if (useCache && driftPhase !== 0) {
                const key = `${w}x${h}`;
                if (!this._fullCanvas || this._fullKey !== key) {
                    if (!this._fullCanvas || this._fullCanvas.width !== w || this._fullCanvas.height !== h) {
                        releaseCanvas(this._fullCanvas);
                        this._fullCanvas = createOffscreen(w, h);
                    }
                    const fCtx = this._fullCanvas.getContext('2d');
                    fCtx.clearRect(0, 0, w, h);
                    this._paintClipped(fCtx, w, h);
                    this._fullKey = key;
                }
                ctx.drawImage(this._fullCanvas, dx, dy);
            } else {
                if (dx || dy) ctx.translate(dx, dy);
                this._paintClipped(ctx, w, h);
            }
            ctx.restore();
        }
    }

    function createSculptedCutoffLayer(paletteCtx, blendProfile, index, allowedCutoffs = null) {
        const cutoffs = allowedCutoffs || ['wave', 'bezier', 'scallop', 'stepped', 'lens', 'facet', 'organic'];
        const cutoff = pick(cutoffs);
        const blendMode = pickBlendMode(blendProfile, index);
        const mixSolid = blendProfile === 'solidgrad' || paletteCtx.isPigment;

        // Fill with either a lush multi-stop gradient (65%) or a bold 100% solid pigment plane (35% when solid-mixing)
        const fillMode = (mixSolid && Math.random() < 0.36) || Math.random() < 0.18 ? 'solid' : 'gradient';
        const solidColor = mixSolid || Math.random() < 0.65 ? paletteCtx.sampleSolid() : paletteCtx.sample(rand(0.45, 0.85));

        const gradType = pick(['linear', 'linear', 'radial', 'conic']);
        const gradAngle = randInt(0, 360);
        const stopCount = randInt(2, 4);
        const stops = [];
        for (let i = 0; i < stopCount; i++) {
            const pos = stopCount === 1 ? 0.5 : i / (stopCount - 1);
            const useSolidStop = mixSolid && Math.random() < 0.45;
            const isFadeOut = i === stopCount - 1 && Math.random() < 0.32;
            stops.push({
                pos,
                color: isFadeOut
                    ? 'rgba(0,0,0,0)'
                    : useSolidStop
                        ? paletteCtx.sampleSolid()
                        : paletteCtx.sample(rand(0.28, 0.82))
            });
        }
        if (gradType === 'conic') {
            stops[stops.length - 1] = { pos: 1, color: stops[0].color };
        }

        const vertical = Math.random() < 0.5;
        // Avoid overly heavy tiled solid curtains swallowing the entire frame
        const canTile = (cutoff === 'wave' || cutoff === 'scallop' || cutoff === 'stepped') && fillMode !== 'solid';
        const tiled = canTile && Math.random() < 0.28;
        const mX = rand(46, 92);

        const base = {
            cutoff,
            vertical,
            flipSide: Math.random() < 0.5,
            tiled,
            measureX: mX,
            measureY: mX,
            fullHeight: Math.random() < 0.5,
            alignX: 0.5,
            alignY: 0,
            fillMode,
            solidColor,
            gradType,
            gradAngle,
            gradCx: rand(0.2, 0.8),
            gradCy: rand(0.2, 0.8),
            gradRadius: rand(0.55, 1.05),
            stops,
            blendMode,
            edgeBias: Math.random() < 0.35 ? 'soft' : 'hard',
            softFlag: Math.random() < 0.35,
            vx: rand(-0.007, 0.007),
            vy: rand(-0.007, 0.007)
        };

        if (cutoff === 'wave') {
            return new SculptedGradientLayer(Object.assign(base, {
                cutPos: rand(0.24, 0.76),
                amp: rand(0.05, 0.18),
                cycles: tiled ? randInt(1, 3) : rand(0.8, 3.2),
                phase: rand(0, Math.PI * 2)
            }));
        }

        if (cutoff === 'bezier') {
            return new SculptedGradientLayer(Object.assign(base, {
                tiled: false,
                v0: rand(0.12, 0.88),
                v1: rand(0.12, 0.88),
                c1u: rand(0.2, 0.45),
                c1v: rand(-0.1, 1.1),
                c2u: rand(0.55, 0.8),
                c2v: rand(-0.1, 1.1)
            }));
        }

        if (cutoff === 'scallop') {
            return new SculptedGradientLayer(Object.assign(base, {
                cutPos: rand(0.25, 0.75),
                amp: rand(0.07, 0.22),
                scallops: tiled ? randInt(2, 5) : randInt(3, 8),
                archDir: Math.random() < 0.5
            }));
        }

        if (cutoff === 'stepped') {
            const stepCount = tiled ? randInt(3, 6) : randInt(4, 9);
            const ascending = Math.random() < 0.5;
            const start = rand(0.15, 0.42);
            const span = rand(0.32, 0.62);
            const stepLevels = [];
            for (let i = 0; i < stepCount; i++) {
                const t = stepCount > 1 ? i / (stepCount - 1) : 0.5;
                const jitter = rand(-0.06, 0.06);
                const level = ascending ? start + t * span : (start + span) - t * span;
                stepLevels.push(clamp(level + jitter, 0.08, 0.92));
            }
            return new SculptedGradientLayer(Object.assign(base, { stepCount, stepLevels }));
        }

        if (cutoff === 'lens') {
            const thickness = rand(0.14, 0.36);
            const v0 = rand(0.1, 0.62);
            const v1 = rand(0.1, 0.62);
            const c1v = rand(0.05, 0.7);
            const c2v = rand(0.05, 0.7);
            return new SculptedGradientLayer(Object.assign(base, {
                tiled: false,
                v0,
                v1,
                c1u: rand(0.22, 0.44),
                c1v,
                c2u: rand(0.56, 0.78),
                c2v,
                b0: clamp(v0 + thickness * rand(0.6, 1.4), 0.15, 0.95),
                b1: clamp(v1 + thickness * rand(0.6, 1.4), 0.15, 0.95),
                bc1v: clamp(c1v + thickness * rand(0.4, 1.6), 0.1, 1.05),
                bc2v: clamp(c2v + thickness * rand(0.4, 1.6), 0.1, 1.05)
            }));
        }

        if (cutoff === 'facet') {
            const mids = randInt(2, 4);
            const joints = [[0, rand(0.14, 0.86)]];
            for (let i = 1; i <= mids; i++) {
                const u = clamp(i / (mids + 1) + rand(-0.08, 0.08), 0.08, 0.92);
                joints.push([u, rand(0.12, 0.88)]);
            }
            joints.push([1, rand(0.14, 0.86)]);
            return new SculptedGradientLayer(Object.assign(base, { tiled: false, joints }));
        }

        // 'organic': smooth curved gradient island
        const count = randInt(6, 9);
        const lobes = [];
        for (let i = 0; i < count; i++) {
            lobes.push({
                a: (i / count) * Math.PI * 2 + rand(-0.2, 0.2),
                r: rand(0.65, 1.32)
            });
        }
        return new SculptedGradientLayer(Object.assign(base, {
            tiled: false,
            cx: rand(0.15, 0.85),
            cy: rand(0.15, 0.85),
            radiusRatio: rand(0.18, 0.46),
            stretchX: rand(0.75, 1.45),
            stretchY: rand(0.75, 1.45),
            lobes
        }));
    }

    // ---------- Layered Gradient Tile Renderer ----------

    class GradientLayer {
        constructor(spec) {
            Object.assign(this, spec);
            this._tileCanvas = null;
            this._tileKey = '';
            this._fullCanvas = null;
            this._fullKey = '';
            this._featherCanvas = null;
            this._featherKey = '';
            this._patternMap = new WeakMap();
        }

        _computeTileDims(w, h) {
            if (this.squareTile) {
                const ref = Math.max(w, h);
                const size = clamp(Math.round((ref * this.measureX) / 100), 24, 4096);
                return { pW: size, pH: size };
            }
            const pW = clamp(Math.round((w * this.measureX) / 100), 24, 4096);
            const pH = this.fullHeight
                ? clamp(Math.round(h), 24, 4096)
                : clamp(Math.round((h * this.measureY) / 100), 24, 4096);
            return { pW, pH };
        }

        _buildTile(pW, pH) {
            const tile = createOffscreen(pW, pH);
            const tCtx = tile.getContext('2d');

            if (this.type === 'checkers') {
                tCtx.fillStyle = this.color1;
                tCtx.fillRect(0, 0, pW, pH);
                tCtx.fillStyle = this.color2;
                if (this.checkerVariant === 'diagonal') {
                    tCtx.beginPath();
                    tCtx.moveTo(0, 0);
                    tCtx.lineTo(pW, 0);
                    tCtx.lineTo(0, pH);
                    tCtx.closePath();
                    tCtx.fill();
                } else {
                    const hw = pW / 2;
                    const hh = pH / 2;
                    tCtx.fillRect(0, 0, hw, hh);
                    tCtx.fillRect(hw, hh, hw, hh);
                }
                return tile;
            }

            let grad = null;
            if (this.type === 'linear' || this.type === 'stripes') {
                grad = createAngleLinearGradient(tCtx, pW, pH, this.angle);
            } else if (this.type === 'radial') {
                const cx = pW * this.centerX;
                const cy = pH * this.centerY;
                const maxR = Math.hypot(Math.max(cx, pW - cx), Math.max(cy, pH - cy)) * this.radiusScale;
                grad = tCtx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, maxR));
            } else if (this.type === 'conic') {
                const cx = pW * this.centerX;
                const cy = pH * this.centerY;
                if (typeof tCtx.createConicGradient === 'function') {
                    grad = tCtx.createConicGradient((this.angle * Math.PI) / 180, cx, cy);
                } else {
                    grad = createAngleLinearGradient(tCtx, pW, pH, this.angle);
                }
            }

            if (grad && this.stops) {
                for (let i = 0; i < this.stops.length; i++) {
                    const s = this.stops[i];
                    grad.addColorStop(clamp(s.pos, 0, 1), s.color);
                }
                tCtx.fillStyle = grad;
                tCtx.fillRect(0, 0, pW, pH);
            }

            return tile;
        }

        getTile(w, h, useCache = true) {
            const { pW, pH } = this._computeTileDims(w, h);
            if (!useCache) {
                return { tile: this._buildTile(pW, pH), pW, pH, rebuilt: true };
            }
            const key = `${pW}x${pH}`;
            if (!this._tileCanvas || this._tileKey !== key) {
                releaseCanvas(this._tileCanvas);
                this._tileCanvas = this._buildTile(pW, pH);
                this._tileKey = key;
                this._patternMap = new WeakMap();
                return { tile: this._tileCanvas, pW, pH, rebuilt: true };
            }
            return { tile: this._tileCanvas, pW, pH, rebuilt: false };
        }

        clearCache() {
            releaseCanvas(this._tileCanvas);
            this._tileCanvas = null;
            this._tileKey = '';
            releaseCanvas(this._fullCanvas);
            this._fullCanvas = null;
            this._fullKey = '';
            releaseCanvas(this._featherCanvas);
            this._featherCanvas = null;
            this._featherKey = '';
            this._patternMap = new WeakMap();
        }

        draw(ctx, w, h, driftPhase, useCache = true) {
            const { tile, pW, pH } = this.getTile(w, h, useCache);

            let pattern = useCache ? this._patternMap.get(ctx) : null;
            if (!pattern) {
                pattern = ctx.createPattern(tile, 'repeat');
                if (!pattern) {
                    if (!useCache) releaseCanvas(tile);
                    return;
                }
                if (useCache) this._patternMap.set(ctx, pattern);
            }

            const baseX = (w - pW) * this.alignX;
            const baseY = (h - pH) * this.alignY;
            const shiftX = this.vx * driftPhase * w;
            const shiftY = this.vy * driftPhase * h;

            if (typeof pattern.setTransform === 'function' && SHARED_MATRIX) {
                SHARED_MATRIX.a = 1; SHARED_MATRIX.b = 0;
                SHARED_MATRIX.c = 0; SHARED_MATRIX.d = 1;
                SHARED_MATRIX.e = baseX + shiftX;
                SHARED_MATRIX.f = baseY + shiftY;
                pattern.setTransform(SHARED_MATRIX);
                ctx.globalCompositeOperation = this.blendMode || 'source-over';
                ctx.fillStyle = pattern;
                ctx.fillRect(0, 0, w, h);
            } else {
                const ox = ((baseX + shiftX) % pW + pW) % pW;
                const oy = ((baseY + shiftY) % pH + pH) % pH;
                ctx.save();
                ctx.globalCompositeOperation = this.blendMode || 'source-over';
                ctx.translate(ox - pW, oy - pH);
                ctx.fillStyle = pattern;
                ctx.fillRect(0, 0, w + pW * 2, h + pH * 2);
                ctx.restore();
            }
            if (!useCache) releaseCanvas(tile);
        }
    }

    // ---------- Layered Gradient + Solid Hybrid Factories ----------

    function createSolidShardLayer(paletteCtx, blendProfile, index) {
        const kind = pick(['wedge', 'ribbon', 'slice', 'diag-check', 'sculpted-solid']);
        if (kind === 'sculpted-solid') {
            return createSculptedCutoffLayer(paletteCtx, 'solidgrad', index, ['wave', 'bezier', 'scallop', 'stepped', 'lens', 'facet']);
        }

        const angle = pick([0, 90, 45, 135, randInt(0, 360), randInt(0, 360)]);
        const vx = rand(-0.008, 0.008);
        const vy = rand(-0.008, 0.008);
        const blendMode = pickBlendMode(blendProfile, index);

        if (kind === 'diag-check') {
            const size = rand(18, 56);
            return new GradientLayer({
                type: 'checkers',
                checkerVariant: Math.random() > 0.4 ? 'diagonal' : 'grid',
                color1: paletteCtx.sampleSolid(),
                color2: 'rgba(0, 0, 0, 0)',
                measureX: size,
                measureY: size,
                fullHeight: false,
                squareTile: true,
                alignX: rand(0, 1),
                alignY: rand(0, 1),
                blendMode,
                vx,
                vy
            });
        }

        if (kind === 'ribbon') {
            const start = rand(0.05, 0.65);
            const width = rand(0.08, 0.32);
            const end = Math.min(0.95, start + width);
            const col = paletteCtx.sampleSolid();
            const m = rand(28, 100);
            return new GradientLayer({
                type: 'stripes',
                angle,
                stops: [
                    { pos: 0, color: 'rgba(0,0,0,0)' },
                    { pos: start, color: 'rgba(0,0,0,0)' },
                    { pos: start, color: col },
                    { pos: end, color: col },
                    { pos: end, color: 'rgba(0,0,0,0)' },
                    { pos: 1, color: 'rgba(0,0,0,0)' }
                ],
                measureX: m,
                measureY: m,
                fullHeight: Math.random() < 0.65,
                squareTile: false,
                alignX: 0.5,
                alignY: 0,
                blendMode,
                vx,
                vy
            });
        }

        if (kind === 'slice') {
            const a = rand(0.05, 0.55);
            const span = rand(0.12, 0.35);
            const b = Math.min(0.95, a + span);
            const col = paletteCtx.sampleSolid();
            const m = rand(36, 92);
            return new GradientLayer({
                type: 'conic',
                angle,
                centerX: rand(0.25, 0.75),
                centerY: rand(0.25, 0.75),
                stops: [
                    { pos: 0, color: 'rgba(0,0,0,0)' },
                    { pos: a, color: 'rgba(0,0,0,0)' },
                    { pos: a, color: col },
                    { pos: b, color: col },
                    { pos: b, color: 'rgba(0,0,0,0)' },
                    { pos: 1, color: 'rgba(0,0,0,0)' }
                ],
                measureX: m,
                measureY: m,
                fullHeight: false,
                squareTile: true,
                alignX: 0.5,
                alignY: 0.5,
                blendMode,
                vx,
                vy
            });
        }

        const p = rand(0.14, 0.52);
        const m = rand(24, 100);
        const col = paletteCtx.sampleSolid();
        const flip = Math.random() > 0.5;
        return new GradientLayer({
            type: 'linear',
            angle,
            stops: flip
                ? [{ pos: 1 - p, color: 'rgba(0,0,0,0)' }, { pos: 1 - p, color: col }]
                : [{ pos: p, color: col }, { pos: p, color: 'rgba(0,0,0,0)' }],
            measureX: m,
            measureY: m,
            fullHeight: Math.random() < 0.55,
            squareTile: false,
            alignX: 0.5,
            alignY: 0,
            blendMode,
            vx,
            vy
        });
    }

    function createClassicLayer(paletteCtx, blendProfile, index, isBottomBase) {
        const mixSolid = blendProfile === 'solidgrad' || paletteCtx.isPigment;
        if (mixSolid && !isBottomBase && (index % 3 === 1)) {
            return createSolidShardLayer(paletteCtx, blendProfile, index);
        }

        const stop = randInt(0, 100) / 100;
        const angle = randInt(0, 360);
        const measureX = rand(20, 100);
        const fullHeight = Math.random() < 0.5;
        const color1 = (isBottomBase && mixSolid) ? paletteCtx.sampleSolid() : paletteCtx.sample();
        const isTransparentSplit = !isBottomBase && (index % 2 === 1);
        const color2 = isTransparentSplit ? 'rgba(0, 0, 0, 0)' : paletteCtx.sample();

        return new GradientLayer({
            type: 'linear',
            angle,
            measureX,
            measureY: measureX,
            fullHeight,
            squareTile: false,
            alignX: 0.5,
            alignY: 0,
            blendMode: pickBlendMode(blendProfile, index),
            edgeBias: index % 2 === 0 ? 'hard' : 'soft',
            softFlag: index % 3 === 0,
            stops: [
                { pos: stop, color: color1 },
                { pos: stop, color: color2 }
            ],
            vx: rand(-0.008, 0.008),
            vy: rand(-0.008, 0.008)
        });
    }

    function createStylizedLayer(style, paletteCtx, blendProfile, index) {
        const mixSolid = style === 'solidgrad' || blendProfile === 'solidgrad' || paletteCtx.isPigment;

        // Hard-Edge AbEx (1950s–1990s: Kelly, Herrera, Newman zips, Rockburne folds, Halley conduits, Heilmann tilts)
        if (style === 'hardedge') {
            if (index === 0) {
                return new GradientLayer({
                    type: Math.random() < 0.65 ? 'linear' : 'radial',
                    angle: randInt(0, 360),
                    centerX: rand(0.2, 0.8),
                    centerY: rand(0.2, 0.8),
                    radiusScale: rand(0.75, 1.15),
                    stops: [
                        { pos: 0, color: paletteCtx.sampleSolid() },
                        { pos: 1, color: Math.random() < 0.45 ? paletteCtx.sampleSolid() : paletteCtx.sample(rand(0.78, 1)) }
                    ],
                    measureX: 100,
                    measureY: 100,
                    fullHeight: true,
                    squareTile: false,
                    alignX: 0.5,
                    alignY: 0,
                    blendMode: 'source-over',
                    edgeBias: 'hard',
                    vx: rand(-0.004, 0.004),
                    vy: rand(-0.004, 0.004)
                });
            }
            return createHardEdgeAbExLayer(paletteCtx, blendProfile, index);
        }

        // Soft-Edge AbEx (1950s–1990s: Rothko bands, Frankenthaler stains, Gilliam drapes, Scully bleeding bars, 90s hard/soft tension)
        if (style === 'softedge') {
            if (index === 0) {
                return new GradientLayer({
                    type: Math.random() < 0.55 ? 'linear' : 'radial',
                    angle: randInt(0, 360),
                    centerX: rand(0.2, 0.8),
                    centerY: rand(0.2, 0.8),
                    radiusScale: rand(0.8, 1.25),
                    stops: [
                        { pos: 0, color: paletteCtx.sample(rand(0.65, 0.95)) },
                        { pos: 0.5, color: paletteCtx.sample(rand(0.5, 0.9)) },
                        { pos: 1, color: paletteCtx.sample(rand(0.65, 0.95)) }
                    ],
                    measureX: 100,
                    measureY: 100,
                    fullHeight: true,
                    squareTile: false,
                    alignX: 0.5,
                    alignY: 0,
                    blendMode: 'source-over',
                    edgeBias: 'soft',
                    softFlag: true,
                    vx: rand(-0.004, 0.004),
                    vy: rand(-0.004, 0.004)
                });
            }
            return createSoftEdgeAbExLayer(paletteCtx, blendProfile, index);
        }

        // Sculpted Cutoffs: pure layered gradient fields clipped along non-CSS waves, S-curves, scallops, terraces, lenses & facets!
        if (style === 'sculpted') {
            if (index === 0) {
                return new GradientLayer({
                    type: Math.random() < 0.65 ? 'linear' : 'radial',
                    angle: randInt(0, 360),
                    centerX: rand(0.2, 0.8),
                    centerY: rand(0.2, 0.8),
                    radiusScale: rand(0.75, 1.15),
                    stops: [
                        { pos: 0, color: mixSolid ? paletteCtx.sampleSolid() : paletteCtx.sample(rand(0.55, 0.9)) },
                        { pos: rand(0.35, 0.65), color: paletteCtx.sample(rand(0.45, 0.85)) },
                        { pos: 1, color: mixSolid ? paletteCtx.sampleSolid() : paletteCtx.sample(rand(0.55, 0.9)) }
                    ],
                    measureX: 100,
                    measureY: 100,
                    fullHeight: true,
                    squareTile: false,
                    alignX: 0.5,
                    alignY: 0,
                    blendMode: 'source-over',
                    vx: rand(-0.005, 0.005),
                    vy: rand(-0.005, 0.005)
                });
            }
            return createSculptedCutoffLayer(paletteCtx, blendProfile, index);
        }

        // Solid & Gradient: vibrant solid color planes + sweeping gradients with both straight & sculpted cutoffs
        if (style === 'solidgrad') {
            if (index === 0) {
                return new GradientLayer({
                    type: Math.random() < 0.7 ? 'linear' : 'radial',
                    angle: randInt(0, 360),
                    centerX: rand(0.2, 0.8),
                    centerY: rand(0.2, 0.8),
                    radiusScale: rand(0.7, 1.1),
                    stops: [
                        { pos: 0, color: paletteCtx.sampleSolid() },
                        { pos: rand(0.35, 0.65), color: paletteCtx.sampleSolid() },
                        { pos: 1, color: paletteCtx.sampleSolid() }
                    ],
                    measureX: 100,
                    measureY: 100,
                    fullHeight: true,
                    squareTile: false,
                    alignX: 0.5,
                    alignY: 0,
                    blendMode: 'source-over',
                    vx: rand(-0.005, 0.005),
                    vy: rand(-0.005, 0.005)
                });
            }
            if (index % 2 === 1) {
                return Math.random() < 0.5
                    ? createSculptedCutoffLayer(paletteCtx, 'solidgrad', index)
                    : createSolidShardLayer(paletteCtx, blendProfile, index);
            }
        } else if (style === 'mixed' && index > 0 && Math.random() < 0.42) {
            const roll = Math.random();
            if (roll < 0.25) return createHardEdgeAbExLayer(paletteCtx, blendProfile, index);
            if (roll < 0.5) return createSoftEdgeAbExLayer(paletteCtx, blendProfile, index);
            return createSculptedCutoffLayer(paletteCtx, blendProfile, index);
        } else if (style === 'geometric' && index > 0 && Math.random() < 0.45) {
            return createSculptedCutoffLayer(paletteCtx, blendProfile, index, ['stepped', 'facet', 'scallop', 'lens']);
        } else if (style === 'flow' && index > 0 && Math.random() < 0.35) {
            return createSculptedCutoffLayer(paletteCtx, blendProfile, index, ['wave', 'bezier', 'lens', 'organic']);
        } else if (mixSolid && index > 0 && index % 3 === 1) {
            return createSolidShardLayer(paletteCtx, blendProfile, index);
        }

        let allowedTypes;
        let forceHard = false;
        let forceSoft = false;

        if (style === 'flow') {
            allowedTypes = ['linear', 'linear', 'radial', 'radial'];
            forceSoft = true;
        } else if (style === 'geometric') {
            allowedTypes = ['linear', 'linear', 'stripes', 'checkers', 'radial'];
            forceHard = true;
        } else if (style === 'prism') {
            allowedTypes = ['conic', 'conic', 'linear', 'radial'];
        } else if (style === 'solidgrad') {
            allowedTypes = ['linear', 'linear', 'radial', 'conic'];
            forceSoft = true;
        } else {
            allowedTypes = ['linear', 'linear', 'radial', 'conic', 'checkers', 'stripes'];
        }

        const type = pick(allowedTypes);
        const angle = randInt(0, 360);
        const blendMode = pickBlendMode(blendProfile, index);
        const vx = rand(-0.009, 0.009);
        const vy = rand(-0.009, 0.009);

        if (type === 'checkers') {
            const size = rand(14, 48);
            return new GradientLayer({
                type: 'checkers',
                checkerVariant: Math.random() > 0.5 ? 'grid' : 'diagonal',
                color1: paletteCtx.sample(rand(0.14, 0.42)),
                color2: Math.random() > 0.35 ? 'rgba(0, 0, 0, 0)' : paletteCtx.sample(rand(0.14, 0.42)),
                measureX: size,
                measureY: size,
                fullHeight: false,
                squareTile: true,
                alignX: 0.5,
                alignY: 0.5,
                blendMode,
                vx,
                vy
            });
        }

        if (type === 'stripes') {
            const bands = randInt(2, 5);
            const stops = [];
            for (let i = 0; i < bands; i++) {
                const start = i / bands;
                const end = (i + 1) / bands;
                const c = i % 2 === 0 ? paletteCtx.sample() : (Math.random() > 0.45 ? 'rgba(0,0,0,0)' : paletteCtx.sample());
                stops.push({ pos: start, color: c });
                stops.push({ pos: end, color: c });
            }
            const m = rand(22, 95);
            return new GradientLayer({
                type: 'stripes',
                angle,
                stops,
                measureX: m,
                measureY: m,
                fullHeight: Math.random() < 0.55,
                squareTile: false,
                alignX: 0.5,
                alignY: 0,
                blendMode,
                vx,
                vy
            });
        }

        const stops = [];
        const useHard = forceHard || (!forceSoft && Math.random() > 0.48);

        if (useHard) {
            if (type === 'conic') {
                const slices = randInt(3, 7);
                for (let i = 0; i < slices; i++) {
                    const c = i % 2 === 0 ? paletteCtx.sample() : (Math.random() > 0.5 ? 'rgba(0,0,0,0)' : paletteCtx.sample());
                    stops.push({ pos: i / slices, color: c });
                    stops.push({ pos: (i + 1) / slices, color: c });
                }
            } else {
                const p = randInt(12, 88) / 100;
                const c1 = paletteCtx.sample();
                const c2 = Math.random() > 0.42 ? 'rgba(0,0,0,0)' : paletteCtx.sample();
                stops.push({ pos: p, color: c1 }, { pos: p, color: c2 });
            }
        } else {
            const count = randInt(3, 5);
            for (let i = 0; i < count; i++) {
                const pos = count === 1 ? 0.5 : i / (count - 1);
                const isTransparent = (style === 'solidgrad' && i === count - 1) || (i > 0 && i < count - 1 && Math.random() < 0.35);
                stops.push({
                    pos,
                    color: isTransparent ? 'rgba(0,0,0,0)' : paletteCtx.sample(style === 'solidgrad' ? rand(0.32, 0.78) : undefined)
                });
            }
            if (type === 'conic') {
                stops[stops.length - 1] = { pos: 1, color: stops[0].color };
            }
        }

        const isFlow = style === 'flow';
        const measureX = isFlow ? rand(65, 100) : rand(20, 96);
        const fullHeight = type === 'linear' && (isFlow || style === 'solidgrad' || Math.random() < 0.5);
        const squareTile = type === 'radial' || type === 'conic';

        return new GradientLayer({
            type,
            angle,
            stops,
            centerX: (isFlow || style === 'solidgrad') ? rand(0.2, 0.8) : 0.5,
            centerY: (isFlow || style === 'solidgrad') ? rand(0.2, 0.8) : 0.5,
            radiusScale: (isFlow || style === 'solidgrad') ? rand(0.65, 1.05) : rand(0.45, 0.75),
            measureX,
            measureY: isFlow ? 100 : measureX,
            fullHeight,
            squareTile,
            alignX: isFlow ? rand(0, 1) : 0.5,
            alignY: isFlow ? rand(0, 1) : (squareTile ? 0.5 : 0),
            blendMode,
            vx: isFlow ? rand(-0.005, 0.005) : vx,
            vy: isFlow ? rand(-0.005, 0.005) : vy
        });
    }

    // ---------- Curated Compositional Archetype Builders (Gallery-Grade) ----------

    /**
     * Appends multi-scale, chord-locked optical depth layers tailored to each pattern mode so the
     * `Layers` slider genuinely scales compositional complexity across all non-classic presets
     * (recreating the emergent intersecting richness of `Original 1:1` without mud or wallpaper).
     */
    function appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, mode) {
        const extraCount = clamp(Math.round(complexity * 0.75) - 2, 2, 12);
        const colors = [chord.primary, chord.secondary, chord.accent, chord.glow, chord.ground];
        const isDarkGround = luminance(chord.ground) < 0.42;

        const pickChordColor = (idx, shift = 0) => colors[(idx + shift) % colors.length];
        const pickSafeBlend = (preferred) => {
            if (blendProfile === 'watercolor') return pick(['multiply', 'multiply', 'source-over', 'soft-light']);
            if (blendProfile === 'luminous') return pick(['screen', 'soft-light', 'source-over']);
            if (blendProfile === 'vivid') return pick(['overlay', 'hard-light', 'source-over', 'soft-light']);
            if (blendProfile === 'overprint') return pick(['multiply', 'source-over', 'darken', 'source-over']);
            if (blendProfile === 'solarize') return pick(['source-over', 'source-over', 'exclusion', 'difference', 'overlay']);
            if (blendProfile === 'solidgrad') return 'source-over';
            return pick(preferred);
        };

        for (let i = 0; i < extraCount; i++) {
            const c1 = pickChordColor(i);
            const c2 = pickChordColor(i, 2);
            const alpha = rand(0.18, 0.44);

            if (mode === 'hardedge') {
                const roll = Math.random();
                if (roll < 0.48) {
                    // Crisp Albers/Held translucent hard-cut tiled gradient plane creating emergent sub-facets
                    const stop = randInt(22, 78) / 100;
                    const m = rand(28, 86);
                    layers.push(new GradientLayer({
                        type: 'linear',
                        angle: pick([0, 30, 45, 60, 90, 120, 135, 150, 180, 225, 270, 315]),
                        measureX: m,
                        measureY: m,
                        fullHeight: Math.random() < 0.55,
                        squareTile: false,
                        alignX: 0.5,
                        alignY: 0,
                        blendMode: pickSafeBlend(['source-over', 'multiply', 'soft-light', 'overlay']),
                        edgeBias: 'hard',
                        softFlag: false,
                        stops: [
                            { pos: stop, color: withAlpha(c1, rand(0.2, 0.4)) },
                            { pos: stop, color: 'rgba(0,0,0,0)' }
                        ],
                        vx: rand(-0.005, 0.005),
                        vy: rand(-0.005, 0.005)
                    }));
                } else {
                    const x0 = rand(-0.08, 0.65);
                    const y0 = rand(-0.08, 0.65);
                    const spanX = rand(0.26, 0.68);
                    const spanY = rand(0.26, 0.68);
                    layers.push(new AbExLayer({
                        kind: Math.random() < 0.55 ? 'fold' : 'conduit',
                        fillMode: 'solid',
                        color: withAlpha(c1, rand(0.22, 0.42)),
                        pts: [
                            [x0, y0],
                            [x0 + spanX, y0 + rand(-0.12, 0.12)],
                            [x0 + spanX * rand(0.45, 0.95), y0 + spanY],
                            [x0 + rand(-0.1, 0.1), y0 + spanY * rand(0.55, 1.0)]
                        ],
                        x: x0, y: y0, w: rand(0.14, 0.42), h: rand(0.35, 0.95),
                        skew: rand(-0.06, 0.06), tilt: rand(-0.04, 0.04),
                        blendMode: pickSafeBlend(['source-over', 'multiply', 'soft-light']),
                        edgeBias: 'hard',
                        softFlag: false,
                        vx: rand(-0.003, 0.003),
                        vy: rand(-0.003, 0.003)
                    }));
                }
            } else if (mode === 'softedge') {
                // Overlapping matte pours & atmospheric edges — NEVER bright-center fluorescent tubes!
                const roll = Math.random();
                if (roll < 0.36) {
                    const u = rand(-0.04, 0.66);
                    const span = rand(0.26, 0.58);
                    layers.push(new AbExLayer({
                        kind: 'drape',
                        pts: Math.random() < 0.5
                            ? [[u, -0.05], [u + span, -0.05], [u + span * rand(0.6, 1.2), 1.05], [u + rand(-0.18, 0.18), 1.05]]
                            : [[-0.05, u], [1.05, u + rand(-0.18, 0.18)], [1.05, u + span + rand(-0.14, 0.14)], [-0.05, u + span * rand(0.6, 1.2)]],
                        fillMode: 'gradient',
                        gradType: 'linear',
                        gradAngle: randInt(0, 360),
                        stops: [
                            { pos: 0, color: withAlpha(c1, 0) },
                            { pos: 0.34, color: withAlpha(c1, rand(0.22, 0.4)) },
                            { pos: 0.66, color: withAlpha(c2, rand(0.18, 0.36)) },
                            { pos: 1, color: withAlpha(c2, 0) }
                        ],
                        blendMode: pickSafeBlend(['source-over', 'multiply', 'soft-light']),
                        edgeBias: 'soft',
                        softFlag: true,
                        vx: rand(-0.003, 0.003),
                        vy: rand(-0.003, 0.003)
                    }));
                } else if (roll < 0.7) {
                    layers.push(new AbExLayer({
                        kind: 'bloomclip',
                        vertical: Math.random() < 0.5,
                        flipSide: Math.random() < 0.5,
                        v0: rand(0.15, 0.85),
                        v1: rand(0.15, 0.85),
                        cx: rand(0.12, 0.88),
                        cy: rand(0.12, 0.88),
                        radius: rand(0.28, 0.58),
                        color: withAlpha(c1, rand(0.22, 0.42)),
                        midColor: withAlpha(c2, rand(0.14, 0.28)),
                        blendMode: pickSafeBlend(['multiply', 'soft-light', 'source-over']),
                        edgeBias: 'soft',
                        softFlag: true,
                        vx: rand(-0.003, 0.003),
                        vy: rand(-0.003, 0.003)
                    }));
                } else {
                    layers.push(new AbExLayer({
                        kind: 'tension',
                        vertical: Math.random() < 0.5,
                        flipSide: Math.random() < 0.5,
                        v0: rand(0.16, 0.84),
                        v1: rand(0.16, 0.84),
                        fadeSpan: rand(0.28, 0.58),
                        color: withAlpha(c1, rand(0.2, 0.38)),
                        midColor: withAlpha(c2, rand(0.12, 0.24)),
                        blendMode: pickSafeBlend(['multiply', 'soft-light', 'source-over']),
                        edgeBias: 'soft',
                        softFlag: true,
                        vx: rand(-0.003, 0.003),
                        vy: rand(-0.003, 0.003)
                    }));
                }
            } else if (mode === 'sculpted' || mode === 'solidgrad') {
                const cut = pick(['lens', 'facet', 'stepped', 'bezier']);
                const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, [cut]);
                layer.tiled = (cut === 'stepped') && Math.random() < 0.35;
                layer.measureX = rand(40, 80);
                layer.measureY = layer.measureX;
                layer.fillMode = Math.random() < 0.38 ? 'solid' : 'gradient';
                layer.solidColor = withAlpha(c1, rand(0.22, 0.4));
                layer.gradType = 'linear';
                layer.gradAngle = randInt(0, 360);
                layer.stops = [
                    { pos: 0, color: withAlpha(c1, rand(0.24, 0.44)) },
                    { pos: 1, color: withAlpha(c2, rand(0.06, 0.22)) }
                ];
                layer.blendMode = mode === 'solidgrad'
                    ? pickSafeBlend(['source-over', 'multiply', 'soft-light'])
                    : pickSafeBlend(['source-over', 'multiply', 'soft-light', 'overlay']);
                layer.edgeBias = Math.random() < 0.72 ? 'hard' : 'asymmetric';
                layer.softFlag = false;
                layers.push(layer);
            } else if (mode === 'prism') {
                if (Math.random() < 0.55) {
                    const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, ['facet', 'lens']);
                    layer.tiled = false;
                    layer.fillMode = 'gradient';
                    layer.gradType = 'linear';
                    layer.gradAngle = randInt(0, 360);
                    layer.stops = [
                        { pos: 0, color: withAlpha(c1, rand(0.22, 0.44)) },
                        { pos: 1, color: 'rgba(0,0,0,0)' }
                    ];
                    layer.blendMode = pickSafeBlend(['screen', 'soft-light', 'overlay', 'source-over']);
                    layer.edgeBias = 'hard';
                    layer.softFlag = false;
                    layers.push(layer);
                } else {
                    const stop = randInt(18, 82) / 100;
                    const m = rand(34, 88);
                    layers.push(new GradientLayer({
                        type: 'linear',
                        angle: randInt(0, 360),
                        measureX: m,
                        measureY: m,
                        fullHeight: true,
                        squareTile: false,
                        alignX: 0.5,
                        alignY: 0,
                        blendMode: pickSafeBlend(['screen', 'soft-light', 'source-over']),
                        edgeBias: 'hard',
                        softFlag: false,
                        stops: [
                            { pos: stop, color: withAlpha(c1, rand(0.2, 0.38)) },
                            { pos: stop, color: 'rgba(0,0,0,0)' }
                        ],
                        vx: rand(-0.005, 0.005),
                        vy: rand(-0.005, 0.005)
                    }));
                }
            } else if (mode === 'flow') {
                if (Math.random() < 0.65) {
                    const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, ['bezier', 'lens']);
                    layer.tiled = false;
                    layer.fillMode = 'gradient';
                    layer.gradType = Math.random() < 0.6 ? 'linear' : 'radial';
                    layer.gradAngle = randInt(0, 360);
                    layer.stops = [
                        { pos: 0, color: withAlpha(c1, rand(0.22, 0.42)) },
                        { pos: 0.65, color: withAlpha(c2, rand(0.1, 0.24)) },
                        { pos: 1, color: 'rgba(0,0,0,0)' }
                    ];
                    layer.blendMode = pickSafeBlend(['source-over', 'soft-light', 'screen', 'multiply']);
                    layer.edgeBias = 'soft';
                    layer.softFlag = true;
                    layers.push(layer);
                } else {
                    layers.push(new GradientLayer({
                        type: 'radial',
                        centerX: rand(0.15, 0.85),
                        centerY: rand(0.15, 0.85),
                        radiusScale: rand(0.45, 0.9),
                        measureX: 100,
                        measureY: 100,
                        fullHeight: true,
                        squareTile: false,
                        alignX: 0.5,
                        alignY: 0,
                        blendMode: pickSafeBlend(['soft-light', 'screen', 'source-over']),
                        edgeBias: 'soft',
                        softFlag: true,
                        stops: [
                            { pos: 0, color: withAlpha(c1, rand(0.22, 0.38)) },
                            { pos: 1, color: 'rgba(0,0,0,0)' }
                        ],
                        vx: rand(-0.004, 0.004),
                        vy: rand(-0.004, 0.004)
                    }));
                }
            } else if (mode === 'geometric') {
                const roll = Math.random();
                if (roll < 0.45) {
                    const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, ['stepped', 'facet']);
                    layer.tiled = false;
                    layer.fillMode = 'solid';
                    layer.solidColor = withAlpha(c1, rand(0.24, 0.44));
                    layer.blendMode = pickSafeBlend(['source-over', 'multiply', 'soft-light']);
                    layer.edgeBias = 'hard';
                    layer.softFlag = false;
                    layers.push(layer);
                } else if (roll < 0.78) {
                    // Crisp bold angular plane (avoids wallpaper tiling)
                    const flip = Math.random() < 0.5;
                    const p1 = rand(0.14, 0.68);
                    const p2 = clamp(p1 + rand(0.14, 0.34), 0.28, 0.94);
                    layers.push(new AbExLayer({
                        kind: 'fold',
                        fillMode: 'solid',
                        color: withAlpha(c1, rand(0.22, 0.42)),
                        pts: flip
                            ? [[p1, 0], [p2, 0], [clamp(p2 - rand(0.12, 0.3), 0.12, 0.92), 1], [clamp(p1 - rand(0.08, 0.26), 0, 0.78), 1]]
                            : [[0, p1], [1, clamp(p1 + rand(-0.22, 0.22), 0.08, 0.86)], [1, p2], [0, clamp(p2 + rand(-0.22, 0.22), 0.18, 0.96)]],
                        blendMode: pickSafeBlend(['source-over', 'multiply', 'soft-light']),
                        edgeBias: 'hard',
                        softFlag: false,
                        vx: rand(-0.004, 0.004),
                        vy: rand(-0.004, 0.004)
                    }));
                } else {
                    // Bold cropped geometric arc anchored to a corner/edge
                    const cx = pick([0, 1]);
                    const cy = pick([0, 1]);
                    const a0 = cx === 0 ? (cy === 0 ? 0 : -Math.PI / 2) : (cy === 0 ? Math.PI / 2 : Math.PI);
                    layers.push(new AbExLayer({
                        kind: 'quartercut',
                        fillMode: 'solid',
                        color: withAlpha(c1, rand(0.2, 0.38)),
                        cx,
                        cy,
                        r: rand(0.24, 0.52),
                        a0,
                        a1: a0 + Math.PI / 2,
                        blendMode: pickSafeBlend(['source-over', 'multiply', 'soft-light']),
                        edgeBias: 'hard',
                        softFlag: false,
                        vx: 0,
                        vy: 0
                    }));
                }
            } else if (mode === 'mixed') {
                const roll = Math.random();
                if (roll < 0.36) {
                    const stop = randInt(16, 84) / 100;
                    const m = rand(26, 90);
                    layers.push(new GradientLayer({
                        type: 'linear',
                        angle: randInt(0, 360),
                        measureX: m,
                        measureY: m,
                        fullHeight: Math.random() < 0.55,
                        squareTile: false,
                        alignX: 0.5,
                        alignY: 0,
                        blendMode: pickSafeBlend(['source-over', 'multiply', 'soft-light', 'screen']),
                        edgeBias: Math.random() < 0.65 ? 'hard' : 'soft',
                        softFlag: Math.random() < 0.35,
                        stops: [
                            { pos: stop, color: withAlpha(c1, rand(0.22, 0.44)) },
                            { pos: stop, color: 'rgba(0,0,0,0)' }
                        ],
                        vx: rand(-0.006, 0.006),
                        vy: rand(-0.006, 0.006)
                    }));
                } else if (roll < 0.72) {
                    const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, ['lens', 'facet', 'stepped', 'bezier']);
                    layer.tiled = false;
                    layer.fillMode = 'gradient';
                    layer.gradType = 'linear';
                    layer.gradAngle = randInt(0, 360);
                    layer.stops = [
                        { pos: 0, color: withAlpha(c1, rand(0.22, 0.44)) },
                        { pos: 1, color: 'rgba(0,0,0,0)' }
                    ];
                    layer.blendMode = pickSafeBlend(['source-over', 'multiply', 'soft-light', 'screen']);
                    layer.edgeBias = Math.random() < 0.6 ? 'hard' : 'asymmetric';
                    layers.push(layer);
                } else {
                    layers.push(new AbExLayer({
                        kind: 'tension',
                        vertical: Math.random() < 0.5,
                        flipSide: Math.random() < 0.5,
                        v0: rand(0.18, 0.82),
                        v1: rand(0.18, 0.82),
                        fadeSpan: rand(0.3, 0.6),
                        color: withAlpha(c1, rand(0.22, 0.4)),
                        midColor: withAlpha(c2, rand(0.12, 0.24)),
                        blendMode: pickSafeBlend(['soft-light', 'multiply', 'source-over']),
                        edgeBias: 'asymmetric',
                        softFlag: true,
                        vx: rand(-0.003, 0.003),
                        vy: rand(-0.003, 0.003)
                    }));
                }
            } else if (mode === 'silicon') {
                // Flat 2D CRT/broadcast signal intersections — NO 3D shading, NO rolling sine hills, NO automatic zips!
                const roll = Math.random();
                if (roll < 0.4) {
                    const stop = randInt(20, 80) / 100;
                    const m = rand(30, 84);
                    layers.push(new GradientLayer({
                        type: 'linear',
                        angle: pick([15, 35, 45, 75, 135, 165, 225, 315]),
                        measureX: m,
                        measureY: m,
                        fullHeight: true,
                        squareTile: false,
                        alignX: 0.5,
                        alignY: 0,
                        blendMode: isDarkGround
                            ? pickSafeBlend(['screen', 'soft-light', 'source-over'])
                            : pickSafeBlend(['source-over', 'multiply', 'soft-light']),
                        edgeBias: 'hard',
                        softFlag: false,
                        stops: [
                            { pos: stop, color: withAlpha(c1, rand(0.22, 0.42)) },
                            { pos: stop, color: 'rgba(0,0,0,0)' }
                        ],
                        vx: rand(-0.005, 0.005),
                        vy: rand(-0.005, 0.005)
                    }));
                } else if (roll < 0.8) {
                    const cut = pick(['stepped', 'facet', 'lens']);
                    const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, [cut]);
                    layer.tiled = false;
                    layer.fillMode = Math.random() < 0.35 ? 'solid' : 'gradient';
                    layer.solidColor = withAlpha(c1, rand(0.24, 0.42));
                    layer.gradType = 'linear';
                    layer.gradAngle = pick([0, 45, 90, 135, 180, 225, 315]);
                    layer.stops = [
                        { pos: 0, color: withAlpha(c1, rand(0.26, 0.46)) },
                        { pos: 1, color: withAlpha(c2, rand(0.06, 0.2)) }
                    ];
                    layer.blendMode = isDarkGround
                        ? pickSafeBlend(['screen', 'soft-light', 'source-over'])
                        : pickSafeBlend(['source-over', 'soft-light', 'multiply']);
                    layer.edgeBias = 'hard';
                    layer.softFlag = false;
                    layers.push(layer);
                } else {
                    const cx = pick([0, 1]);
                    const cy = pick([0, 1]);
                    const a0 = cx === 0 ? (cy === 0 ? 0 : -Math.PI / 2) : (cy === 0 ? Math.PI / 2 : Math.PI);
                    layers.push(new AbExLayer({
                        kind: 'quartercut',
                        fillMode: 'solid',
                        color: withAlpha(c1, rand(0.2, 0.38)),
                        cx, cy, r: rand(0.28, 0.72),
                        a0, a1: a0 + Math.PI / 2,
                        blendMode: isDarkGround
                            ? pickSafeBlend(['screen', 'soft-light', 'source-over'])
                            : pickSafeBlend(['source-over', 'multiply']),
                        edgeBias: 'hard',
                        softFlag: false,
                        vx: 0, vy: 0
                    }));
                }
            } else if (mode === 'coffeehouse') {
                // Warm 1990s risograph/woodblock ink overprints — NO awning voids, NO floating pebble blobs!
                const roll = Math.random();
                if (roll < 0.48) {
                    const cut = pick(['stepped', 'facet', 'lens']);
                    const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, [cut]);
                    layer.tiled = false;
                    layer.fillMode = Math.random() < 0.42 ? 'solid' : 'gradient';
                    layer.solidColor = withAlpha(c1, rand(0.22, 0.44));
                    layer.gradType = 'linear';
                    layer.gradAngle = randInt(0, 360);
                    layer.stops = [
                        { pos: 0, color: withAlpha(c1, rand(0.26, 0.46)) },
                        { pos: 1, color: withAlpha(c2, rand(0.08, 0.24)) }
                    ];
                    layer.blendMode = pickSafeBlend(['multiply', 'multiply', 'source-over', 'soft-light']);
                    layer.edgeBias = 'hard';
                    layer.softFlag = false;
                    layers.push(layer);
                } else {
                    const stop = randInt(20, 80) / 100;
                    const m = rand(32, 86);
                    layers.push(new GradientLayer({
                        type: 'linear',
                        angle: pick([0, 30, 60, 90, 120, 150, 180, 210, 300, 330]),
                        measureX: m,
                        measureY: m,
                        fullHeight: Math.random() < 0.55,
                        squareTile: false,
                        alignX: 0.5,
                        alignY: 0,
                        blendMode: pickSafeBlend(['multiply', 'source-over', 'soft-light']),
                        edgeBias: 'hard',
                        softFlag: false,
                        stops: [
                            { pos: stop, color: withAlpha(c1, rand(0.2, 0.4)) },
                            { pos: stop, color: 'rgba(0,0,0,0)' }
                        ],
                        vx: rand(-0.004, 0.004),
                        vy: rand(-0.004, 0.004)
                    }));
                }
            } else if (mode === 'memphis') {
                const memphisInk = isDarkGround ? '#faf3e0' : '#18181b';
                const memphisCream = isDarkGround ? '#18181b' : '#faf3e0';
                const memphisColors = [chord.primary, chord.secondary, chord.accent, chord.glow, memphisInk, memphisCream];
                const mc1 = memphisColors[i % memphisColors.length];
                const mc2 = memphisColors[(i + 2) % memphisColors.length];
                const memphisBlend = blendProfile === 'normal' || blendProfile === 'solidgrad'
                    ? 'source-over'
                    : pickSafeBlend(['source-over', 'source-over', 'overlay', 'soft-light']);
                const roll = Math.random();
                if (roll < 0.30) {
                    const useCheckers = Math.random() < 0.45;
                    const tileColor = Math.random() < 0.45 ? memphisInk : (Math.random() < 0.5 ? mc1 : memphisCream);
                    if (useCheckers) {
                        const sz = rand(4, 24);
                        layers.push(new GradientLayer({
                            type: 'checkers',
                            checkerVariant: Math.random() < 0.45 ? 'diagonal' : 'square',
                            color1: withAlpha(tileColor, rand(0.32, 0.72)),
                            color2: 'rgba(0,0,0,0)',
                            measureX: sz,
                            measureY: sz,
                            fullHeight: false,
                            squareTile: true,
                            alignX: rand(0, 1),
                            alignY: rand(0, 1),
                            blendMode: memphisBlend,
                            edgeBias: 'hard',
                            softFlag: false,
                            vx: rand(-0.006, 0.006),
                            vy: rand(-0.005, 0.005)
                        }));
                    } else {
                        const duty = rand(0.18, 0.44);
                        const sz = rand(4, 24);
                        layers.push(new GradientLayer({
                            type: 'stripes',
                            angle: pick([0, 22, 35, 45, 65, 90, 120, 135, 155]),
                            measureX: sz,
                            measureY: sz,
                            fullHeight: false,
                            squareTile: true,
                            alignX: 0,
                            alignY: 0,
                            stops: [
                                { pos: 0, color: withAlpha(tileColor, rand(0.35, 0.78)) },
                                { pos: duty, color: withAlpha(tileColor, rand(0.35, 0.78)) },
                                { pos: duty + 0.001, color: 'rgba(0,0,0,0)' },
                                { pos: 1, color: 'rgba(0,0,0,0)' }
                            ],
                            blendMode: memphisBlend,
                            edgeBias: 'hard',
                            softFlag: false,
                            vx: rand(-0.007, 0.007),
                            vy: rand(-0.005, 0.005)
                        }));
                    }
                } else if (roll < 0.62) {
                    const cut = pick(['stepped', 'stepped', 'scallop', 'wave']);
                    const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, [cut]);
                    layer.tiled = Math.random() < 0.35;
                    layer.measureX = rand(28, 72);
                    layer.measureY = layer.measureX;
                    if (cut === 'stepped') {
                        layer.stepCount = randInt(4, 8);
                        layer.stepLevels = Array.from({ length: layer.stepCount }, (_, s) =>
                            clamp(0.18 + (s % 2 === 0 ? 0.14 : 0.44) + rand(-0.08, 0.08), 0.1, 0.9)
                        );
                    }
                    const useSolid = Math.random() < 0.38;
                    layer.fillMode = useSolid ? 'solid' : 'gradient';
                    layer.solidColor = withAlpha(mc1, rand(0.38, 0.72));
                    layer.gradType = 'linear';
                    layer.gradAngle = randInt(0, 360);
                    layer.stops = [
                        { pos: 0, color: withAlpha(mc1, rand(0.45, 0.82)) },
                        { pos: rand(0.45, 0.72), color: withAlpha(mc2, rand(0.24, 0.56)) },
                        { pos: 1, color: 'rgba(0,0,0,0)' }
                    ];
                    layer.blendMode = memphisBlend;
                    layer.edgeBias = 'hard';
                    layer.softFlag = false;
                    layers.push(layer);
                } else {
                    const kind = pick(['quartercut', 'conduit', 'fold']);
                    const x0 = rand(-0.1, 0.82);
                    const y0 = rand(-0.1, 0.82);
                    const a0 = rand(0, Math.PI * 2);
                    layers.push(new AbExLayer({
                        kind,
                        fillMode: Math.random() < 0.58 ? 'solid' : 'gradient',
                        color: withAlpha(mc1, rand(0.42, 0.84)),
                        gradType: 'linear',
                        gradAngle: randInt(0, 360),
                        stops: [
                            { pos: 0, color: withAlpha(mc1, rand(0.48, 0.86)) },
                            { pos: 0.65, color: withAlpha(mc2, rand(0.22, 0.52)) },
                            { pos: 1, color: 'rgba(0,0,0,0)' }
                        ],
                        cx: rand(-0.05, 1.05),
                        cy: rand(-0.05, 1.05),
                        r: rand(0.14, 0.44),
                        a0,
                        a1: a0 + pick([Math.PI / 2, Math.PI * 0.75, Math.PI]),
                        x: x0,
                        y: y0,
                        w: rand(0.12, 0.46),
                        h: rand(0.05, 0.22),
                        skew: rand(-0.28, 0.28),
                        tilt: rand(-0.22, 0.22),
                        pts: [
                            [x0, y0],
                            [x0 + rand(0.18, 0.52), y0 + rand(-0.18, 0.18)],
                            [x0 + rand(0.08, 0.42), y0 + rand(0.2, 0.54)]
                        ],
                        blendMode: memphisBlend,
                        edgeBias: 'hard',
                        softFlag: false,
                        vx: rand(-0.005, 0.005),
                        vy: rand(-0.005, 0.005)
                    }));
                }
            } else if (mode === 'opart') {
                const opPalette = [chord.primary, chord.secondary, chord.accent, chord.glow];
                const oc1 = opPalette[i % opPalette.length];
                const oc2 = opPalette[(i + 1) % opPalette.length];
                const opBlend = blendProfile === 'normal'
                    ? (Math.random() < 0.8 ? 'source-over' : pick(['screen', 'exclusion']))
                    : pickSafeBlend(['source-over', 'source-over', 'screen', 'exclusion', 'soft-light']);
                if (Math.random() < 0.65) {
                    const angle = randInt(0, 180);
                    const rad = (angle * Math.PI) / 180;
                    const duty = rand(0.18, 0.35);
                    const period = Math.random() < 0.45 ? rand(14, 32) : (Math.random() < 0.5 ? rand(7, 15) : rand(3.5, 8));
                    const speed = rand(0.005, 0.015) * (Math.random() < 0.5 ? 1 : -1);
                    layers.push(new GradientLayer({
                        type: 'stripes',
                        angle,
                        squareTile: true,
                        fullHeight: false,
                        measureX: period,
                        measureY: period,
                        alignX: 0,
                        alignY: 0,
                        stops: [
                            { pos: 0, color: withAlpha(oc1, rand(0.32, 0.64)) },
                            { pos: duty, color: withAlpha(oc1, rand(0.32, 0.64)) },
                            { pos: duty + 0.002, color: 'rgba(0,0,0,0)' },
                            { pos: 1, color: 'rgba(0,0,0,0)' }
                        ],
                        blendMode: opBlend,
                        edgeBias: 'hard',
                        softFlag: false,
                        vx: Math.cos(rad) * speed,
                        vy: Math.sin(rad) * speed
                    }));
                } else {
                    const cut = pick(['wave', 'lens', 'stepped']);
                    const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, [cut]);
                    layer.tiled = false;
                    layer.fillMode = 'gradient';
                    layer.gradType = 'linear';
                    layer.gradAngle = randInt(0, 360);
                    layer.stops = [
                        { pos: 0, color: withAlpha(oc1, rand(0.3, 0.58)) },
                        { pos: 0.45, color: 'rgba(0,0,0,0)' },
                        { pos: 0.65, color: 'rgba(0,0,0,0)' },
                        { pos: 1, color: withAlpha(oc2, rand(0.24, 0.48)) }
                    ];
                    layer.blendMode = opBlend;
                    layer.edgeBias = 'hard';
                    layer.softFlag = false;
                    layers.push(layer);
                }
            } else if (mode === 'risograph') {
                const risoSpots = [chord.primary, chord.secondary, chord.accent];
                const rc1 = risoSpots[i % risoSpots.length];
                const rc2 = risoSpots[(i + 1) % risoSpots.length];
                const risoRoll = Math.random();
                if (risoRoll < 0.42) {
                    const cut = pick(['stepped', 'facet', 'lens']);
                    const plate = createSculptedCutoffLayer(paletteCtx, 'overprint', i + 2, [cut]);
                    plate.tiled = false;
                    plate.fillMode = Math.random() < 0.5 ? 'solid' : 'gradient';
                    plate.solidColor = withAlpha(rc1, rand(0.28, 0.58));
                    plate.gradType = 'linear';
                    plate.gradAngle = randInt(0, 360);
                    plate.stops = [
                        { pos: 0, color: withAlpha(rc1, rand(0.32, 0.62)) },
                        { pos: 1, color: withAlpha(rc2, rand(0.1, 0.34)) }
                    ];
                    plate.blendMode = pickSafeBlend(['multiply', 'multiply', 'darken', 'source-over']);
                    plate.edgeBias = 'hard';
                    plate.softFlag = false;
                    plate.vx = rand(-0.003, 0.003);
                    plate.vy = rand(-0.003, 0.003);
                    layers.push(plate);
                } else if (risoRoll < 0.72) {
                    // Crisp small misregistered geometric shapes or bold architectural slabs
                    const isSmall = Math.random() < 0.55;
                    const misX = rand(-0.018, 0.018);
                    const misY = rand(-0.018, 0.018);
                    const kind = pick(['quartercut', 'conduit', 'fold']);
                    const x0 = rand(0.02, 0.76);
                    const y0 = rand(0.02, 0.76);
                    const a0 = rand(0, Math.PI * 2);
                    layers.push(new AbExLayer({
                        kind,
                        fillMode: 'solid',
                        color: withAlpha(rc1, rand(0.3, 0.6)),
                        cx: clamp(rand(0.08, 0.92) + misX, 0, 1),
                        cy: clamp(rand(0.08, 0.92) + misY, 0, 1),
                        r: isSmall ? rand(0.08, 0.22) : rand(0.34, 0.72),
                        a0,
                        a1: a0 + pick([Math.PI / 2, Math.PI]),
                        x: x0 + misX,
                        y: y0 + misY,
                        w: isSmall ? rand(0.08, 0.24) : rand(0.28, 0.85),
                        h: isSmall ? rand(0.08, 0.22) : rand(0.14, 0.38),
                        skew: rand(-0.1, 0.1),
                        tilt: rand(-0.08, 0.08),
                        pts: [
                            [x0 + misX, y0 + misY],
                            [x0 + (isSmall ? rand(0.12, 0.28) : rand(0.35, 0.75)), y0 + rand(-0.08, 0.08)],
                            [x0 + (isSmall ? rand(0.08, 0.24) : rand(0.25, 0.68)), y0 + (isSmall ? rand(0.12, 0.28) : rand(0.35, 0.75))]
                        ],
                        blendMode: pickSafeBlend(['multiply', 'multiply', 'darken', 'source-over']),
                        edgeBias: 'hard',
                        softFlag: false,
                        vx: rand(-0.0025, 0.0025),
                        vy: rand(-0.0025, 0.0025)
                    }));
                } else {
                    // Halftone-like fine checkers or stripes overprint using spot inks
                    const useCheckers = Math.random() < 0.45;
                    const sz = rand(3.5, 10);
                    if (useCheckers) {
                        layers.push(new GradientLayer({
                            type: 'checkers',
                            checkerVariant: Math.random() < 0.5 ? 'diagonal' : 'square',
                            color1: withAlpha(rc1, rand(0.22, 0.46)),
                            color2: 'rgba(0,0,0,0)',
                            measureX: sz,
                            measureY: sz,
                            fullHeight: false,
                            squareTile: true,
                            alignX: rand(0, 1),
                            alignY: rand(0, 1),
                            blendMode: pickSafeBlend(['multiply', 'multiply', 'source-over']),
                            edgeBias: 'hard',
                            softFlag: false,
                            vx: rand(-0.0025, 0.0025),
                            vy: rand(-0.0025, 0.0025)
                        }));
                    } else {
                        const duty = rand(0.22, 0.42);
                        layers.push(new GradientLayer({
                            type: 'stripes',
                            angle: pick([0, 15, 30, 45, 75, 90, 120, 135, 165]),
                            measureX: sz,
                            measureY: sz,
                            fullHeight: false,
                            squareTile: true,
                            alignX: rand(0, 1),
                            alignY: rand(0, 1),
                            blendMode: pickSafeBlend(['multiply', 'multiply', 'darken', 'source-over']),
                            edgeBias: 'hard',
                            softFlag: false,
                            stops: [
                                { pos: 0, color: withAlpha(rc1, rand(0.24, 0.5)) },
                                { pos: duty, color: withAlpha(rc1, rand(0.24, 0.5)) },
                                { pos: duty + 0.002, color: 'rgba(0,0,0,0)' },
                                { pos: 1, color: 'rgba(0,0,0,0)' }
                            ],
                            vx: rand(-0.003, 0.003),
                            vy: rand(-0.003, 0.003)
                        }));
                    }
                }
            }
        }
    }

    function buildHardEdgeAbExScene(paletteCtx, blendProfile, complexity) {
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const archetype = pick(['herrera-diagonal', 'newman-zip', 'kelly-curve', 'halley-conduit']);

        // Subtle luminous base ground gradient (very restrained tonal shift so hard planes pop)
        layers.push(new GradientLayer({
            type: 'linear',
            angle: pick([0, 90, 45, 135, 180, 270]),
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 1, color: withAlpha(chord.primary, 0.14) }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        if (archetype === 'herrera-diagonal') {
            // Carmen Herrera / Ellsworth Kelly: 2-4 monumental razor-sharp diagonal wedges meeting at golden ratio
            const flip = Math.random() < 0.5;
            const splitA = rand(0.28, 0.72);
            const splitB = clamp(splitA + rand(-0.38, 0.38), 0.12, 0.88);
            // Primary monumental diagonal plane
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: Math.random() < 0.75 ? 'solid' : 'gradient',
                color: chord.primary,
                gradType: 'linear', gradAngle: flip ? 135 : 45,
                stops: [{ pos: 0, color: chord.primary }, { pos: 1, color: withAlpha(chord.primary, 0.82) }],
                pts: flip
                    ? [[splitA, 0], [1, 0], [1, 1], [splitB, 1]]
                    : [[0, 0], [splitA, 0], [splitB, 1], [0, 1]],
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            // Secondary counter-wedge creating sharp geometric dialogue
            const c1 = rand(0.18, 0.82);
            const c2 = rand(0.18, 0.82);
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.secondary,
                pts: Math.random() < 0.5
                    ? [[0, c1], [splitA, c2], [splitB, 1], [0, 1]]
                    : [[splitA, 0], [1, 0], [1, c1], [splitB, c2]],
                blendMode: heroBlend(blendProfile, 2), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            // Optional Rockburne edge-anchored architectural plane or crisp structural seam (NO floating sticker triangles!)
            if (complexity >= 6) {
                if (Math.random() < 0.45) {
                    layers.push(new AbExLayer({
                        kind: 'zip',
                        vertical: Math.random() < 0.75,
                        pos: splitA,
                        thickness: rand(0.012, 0.028),
                        color: chord.accent,
                        softEdgeColor: withAlpha(chord.accent, 0),
                        blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
                    }));
                } else {
                    const rightAnchor = Math.random() < 0.5;
                    layers.push(new AbExLayer({
                        kind: 'fold',
                        fillMode: 'solid',
                        color: chord.accent,
                        pts: rightAnchor
                            ? [[rand(0.56, 0.76), 0], [1, 0], [1, rand(0.42, 0.76)], [rand(0.66, 0.84), rand(0.28, 0.62)]]
                            : [[0, 0], [rand(0.24, 0.44), 0], [rand(0.14, 0.34), rand(0.32, 0.64)], [0, rand(0.42, 0.78)]],
                        blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
                    }));
                }
            }
        } else if (archetype === 'newman-zip') {
            // Barnett Newman: vast saturated luminous field sliced by 1-3 taut off-center zips
            const vertical = Math.random() < 0.78;
            // Vast dominant field with subtle breathing gradient
            layers.push(new GradientLayer({
                type: 'linear',
                angle: vertical ? 90 : 0,
                stops: [
                    { pos: 0, color: chord.primary },
                    { pos: 0.5, color: withAlpha(chord.glow, 0.25) },
                    { pos: 1, color: chord.primary }
                ],
                measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
                alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
            }));

            // Secondary broad flanking field on one side (golden ratio)
            const split = pick([0.236, 0.382, 0.618, 0.764]);
            layers.push(new AbExLayer({
                kind: 'conduit',
                fillMode: 'solid',
                color: chord.secondary,
                x: vertical ? (split > 0.5 ? split : 0) : 0,
                y: vertical ? 0 : (split > 0.5 ? split : 0),
                w: vertical ? (split > 0.5 ? 1 - split : split) : 1,
                h: vertical ? 1 : (split > 0.5 ? 1 - split : split),
                skew: 0, tilt: 0,
                blendMode: heroBlend(blendProfile, 2), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            // 1 to 3 taut high-contrast zips
            const zipCount = clamp(Math.round(complexity / 4), 1, 3);
            const zipPositions = shuffle([split, 0.18, 0.382, 0.618, 0.84]).slice(0, zipCount);
            for (let i = 0; i < zipPositions.length; i++) {
                layers.push(new AbExLayer({
                    kind: 'zip',
                    vertical,
                    pos: zipPositions[i],
                    thickness: i === 0 ? rand(0.016, 0.042) : rand(0.008, 0.022),
                    color: i === 0 ? chord.accent : (i === 1 ? chord.ground : chord.glow),
                    softEdgeColor: withAlpha(chord.accent, 0),
                    blendMode: heroBlend(blendProfile, 3 + i), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
                }));
            }
        } else if (archetype === 'kelly-curve') {
            // Ellsworth Kelly / Jack Youngerman: monumental taut sweeping curve cutting into a crisp ground
            const cornerX = pick([0, 1]);
            const cornerY = pick([0, 1]);
            const startA = cornerX === 0
                ? (cornerY === 0 ? 0 : -Math.PI / 2)
                : (cornerY === 0 ? Math.PI / 2 : Math.PI);
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'solid',
                color: chord.primary,
                cx: cornerX, cy: cornerY,
                r: rand(0.68, 1.05),
                a0: startA, a1: startA + Math.PI / 2,
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            // Counter-arc from opposite corner or bold intersecting plane
            const oppX = 1 - cornerX;
            const oppY = 1 - cornerY;
            const oppA = oppX === 0
                ? (oppY === 0 ? 0 : -Math.PI / 2)
                : (oppY === 0 ? Math.PI / 2 : Math.PI);
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: Math.random() < 0.6 ? 'solid' : 'gradient',
                color: chord.secondary,
                gradType: 'linear', gradAngle: randInt(0, 360),
                stops: [{ pos: 0, color: chord.secondary }, { pos: 1, color: chord.glow }],
                cx: oppX, cy: oppY,
                r: rand(0.42, 0.72),
                a0: oppA, a1: oppA + Math.PI / 2,
                blendMode: heroBlend(blendProfile, 2), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            // Crisp accent bar or diagonal slice
            layers.push(new AbExLayer({
                kind: 'zip',
                vertical: Math.random() < 0.6,
                pos: pick([0.382, 0.618]),
                thickness: rand(0.015, 0.038),
                color: chord.accent,
                softEdgeColor: withAlpha(chord.accent, 0),
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else {
            // Peter Halley / Mary Heilmann: architectural orthogonal cells & conduits with slight off-axis tension
            const cellX = rand(0.08, 0.24);
            const cellY = rand(0.14, 0.3);
            const cellW = rand(0.32, 0.46);
            const cellH = rand(0.42, 0.64);
            // Primary conduit running through the frame
            layers.push(new AbExLayer({
                kind: 'conduit',
                fillMode: 'solid',
                color: chord.secondary,
                x: 0, y: rand(0.42, 0.58), w: 1, h: rand(0.06, 0.14),
                skew: 0, tilt: rand(-0.02, 0.02),
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
            // Primary architectural cell
            layers.push(new AbExLayer({
                kind: 'conduit',
                fillMode: 'solid',
                color: chord.primary,
                x: cellX, y: cellY, w: cellW, h: cellH,
                skew: rand(-0.025, 0.025), tilt: rand(-0.02, 0.02),
                blendMode: heroBlend(blendProfile, 2), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
            // Secondary counter-cell
            layers.push(new AbExLayer({
                kind: 'conduit',
                fillMode: Math.random() < 0.7 ? 'solid' : 'gradient',
                color: chord.glow,
                gradType: 'linear', gradAngle: 90,
                stops: [{ pos: 0, color: chord.glow }, { pos: 1, color: chord.secondary }],
                x: cellX + cellW + rand(0.04, 0.1), y: rand(0.1, 0.32),
                w: rand(0.22, 0.36), h: rand(0.44, 0.68),
                skew: rand(-0.025, 0.025), tilt: rand(-0.02, 0.02),
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
            // Crisp punctuation accent zip
            layers.push(new AbExLayer({
                kind: 'zip',
                vertical: true,
                pos: cellX + cellW * 0.5,
                thickness: rand(0.014, 0.03),
                color: chord.accent,
                softEdgeColor: withAlpha(chord.accent, 0),
                blendMode: heroBlend(blendProfile, 4), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'hardedge');
        return { ground: chord.ground, layers };
    }

    function buildSoftEdgeAbExScene(paletteCtx, blendProfile, complexity) {
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        // Never feed rigid stripe bars into watercolor soak-stain mode — keep soak-stain deeply atmospheric & organic!
        const isWatercolor = blendProfile === 'watercolor';
        const archetype = isWatercolor
            ? pick(['gilliam-veil', 'rothko-stack'])
            : pick(['rothko-stack', 'scully-bars', 'gilliam-veil']);

        // Luminous atmospheric under-ground
        layers.push(new GradientLayer({
            type: 'radial',
            centerX: pick([0.32, 0.5, 0.68]), centerY: pick([0.36, 0.5, 0.64]), radiusScale: 1.05,
            stops: [
                { pos: 0, color: withAlpha(chord.glow, isWatercolor ? 0.52 : 0.38) },
                { pos: 1, color: chord.ground }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
        }));

        if (archetype === 'rothko-stack') {
            // Authentic Mark Rothko: 2 or 3 intentionally stacked horizontal floating fields with breathing margins
            const bandCount = complexity >= 10 ? 3 : pick([2, 3]);
            const marginX = rand(0.05, 0.09);
            const bandW = 1 - marginX * 2;
            const heights = bandCount === 2
                ? [rand(0.44, 0.54), rand(0.26, 0.36)]
                : [rand(0.26, 0.34), rand(0.28, 0.36), rand(0.14, 0.22)];
            const colors = [chord.primary, chord.secondary, chord.accent];
            let cursorY = rand(0.05, 0.08);

            for (let i = 0; i < bandCount; i++) {
                const bh = heights[i];
                const col = colors[i % colors.length];
                const shiftCol = mixColor(col, i === 0 ? chord.glow : chord.ground, isWatercolor ? 0.28 : 0.2);
                layers.push(new AbExLayer({
                    kind: 'rothko',
                    x: marginX,
                    y: cursorY,
                    w: bandW,
                    h: bh,
                    color: withAlpha(col, isWatercolor ? rand(0.76, 0.9) : rand(0.88, 0.98)),
                    coreColor: withAlpha(shiftCol, isWatercolor ? rand(0.7, 0.86) : rand(0.84, 0.96)),
                    glowColor: withAlpha(chord.glow, rand(0.2, 0.36)),
                    blendMode: isWatercolor && i > 0 ? 'multiply' : heroBlend(blendProfile, i),
                    edgeBias: 'soft',
                    softFlag: true,
                    vx: 0, vy: 0
                }));
                cursorY += bh + rand(0.025, 0.05);
            }
        } else if (archetype === 'scully-bars') {
            // Sean Scully matte heavy architectural blocks with breathing dark ground seams (NO glossy tubes!)
            const splitX = pick([0.382, 0.618]);
            const gap = 0.014;
            const leftRows = randInt(2, 3);
            const rightCols = randInt(2, 3);
            const barColors = [chord.primary, chord.secondary, chord.accent, chord.glow];

            const availH = 1 - gap * (leftRows + 1);
            const rowH = availH / leftRows;
            for (let r = 0; r < leftRows; r++) {
                const c1 = barColors[r % barColors.length];
                const c2 = mixColor(c1, chord.ground, 0.22);
                layers.push(new AbExLayer({
                    kind: 'scullybar',
                    vertical: false,
                    x: gap, y: gap + r * (rowH + gap), w: splitX - gap * 1.5, h: rowH,
                    color: c1,
                    color2: c2,
                    edgeFade: false,
                    blendMode: heroBlend(blendProfile, r + 1),
                    edgeBias: 'asymmetric',
                    softFlag: false,
                    vx: 0, vy: 0
                }));
            }

            const rightW = 1 - splitX - gap * 1.5;
            const colW = (rightW - gap * (rightCols - 1)) / rightCols;
            for (let c = 0; c < rightCols; c++) {
                const c1 = barColors[(c + 2) % barColors.length];
                const c2 = mixColor(c1, chord.ground, 0.26);
                layers.push(new AbExLayer({
                    kind: 'scullybar',
                    vertical: true,
                    x: splitX + gap * 0.5 + c * (colW + gap), y: gap, w: colW, h: 1 - gap * 2,
                    color: c1,
                    color2: c2,
                    edgeFade: false,
                    blendMode: heroBlend(blendProfile, leftRows + c + 1),
                    edgeBias: 'asymmetric',
                    softFlag: false,
                    vx: 0, vy: 0
                }));
            }
        } else {
            // Helen Frankenthaler / Sam Gilliam soak-stain: layered translucent pigment pours across warm/deep ground
            const pourBlend = isWatercolor ? 'multiply' : heroBlend(blendProfile, 2);
            layers.push(new AbExLayer({
                kind: 'bloomclip',
                vertical: Math.random() < 0.5, flipSide: Math.random() < 0.5,
                v0: rand(0.18, 0.42), v1: rand(0.28, 0.58),
                cx: rand(0.2, 0.55), cy: rand(0.22, 0.58),
                radius: rand(0.55, 0.85),
                color: withAlpha(chord.primary, isWatercolor ? 0.78 : 0.86),
                midColor: withAlpha(chord.glow, 0.45),
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'soft', softFlag: true, vx: 0, vy: 0
            }));

            layers.push(new AbExLayer({
                kind: 'drape',
                pts: [[rand(-0.06, 0.22), -0.06], [rand(0.58, 0.92), -0.06], [rand(0.42, 0.88), 1.06], [rand(-0.06, 0.34), 1.06]],
                fillMode: 'gradient', gradType: 'linear', gradAngle: randInt(15, 75),
                stops: [
                    { pos: 0, color: withAlpha(chord.secondary, 0) },
                    { pos: 0.28, color: withAlpha(chord.secondary, isWatercolor ? 0.68 : 0.78) },
                    { pos: 0.72, color: withAlpha(chord.glow, 0.52) },
                    { pos: 1, color: withAlpha(chord.secondary, 0) }
                ],
                blendMode: pourBlend, edgeBias: 'soft', softFlag: true, vx: 0, vy: 0
            }));

            layers.push(new AbExLayer({
                kind: 'tension',
                vertical: Math.random() < 0.5, flipSide: Math.random() < 0.5,
                v0: rand(0.32, 0.76), v1: rand(0.22, 0.68),
                fadeSpan: rand(0.38, 0.68),
                color: withAlpha(chord.accent, isWatercolor ? 0.72 : 0.82),
                midColor: withAlpha(chord.primary, 0.34),
                blendMode: isWatercolor ? 'multiply' : heroBlend(blendProfile, 3), edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
            }));
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'softedge');
        return { ground: chord.ground, layers };
    }

    function buildSculptedScene(paletteCtx, blendProfile, complexity) {
        // Editorial risograph / exhibition poster composition: counter-directional sculpted planes
        // across 3 distinct archetypes (ZERO stacked PowerPoint horizontal sine hills!)
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const baseAngle = pick([0, 35, 90, 145, 180, 215, 270, 325]);
        const archetype = pick(['asymmetric-cut', 'diagonal-slash', 'interlocking-planes']);

        // 1. Clean high-chroma editorial base field
        layers.push(new GradientLayer({
            type: archetype === 'interlocking-planes' ? 'radial' : 'linear',
            angle: baseAngle,
            centerX: pick([0.28, 0.72]), centerY: pick([0.28, 0.72]), radiusScale: 1.05,
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 1, color: mixColor(chord.ground, chord.glow, 0.32) }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        if (archetype === 'diagonal-slash') {
            // Monumental diagonal slash + opposing sculpted lens
            const flip = Math.random() < 0.5;
            const splitA = rand(0.24, 0.62);
            const splitB = clamp(splitA + rand(-0.28, 0.28), 0.14, 0.86);
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.primary,
                pts: flip
                    ? [[splitA, 0], [1, 0], [1, 1], [splitB, 1]]
                    : [[0, 0], [splitA, 0], [splitB, 1], [0, 1]],
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            const lens = createSculptedCutoffLayer(paletteCtx, blendProfile, 2, ['lens', 'wave']);
            lens.tiled = false;
            lens.vertical = Math.random() < 0.5;
            lens.fillMode = 'gradient';
            lens.gradType = 'linear';
            lens.gradAngle = (baseAngle + 95) % 360;
            lens.stops = [
                { pos: 0, color: withAlpha(chord.secondary, 0.92) },
                { pos: 1, color: withAlpha(chord.glow, 0.64) }
            ];
            lens.edgeBias = 'asymmetric';
            layers.push(lens);

            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'solid',
                color: chord.accent,
                cx: flip ? 0 : 1, cy: pick([0, 1]),
                r: rand(0.28, 0.48),
                a0: 0, a1: Math.PI * 2,
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else if (archetype === 'interlocking-planes') {
            // Interlocking stepped/bezier counter-planes meeting around an off-center pivot
            const planeA = createSculptedCutoffLayer(paletteCtx, blendProfile, 1, ['stepped', 'bezier']);
            planeA.tiled = false;
            planeA.vertical = false;
            planeA.flipSide = Math.random() < 0.5;
            planeA.fillMode = 'solid';
            planeA.solidColor = chord.primary;
            planeA.edgeBias = 'hard';
            layers.push(planeA);

            const planeB = createSculptedCutoffLayer(paletteCtx, blendProfile, 2, ['stepped', 'facet']);
            planeB.tiled = false;
            planeB.vertical = true;
            planeB.flipSide = Math.random() < 0.5;
            planeB.fillMode = 'gradient';
            planeB.gradType = 'linear';
            planeB.gradAngle = (baseAngle + 90) % 360;
            planeB.stops = [
                { pos: 0, color: withAlpha(chord.secondary, 0.94) },
                { pos: 1, color: withAlpha(chord.glow, 0.58) }
            ];
            planeB.edgeBias = 'hard';
            layers.push(planeB);

            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.accent,
                pts: [[rand(0.56, 0.78), 0], [1, 0], [1, rand(0.36, 0.68)], [rand(0.64, 0.84), rand(0.22, 0.54)]],
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else {
            // 2. Dominant asymmetric monumental plane (occupies ~35-55% of frame, vertical or diagonal feel)
            const primaryVertical = Math.random() < 0.6;
            const primaryCut = pick(['bezier', 'stepped', 'facet']);
            const hero = createSculptedCutoffLayer(paletteCtx, blendProfile, 1, [primaryCut]);
            hero.tiled = false;
            hero.vertical = primaryVertical;
            hero.flipSide = Math.random() < 0.5;
            hero.fillMode = 'solid';
            hero.solidColor = chord.primary;
            if (primaryCut === 'bezier') {
                hero.v0 = rand(0.28, 0.58);
                hero.v1 = rand(0.32, 0.68);
            } else if (primaryCut === 'stepped') {
                hero.stepCount = randInt(3, 5);
                hero.stepLevels = Array.from({ length: hero.stepCount }, (_, i) =>
                    clamp(0.28 + (i / Math.max(1, hero.stepCount - 1)) * 0.42 + rand(-0.04, 0.04), 0.18, 0.82)
                );
            }
            hero.edgeBias = 'hard';
            layers.push(hero);

            // 3. Counter-directional sweeping gradient lens or curve crossing the hero plane
            const lens = createSculptedCutoffLayer(paletteCtx, blendProfile, 2, [pick(['lens', 'bezier'])]);
            lens.tiled = false;
            lens.vertical = !primaryVertical;
            lens.fillMode = 'gradient';
            lens.gradType = 'linear';
            lens.gradAngle = (baseAngle + 90) % 360;
            lens.stops = [
                { pos: 0, color: withAlpha(chord.secondary, 0.94) },
                { pos: 1, color: withAlpha(chord.glow, 0.68) }
            ];
            lens.edgeBias = 'asymmetric';
            layers.push(lens);

            // 4. Crisp solid accent anchor in the opposing corner/zone
            const anchorCorner = pick([
                [[rand(0.58, 0.78), 0], [1, 0], [1, rand(0.38, 0.68)], [rand(0.64, 0.84), rand(0.24, 0.56)]],
                [[0, rand(0.56, 0.8)], [rand(0.28, 0.54), rand(0.36, 0.66)], [rand(0.2, 0.46), 1], [0, 1]]
            ]);
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.accent,
                pts: anchorCorner,
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        // Optional crisp sculpted secondary edge for higher complexity
        if (complexity >= 9) {
            const detail = createSculptedCutoffLayer(paletteCtx, blendProfile, 4, ['facet']);
            detail.tiled = false;
            detail.vertical = Math.random() < 0.5;
            detail.flipSide = Math.random() < 0.5;
            detail.fillMode = 'gradient';
            detail.gradType = 'linear';
            detail.gradAngle = (baseAngle + 180) % 360;
            detail.stops = [
                { pos: 0, color: withAlpha(chord.glow, 0.78) },
                { pos: 1, color: withAlpha(chord.secondary, 0.08) }
            ];
            detail.edgeBias = 'hard';
            layers.push(detail);
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'sculpted');
        return { ground: chord.ground, layers };
    }

    function buildSolidGradScene(paletteCtx, blendProfile, complexity) {
        // High-contrast crisp dialogue between a bright/deep saturated field, bold 100% opaque cut-paper planes,
        // and ONE luminous clean gradient overlap across 3 distinct compositional archetypes.
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const mainAngle = pick([0, 45, 90, 135, 180, 225, 270, 315]);
        const archetype = pick(['cut-paper-split', 'diagonal-wedge', 'concentric-portal']);

        // 1. Saturated, clean base gradient (never drains to flat mid-grey)
        layers.push(new GradientLayer({
            type: archetype === 'concentric-portal' ? 'radial' : (Math.random() < 0.75 ? 'linear' : 'radial'),
            angle: mainAngle,
            centerX: rand(0.25, 0.75), centerY: rand(0.25, 0.75), radiusScale: 1.0,
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 0.52, color: mixColor(chord.ground, chord.glow, 0.42) },
                { pos: 1, color: chord.primary }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        if (archetype === 'diagonal-wedge') {
            const flip = Math.random() < 0.5;
            const splitA = rand(0.26, 0.66);
            const splitB = clamp(splitA + rand(-0.34, 0.34), 0.14, 0.86);
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.secondary,
                pts: flip
                    ? [[splitA, 0], [1, 0], [1, 1], [splitB, 1]]
                    : [[0, 0], [splitA, 0], [splitB, 1], [0, 1]],
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            const wedge = createSculptedCutoffLayer(paletteCtx, 'solidgrad', 2, ['facet', 'stepped']);
            wedge.tiled = false;
            wedge.fillMode = 'gradient';
            wedge.gradType = 'linear';
            wedge.gradAngle = (mainAngle + 90) % 360;
            wedge.stops = [
                { pos: 0, color: chord.primary },
                { pos: 1, color: mixColor(chord.primary, chord.glow, 0.65) }
            ];
            wedge.blendMode = heroBlend(blendProfile, 2);
            wedge.edgeBias = 'hard';
            layers.push(wedge);

            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.accent,
                pts: flip
                    ? [[0, rand(0.46, 0.72)], [rand(0.32, 0.58), rand(0.28, 0.56)], [rand(0.2, 0.44), 1], [0, 1]]
                    : [[rand(0.44, 0.72), 0], [1, 0], [1, rand(0.38, 0.66)], [rand(0.58, 0.84), rand(0.22, 0.5)]],
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else if (archetype === 'concentric-portal') {
            const cx = pick([0.32, 0.5, 0.68]);
            const cy = pick([0.34, 0.5, 0.66]);
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'solid',
                color: chord.secondary,
                cx, cy,
                r: rand(0.42, 0.62),
                a0: 0, a1: Math.PI * 2,
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'gradient',
                color: chord.primary,
                gradType: 'linear', gradAngle: (mainAngle + 90) % 360,
                stops: [
                    { pos: 0, color: chord.primary },
                    { pos: 1, color: mixColor(chord.primary, chord.glow, 0.68) }
                ],
                cx: 1 - cx * 0.4, cy: 1 - cy * 0.4,
                r: rand(0.28, 0.46),
                a0: 0, a1: Math.PI * 2,
                blendMode: heroBlend(blendProfile, 2), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.accent,
                pts: [[0, rand(0.62, 0.82)], [rand(0.42, 0.72), rand(0.54, 0.76)], [rand(0.32, 0.62), 1], [0, 1]],
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else {
            // 2. Bold 100% opaque sculpted cut-paper plane (stepped, facet, or bezier)
            const cutFamily = pick(['stepped', 'facet', 'bezier']);
            const solidPlane = createSculptedCutoffLayer(paletteCtx, 'solidgrad', 1, [cutFamily]);
            solidPlane.tiled = false;
            solidPlane.fillMode = 'solid';
            solidPlane.solidColor = chord.secondary;
            solidPlane.blendMode = heroBlend(blendProfile, 1);
            solidPlane.edgeBias = 'hard';
            layers.push(solidPlane);

            // 3. Opaque or high-alpha adjacent-hue gradient wedge (avoids muddy complementary mud!)
            const veil = createSculptedCutoffLayer(paletteCtx, 'solidgrad', 2, [pick(['bezier', 'lens', 'facet'])]);
            veil.tiled = false;
            veil.vertical = !solidPlane.vertical;
            veil.fillMode = 'gradient';
            veil.gradType = 'linear';
            veil.gradAngle = (mainAngle + 90) % 360;
            veil.stops = [
                { pos: 0, color: chord.primary },
                { pos: 1, color: mixColor(chord.primary, chord.glow, 0.65) }
            ];
            veil.blendMode = heroBlend(blendProfile, 2);
            veil.edgeBias = 'hard';
            layers.push(veil);

            // 4. Crisp solid accent anchor cutting across an edge (no pasted-on zip!)
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.accent,
                pts: Math.random() < 0.5
                    ? [[0, rand(0.55, 0.82)], [rand(0.32, 0.62), rand(0.34, 0.64)], [rand(0.2, 0.5), 1], [0, 1]]
                    : [[rand(0.48, 0.78), 0], [1, 0], [1, rand(0.35, 0.68)], [rand(0.56, 0.84), rand(0.24, 0.54)]],
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        if (complexity >= 10) {
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'solid',
                color: chord.glow,
                cx: pick([0, 1]), cy: pick([0, 1]),
                r: rand(0.22, 0.38),
                a0: 0, a1: Math.PI * 2,
                blendMode: heroBlend(blendProfile, 4), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'solidgrad');
        return { ground: chord.ground, layers };
    }

    function buildPrismScene(paletteCtx, blendProfile, complexity) {
        // Architectural refracted light installation across 3 distinct compositional archetypes:
        // off-axis conic sweeps, crisp diagonal light shafts, and radial chromatic apertures.
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const baseAngle = randInt(0, 360);
        const archetype = pick(['offaxis-conic', 'diagonal-shaft', 'radial-aperture']);
        // Anchor conic origins outside the viewport so the light feels monumental & seamless
        const offX = pick([-0.22, 1.22]);
        const offY = pick([-0.18, 1.18]);

        // 1. Deep/rich full-bleed primary refraction field
        layers.push(new GradientLayer({
            type: archetype === 'radial-aperture' ? 'radial' : 'conic',
            angle: baseAngle,
            centerX: archetype === 'radial-aperture' ? pick([0.32, 0.5, 0.68]) : offX,
            centerY: archetype === 'radial-aperture' ? pick([0.32, 0.5, 0.68]) : offY,
            radiusScale: 1.08,
            stops: [
                { pos: 0, color: chord.primary },
                { pos: 0.28, color: chord.secondary },
                { pos: 0.56, color: chord.glow },
                { pos: 0.82, color: chord.accent },
                { pos: 1, color: chord.primary }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        if (archetype === 'diagonal-shaft') {
            // Two crossing diagonal chromatic light beams
            const s1 = rand(0.16, 0.52);
            const s2 = clamp(s1 + rand(0.16, 0.34), 0.34, 0.88);
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'gradient',
                color: chord.secondary,
                gradType: 'linear', gradAngle: (baseAngle + 80) % 360,
                stops: [
                    { pos: 0, color: withAlpha(chord.accent, 0.9) },
                    { pos: 0.5, color: withAlpha(chord.glow, 0.62) },
                    { pos: 1, color: withAlpha(chord.secondary, 0.88) }
                ],
                pts: [[s1, 0], [s2, 0], [clamp(s2 + 0.16, 0.4, 1), 1], [clamp(s1 + 0.12, 0.18, 0.86), 1]],
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'gradient',
                color: chord.primary,
                gradType: 'linear', gradAngle: (baseAngle + 160) % 360,
                stops: [
                    { pos: 0, color: withAlpha(chord.primary, 0.86) },
                    { pos: 1, color: withAlpha(chord.accent, 0.24) }
                ],
                pts: [[0, rand(0.18, 0.46)], [1, rand(0.08, 0.38)], [1, rand(0.54, 0.84)], [0, rand(0.62, 0.92)]],
                blendMode: heroBlend(blendProfile, 2), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else if (archetype === 'radial-aperture') {
            // Sweeping cropped lens + crisp corner conic refraction
            const lens = createSculptedCutoffLayer(paletteCtx, blendProfile, 1, ['lens']);
            lens.tiled = false;
            lens.vertical = Math.random() < 0.5;
            lens.fillMode = 'gradient';
            lens.gradType = 'linear';
            lens.gradAngle = (baseAngle + 65) % 360;
            lens.stops = [
                { pos: 0, color: withAlpha(chord.secondary, 0.88) },
                { pos: 1, color: withAlpha(chord.glow, 0.42) }
            ];
            lens.blendMode = heroBlend(blendProfile, 1);
            lens.edgeBias = 'hard';
            layers.push(lens);

            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'gradient',
                color: chord.accent,
                gradType: 'linear', gradAngle: (baseAngle + 135) % 360,
                stops: [
                    { pos: 0, color: withAlpha(chord.accent, 0.92) },
                    { pos: 1, color: withAlpha(chord.primary, 0.56) }
                ],
                cx: pick([0, 1]), cy: pick([0, 1]), r: rand(0.45, 0.72),
                a0: 0, a1: Math.PI * 2,
                blendMode: heroBlend(blendProfile, 2), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else {
            // 2. Opposing diagonal linear refraction slab (clean chromatic slice, no grey screen wash!)
            const slabA = rand(0.22, 0.62);
            const slabB = clamp(slabA + rand(0.18, 0.42), 0.4, 0.94);
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'gradient',
                color: chord.secondary,
                gradType: 'linear', gradAngle: (baseAngle + 110) % 360,
                stops: [
                    { pos: 0, color: withAlpha(chord.accent, 0.92) },
                    { pos: 0.55, color: withAlpha(chord.primary, 0.68) },
                    { pos: 1, color: withAlpha(chord.secondary, 0.92) }
                ],
                pts: [[slabA, 0], [slabB, 0], [clamp(slabB - 0.18, 0.15, 0.95), 1], [clamp(slabA - 0.24, 0, 0.78), 1]],
                blendMode: heroBlend(blendProfile, 1, blendProfile === 'luminous' ? 'soft-light' : 'source-over'),
                edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        // 3. Sharp refracted glass facet(s) with crisp hard edges
        const facetCount = complexity >= 9 ? 2 : 1;
        for (let i = 0; i < facetCount; i++) {
            const f = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, ['facet', 'lens']);
            f.tiled = false;
            f.vertical = i % 2 === 0;
            f.fillMode = 'gradient';
            f.gradType = 'linear';
            f.gradAngle = (baseAngle + 55 + i * 115) % 360;
            f.stops = [
                { pos: 0, color: withAlpha(i === 0 ? chord.glow : chord.accent, 0.88) },
                { pos: 1, color: withAlpha(chord.primary, 0.18) }
            ];
            f.blendMode = heroBlend(blendProfile, i + 2);
            f.edgeBias = 'hard';
            layers.push(f);
        }

        // 4. Crisp solid chromatic wedge anchoring one edge for real depth contrast
        layers.push(new AbExLayer({
            kind: 'fold',
            fillMode: 'solid',
            color: chord.accent,
            pts: Math.random() < 0.5
                ? [[0, 0], [rand(0.2, 0.36), 0], [0, rand(0.36, 0.62)]]
                : [[1, 1], [rand(0.64, 0.82), 1], [1, rand(0.38, 0.66)]],
            blendMode: heroBlend(blendProfile, 4), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
        }));

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'prism');
        return { ground: chord.ground, layers };
    }

    function buildFlowScene(paletteCtx, blendProfile, complexity) {
        // Full-bleed atmospheric color flow across horizontal, vertical, and crossed archetypes
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const flowArchetype = pick(['horizontal', 'vertical', 'crossed']);
        const flowAngle = flowArchetype === 'vertical'
            ? pick([75, 90, 105, 255, 270, 285])
            : pick([20, 45, 70, 110, 135, 160]);
        const count = clamp(Math.round(complexity * 0.45), 3, 5);

        // 1. Full-bleed luminous sky/field gradient
        layers.push(new GradientLayer({
            type: 'linear',
            angle: flowAngle,
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 0.55, color: withAlpha(chord.glow, 0.65) },
                { pos: 1, color: withAlpha(chord.primary, 0.85) }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
        }));

        // 2. Flowing full-bleed curved horizons, curtains, or crossed currents
        const cols = [chord.primary, chord.secondary, chord.glow, chord.accent];
        for (let i = 0; i < count; i++) {
            const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 1, ['bezier', 'lens', 'wave']);
            layer.tiled = false;
            layer.vertical = flowArchetype === 'vertical'
                ? true
                : (flowArchetype === 'crossed' ? i % 2 === 1 : false);
            layer.fillMode = 'gradient';
            layer.gradType = i % 2 === 0 ? 'linear' : 'radial';
            layer.gradAngle = (flowAngle + i * 35) % 360;
            layer.stops = [
                { pos: 0, color: withAlpha(cols[i % cols.length], rand(0.58, 0.82)) },
                { pos: 0.7, color: withAlpha(cols[(i + 1) % cols.length], rand(0.28, 0.55)) },
                { pos: 1, color: 'rgba(0,0,0,0)' }
            ];
            layer.blendMode = heroBlend(blendProfile, i + 1);
            layer.edgeBias = 'soft';
            layer.softFlag = true;
            layers.push(layer);
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'flow');
        return { ground: chord.ground, layers };
    }

    function buildGeometricScene(paletteCtx, blendProfile, complexity) {
        // Crisp architectural geometry across 3 distinct archetypes: zero wallpaper tiling, zero wrap seams!
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const archetype = pick(['orthogonal-strata', 'diagonal-chevron', 'interlocking-blocks']);
        const vertical = Math.random() < 0.5;
        const count = clamp(Math.round(complexity * 0.5), 3, 6);

        layers.push(new GradientLayer({
            type: 'linear',
            angle: vertical ? 90 : 0,
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 1, color: withAlpha(chord.primary, 0.25) }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        const cols = [chord.primary, chord.secondary, chord.accent, chord.glow];
        if (archetype === 'diagonal-chevron') {
            for (let i = 0; i < Math.min(count, 4); i++) {
                const start = i * rand(0.16, 0.24);
                const span = rand(0.18, 0.34);
                const skew = i % 2 === 0 ? rand(0.16, 0.3) : -rand(0.16, 0.3);
                layers.push(new AbExLayer({
                    kind: 'fold',
                    fillMode: i % 2 === 0 ? 'solid' : 'gradient',
                    color: cols[i % cols.length],
                    gradType: 'linear', gradAngle: pick([45, 135, 225, 315]),
                    stops: [
                        { pos: 0, color: cols[i % cols.length] },
                        { pos: 1, color: withAlpha(cols[(i + 1) % cols.length], 0.85) }
                    ],
                    pts: [
                        [clamp(start, 0, 0.88), 0],
                        [clamp(start + span, 0.14, 1), 0],
                        [clamp(start + span + skew, 0.14, 1), 1],
                        [clamp(start + skew, 0, 0.88), 1]
                    ],
                    blendMode: heroBlend(blendProfile, i + 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
                }));
            }
        } else if (archetype === 'interlocking-blocks') {
            const splitX = pick([0.382, 0.5, 0.618]);
            const splitY = pick([0.382, 0.5, 0.618]);
            const blocks = [
                { x: 0, y: 0, w: splitX, h: splitY },
                { x: splitX, y: 0, w: 1 - splitX, h: 1 - splitY * 0.4 },
                { x: 0, y: splitY, w: splitX + rand(0.08, 0.18), h: 1 - splitY }
            ];
            for (let i = 0; i < blocks.length; i++) {
                const b = blocks[i];
                layers.push(new AbExLayer({
                    kind: 'conduit',
                    fillMode: i === 1 ? 'gradient' : 'solid',
                    color: cols[i % cols.length],
                    gradType: 'linear', gradAngle: vertical ? 90 : 0,
                    stops: [
                        { pos: 0, color: cols[i % cols.length] },
                        { pos: 1, color: withAlpha(cols[(i + 1) % cols.length], 0.85) }
                    ],
                    x: b.x, y: b.y, w: b.w, h: b.h,
                    skew: 0, tilt: 0,
                    blendMode: heroBlend(blendProfile, i + 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
                }));
            }
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'solid',
                color: chord.accent,
                cx: pick([0, 1]), cy: pick([0, 1]), r: rand(0.28, 0.48),
                a0: 0, a1: Math.PI * 2,
                blendMode: heroBlend(blendProfile, 4), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else {
            for (let i = 0; i < count; i++) {
                const cut = pick(['stepped', 'facet', 'scallop']);
                const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 1, [cut]);
                layer.tiled = false;
                layer.vertical = i % 2 === 0 ? vertical : !vertical;
                layer.fillMode = i % 2 === 0 ? 'solid' : 'gradient';
                layer.solidColor = cols[i % cols.length];
                layer.gradType = 'linear';
                layer.gradAngle = pick([0, 45, 90, 135, 180, 270]);
                layer.stops = [
                    { pos: 0, color: cols[i % cols.length] },
                    { pos: 1, color: withAlpha(cols[(i + 1) % cols.length], 0.85) }
                ];
                layer.blendMode = heroBlend(blendProfile, i + 1);
                layer.edgeBias = 'hard';
                layers.push(layer);
            }
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'geometric');
        return { ground: chord.ground, layers };
    }

    function buildMixedScene(paletteCtx, blendProfile, complexity) {
        // Curated multimedia gallery collage across 3 distinct compositional archetypes
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const archetype = pick(['gallery-split', 'diagonal-collage', 'radial-focus']);

        // 1. Atmospheric base wash
        layers.push(new GradientLayer({
            type: archetype === 'radial-focus' ? 'radial' : (Math.random() < 0.6 ? 'linear' : 'radial'),
            angle: pick([0, 45, 90, 135, 180, 270]),
            centerX: archetype === 'radial-focus' ? pick([0.34, 0.5, 0.66]) : 0.5,
            centerY: archetype === 'radial-focus' ? pick([0.34, 0.5, 0.66]) : 0.5,
            radiusScale: 1.0,
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 1, color: withAlpha(chord.primary, 0.55) }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        if (archetype === 'diagonal-collage') {
            const flip = Math.random() < 0.5;
            const splitA = rand(0.24, 0.68);
            const splitB = clamp(splitA + rand(-0.32, 0.32), 0.14, 0.86);
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.secondary,
                pts: flip
                    ? [[splitA, 0], [1, 0], [1, 1], [splitB, 1]]
                    : [[0, 0], [splitA, 0], [splitB, 1], [0, 1]],
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
            layers.push(new AbExLayer({
                kind: 'tension',
                vertical: Math.random() < 0.5, flipSide: Math.random() < 0.5,
                v0: rand(0.22, 0.78), v1: rand(0.22, 0.78),
                fadeSpan: rand(0.36, 0.66),
                color: withAlpha(chord.primary, 0.84),
                midColor: withAlpha(chord.glow, 0.38),
                blendMode: heroBlend(blendProfile, 2), edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
            }));
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'solid',
                color: chord.accent,
                cx: flip ? 0 : 1, cy: pick([0, 1]), r: rand(0.28, 0.48),
                a0: 0, a1: Math.PI * 2,
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else if (archetype === 'radial-focus') {
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'gradient',
                color: chord.secondary,
                gradType: 'radial',
                stops: [
                    { pos: 0, color: withAlpha(chord.secondary, 0.92) },
                    { pos: 1, color: withAlpha(chord.glow, 0.38) }
                ],
                cx: pick([0.32, 0.5, 0.68]), cy: pick([0.32, 0.5, 0.68]), r: rand(0.36, 0.58),
                a0: 0, a1: Math.PI * 2,
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
            }));
            const sculpted = createSculptedCutoffLayer(paletteCtx, blendProfile, 2, ['stepped', 'facet']);
            sculpted.tiled = false;
            sculpted.fillMode = 'solid';
            sculpted.solidColor = chord.primary;
            sculpted.blendMode = heroBlend(blendProfile, 2);
            sculpted.edgeBias = 'hard';
            layers.push(sculpted);
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.accent,
                pts: [[rand(0.56, 0.8), 0], [1, 0], [1, rand(0.36, 0.66)], [rand(0.64, 0.86), rand(0.24, 0.54)]],
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else {
            // 2. Sculpted gradient plane
            const sculpted = createSculptedCutoffLayer(paletteCtx, blendProfile, 1, ['bezier', 'wave', 'stepped', 'lens']);
            sculpted.tiled = false;
            sculpted.fillMode = 'gradient';
            sculpted.gradType = 'linear';
            sculpted.stops = [
                { pos: 0, color: withAlpha(chord.secondary, 0.9) },
                { pos: 1, color: withAlpha(chord.glow, 0.55) }
            ];
            sculpted.blendMode = heroBlend(blendProfile, 1);
            layers.push(sculpted);

            // 3. Soft-edge atmospheric tension veil
            layers.push(new AbExLayer({
                kind: 'tension',
                vertical: Math.random() < 0.5, flipSide: Math.random() < 0.5,
                v0: rand(0.22, 0.78), v1: rand(0.22, 0.78),
                fadeSpan: rand(0.4, 0.7),
                color: withAlpha(chord.primary, 0.82),
                midColor: withAlpha(chord.glow, 0.35),
                blendMode: heroBlend(blendProfile, 2), edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
            }));

            // 4. Crisp hard-edge solid counter-plane + punctuation zip
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.accent,
                pts: Math.random() < 0.5
                    ? [[rand(0.5, 0.8), 0], [1, 0], [1, rand(0.4, 0.8)], [rand(0.6, 0.85), rand(0.3, 0.7)]]
                    : [[0, rand(0.5, 0.8)], [rand(0.3, 0.65), rand(0.35, 0.7)], [rand(0.2, 0.5), 1], [0, 1]],
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        if (complexity >= 7) {
            layers.push(new AbExLayer({
                kind: 'zip',
                vertical: Math.random() < 0.7,
                pos: pick([0.382, 0.618]),
                thickness: rand(0.012, 0.03),
                color: chord.ground,
                softEdgeColor: withAlpha(chord.ground, 0),
                blendMode: heroBlend(blendProfile, 4), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'mixed');
        return { ground: chord.ground, layers };
    }

    // ---------- Silicon Dreams Scene Builder (True Flat 2D Phosphor & Broadcast Color Fields) ----------

    function buildSiliconDreamsScene(paletteCtx, blendProfile, complexity) {
        // Pure flat 2D composition channeling 1980s CRT / broadcast graphics strictly through
        // electric phosphor color chords, stark flat diagonal wedges, asymmetric stepped planes,
        // and clean cropped arcs/lenses — ZERO rolling sine hills, ZERO pasted-on automatic zips, ZERO 3D shading!
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const isDark = luminance(chord.ground) < 0.45;
        const archetype = pick(['broadcast-diagonal', 'crt-lenses', 'phosphor-blocks']);

        // 1. Deep/stark full-bleed phosphor field gradient
        layers.push(new GradientLayer({
            type: archetype === 'crt-lenses' ? 'radial' : 'linear',
            angle: pick([15, 45, 75, 135, 195, 225, 315]),
            centerX: pick([0.22, 0.78]),
            centerY: pick([0.22, 0.78]),
            radiusScale: 1.12,
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 0.62, color: mixColor(chord.ground, chord.primary, isDark ? 0.48 : 0.34) },
                { pos: 1, color: chord.primary }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        if (archetype === 'broadcast-diagonal') {
            // Sharp asymmetric broadcast diagonal bands & crisp opposing wedges (no automatic zip!)
            const flip = Math.random() < 0.5;
            const splitA = rand(0.26, 0.68);
            const splitB = clamp(splitA + rand(-0.34, 0.34), 0.14, 0.86);

            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.secondary,
                pts: flip
                    ? [[splitA, 0], [1, 0], [1, 1], [splitB, 1]]
                    : [[0, 0], [splitA, 0], [splitB, 1], [0, 1]],
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            // High-contrast hard-to-soft phosphor band crossing diagonally across the seam
            layers.push(new AbExLayer({
                kind: 'tension',
                vertical: Math.random() < 0.5,
                flipSide: Math.random() < 0.5,
                v0: rand(0.22, 0.78),
                v1: rand(0.22, 0.78),
                fadeSpan: rand(0.32, 0.56),
                color: withAlpha(chord.accent, 0.88),
                midColor: withAlpha(chord.glow, 0.42),
                blendMode: heroBlend(blendProfile, 2),
                edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
            }));

            // Crisp opposing solid geometric cut anchoring the opposite edge
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.glow,
                pts: Math.random() < 0.5
                    ? [[0, rand(0.58, 0.82)], [rand(0.3, 0.56), rand(0.34, 0.62)], [rand(0.2, 0.48), 1], [0, 1]]
                    : [[rand(0.46, 0.76), 0], [1, 0], [1, rand(0.32, 0.64)], [rand(0.56, 0.82), rand(0.22, 0.5)]],
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else if (archetype === 'phosphor-blocks') {
            // Flat 2D stepped CRT signal terraces + cropped quarter-arc + bold solid color plane
            const step = createSculptedCutoffLayer(paletteCtx, 'normal', 1, ['stepped']);
            step.tiled = false;
            step.vertical = Math.random() < 0.5;
            step.fillMode = 'solid';
            step.solidColor = chord.secondary;
            step.stepCount = randInt(3, 5);
            step.stepLevels = Array.from({ length: step.stepCount }, (_, i) =>
                clamp(0.24 + (i / Math.max(1, step.stepCount - 1)) * 0.48 + rand(-0.04, 0.04), 0.16, 0.82)
            );
            step.blendMode = heroBlend(blendProfile, 1);
            step.edgeBias = 'hard';
            layers.push(step);

            const lens = createSculptedCutoffLayer(paletteCtx, 'normal', 2, ['lens', 'facet']);
            lens.tiled = false;
            lens.vertical = !step.vertical;
            lens.fillMode = 'gradient';
            lens.gradType = 'linear';
            lens.gradAngle = pick([0, 45, 90, 135, 180]);
            lens.stops = [
                { pos: 0, color: chord.accent },
                { pos: 1, color: withAlpha(chord.glow, 0.55) }
            ];
            lens.blendMode = heroBlend(blendProfile, 2);
            lens.edgeBias = 'hard';
            layers.push(lens);

            const cx = pick([0, 1]);
            const cy = pick([0, 1]);
            const a0 = cx === 0 ? (cy === 0 ? 0 : -Math.PI / 2) : (cy === 0 ? Math.PI / 2 : Math.PI);
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'solid',
                color: isDark ? chord.glow : chord.accent,
                cx, cy, r: rand(0.28, 0.46),
                a0, a1: a0 + Math.PI / 2,
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else {
            // Flat 2D intersecting sculpted lenses & opposing crisp quarter-field arc (zero automatic zip!)
            const cols = [chord.secondary, chord.accent, chord.glow];
            for (let i = 0; i < 2; i++) {
                const lens = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 1, ['lens']);
                lens.tiled = false;
                lens.vertical = i === 1;
                lens.fillMode = i === 0 ? 'gradient' : 'solid';
                lens.solidColor = cols[i];
                lens.gradType = 'linear';
                lens.gradAngle = pick([0, 45, 90, 135]);
                lens.stops = [
                    { pos: 0, color: withAlpha(cols[i], 0.96) },
                    { pos: 1, color: withAlpha(cols[(i + 1) % cols.length], 0.58) }
                ];
                lens.blendMode = heroBlend(blendProfile, i + 1);
                lens.edgeBias = i === 0 ? 'hard' : 'asymmetric';
                layers.push(lens);
            }

            const cornerX = pick([0, 1]);
            const cornerY = pick([0, 1]);
            const startA = cornerX === 0
                ? (cornerY === 0 ? 0 : -Math.PI / 2)
                : (cornerY === 0 ? Math.PI / 2 : Math.PI);
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'solid',
                color: chord.accent,
                cx: cornerX, cy: cornerY,
                r: rand(0.32, 0.54),
                a0: startA, a1: startA + Math.PI / 2,
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            if (complexity >= 9) {
                layers.push(new AbExLayer({
                    kind: 'fold',
                    fillMode: 'solid',
                    color: chord.glow,
                    pts: cornerX === 0
                        ? [[1, 0], [rand(0.68, 0.84), 0], [1, rand(0.28, 0.52)]]
                        : [[0, 0], [rand(0.16, 0.32), 0], [0, rand(0.28, 0.52)]],
                    blendMode: heroBlend(blendProfile, 4), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
                }));
            }
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'silicon');
        return { ground: chord.ground, layers };
    }

    // ---------- Global Village Coffeehouse Scene Builder (Flat 2D Organic Print & Wash Fields) ----------

    function buildCoffeehouseScene(paletteCtx, blendProfile, complexity) {
        // Pure flat 2D woodblock/risograph composition inspired by 1990s Global Village Coffeehouse
        // (warm espresso, terracotta, mustard, sage, kraft parchment) — balanced asymmetric planes,
        // ZERO giant awning curtains swallowing 70% of the canvas, ZERO clipart icons or 3D shading.
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const archetype = pick(['kraft-collage', 'terracotta-arches', 'espresso-strata']);

        // 1. Warm paper / espresso base gradient
        layers.push(new GradientLayer({
            type: 'linear',
            angle: pick([0, 35, 90, 145, 180, 215]),
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 0.6, color: mixColor(chord.ground, chord.glow, 0.36) },
                { pos: 1, color: mixColor(chord.ground, chord.primary, 0.24) }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        if (archetype === 'terracotta-arches') {
            // Bounded vertical/horizontal woodblock arches that leave generous counter-space (NEVER swallow 70%!)
            const leftBand = createSculptedCutoffLayer(paletteCtx, 'normal', 1, ['scallop']);
            leftBand.tiled = false;
            leftBand.vertical = true;
            leftBand.flipSide = false;
            leftBand.fillMode = 'solid';
            leftBand.solidColor = chord.primary;
            leftBand.cutPos = rand(0.28, 0.44);
            leftBand.amp = rand(0.05, 0.1);
            leftBand.scallops = randInt(3, 5);
            leftBand.blendMode = heroBlend(blendProfile, 1);
            leftBand.edgeBias = 'hard';
            layers.push(leftBand);

            const sweep = createSculptedCutoffLayer(paletteCtx, blendProfile, 2, ['bezier', 'lens']);
            sweep.tiled = false;
            sweep.vertical = false;
            sweep.fillMode = 'gradient';
            sweep.gradType = 'linear';
            sweep.gradAngle = pick([0, 45, 135]);
            sweep.stops = [
                { pos: 0, color: withAlpha(chord.secondary, 0.92) },
                { pos: 1, color: withAlpha(chord.glow, 0.56) }
            ];
            sweep.cutPos = rand(0.45, 0.68);
            sweep.v0 = rand(0.42, 0.72);
            sweep.v1 = rand(0.28, 0.62);
            sweep.blendMode = heroBlend(blendProfile, 2);
            sweep.edgeBias = 'asymmetric';
            layers.push(sweep);

            // Crisp opposing corner arc for balanced printmaking rhythm
            const cx = 1;
            const cy = pick([0, 1]);
            const a0 = cy === 0 ? Math.PI / 2 : Math.PI;
            layers.push(new AbExLayer({
                kind: 'quartercut',
                fillMode: 'solid',
                color: chord.accent,
                cx, cy, r: rand(0.28, 0.44),
                a0, a1: a0 + Math.PI / 2,
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else if (archetype === 'kraft-collage') {
            // Bold asymmetric woodblock/risograph cut planes — strong diagonal clamp + translucent counter-wash
            const splitA = rand(0.24, 0.46);
            const splitB = clamp(splitA + rand(-0.18, 0.28), 0.14, 0.58);
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.primary,
                pts: [[0, 0], [splitA, 0], [splitB, 1], [0, 1]],
                blendMode: heroBlend(blendProfile, 1), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            const band = createSculptedCutoffLayer(paletteCtx, blendProfile, 1, [pick(['stepped', 'facet', 'lens'])]);
            band.tiled = false;
            band.vertical = Math.random() < 0.5;
            band.fillMode = 'gradient';
            band.gradType = 'linear';
            band.gradAngle = randInt(0, 360);
            band.stops = [
                { pos: 0, color: withAlpha(chord.secondary, 0.94) },
                { pos: 1, color: withAlpha(chord.glow, 0.58) }
            ];
            band.blendMode = heroBlend(blendProfile, 2);
            band.edgeBias = 'hard';
            layers.push(band);

            layers.push(new AbExLayer({
                kind: 'tension',
                vertical: Math.random() < 0.5,
                flipSide: Math.random() < 0.5,
                v0: rand(0.28, 0.76),
                v1: rand(0.22, 0.72),
                fadeSpan: rand(0.32, 0.54),
                color: withAlpha(chord.accent, 0.86),
                midColor: withAlpha(chord.primary, 0.32),
                blendMode: heroBlend(blendProfile, 3, 'multiply'),
                edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
            }));
        } else {
            // Intersecting stepped/faceted espresso & ochre strata (NO boring uniform stripes!)
            const bandA = createSculptedCutoffLayer(paletteCtx, 'normal', 1, ['stepped']);
            bandA.tiled = false;
            bandA.vertical = false;
            bandA.flipSide = true;
            bandA.fillMode = 'solid';
            bandA.solidColor = chord.primary;
            bandA.stepCount = randInt(3, 5);
            bandA.stepLevels = Array.from({ length: bandA.stepCount }, (_, i) =>
                clamp(0.48 + (i / Math.max(1, bandA.stepCount - 1)) * 0.34 + rand(-0.04, 0.04), 0.38, 0.88)
            );
            bandA.blendMode = heroBlend(blendProfile, 1);
            bandA.edgeBias = 'hard';
            layers.push(bandA);

            const counter = createSculptedCutoffLayer(paletteCtx, blendProfile, 2, ['bezier', 'facet']);
            counter.tiled = false;
            counter.vertical = true;
            counter.flipSide = false;
            counter.fillMode = 'gradient';
            counter.gradType = 'linear';
            counter.gradAngle = 135;
            counter.stops = [
                { pos: 0, color: withAlpha(chord.secondary, 0.92) },
                { pos: 1, color: withAlpha(chord.glow, 0.42) }
            ];
            counter.v0 = rand(0.24, 0.48);
            counter.v1 = rand(0.34, 0.62);
            counter.blendMode = heroBlend(blendProfile, 2);
            counter.edgeBias = 'asymmetric';
            layers.push(counter);

            // Asymmetric espresso/terracotta accent slab anchored top-right
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.accent,
                pts: [[rand(0.58, 0.78), 0], [1, 0], [1, rand(0.34, 0.62)], [rand(0.68, 0.86), rand(0.2, 0.48)]],
                blendMode: heroBlend(blendProfile, 3), edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'coffeehouse');
        return { ground: chord.ground, layers };
    }

    function buildMemphisScene(paletteCtx, blendProfile, complexity) {
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const isDark = luminance(chord.ground) < 0.18;
        const inkColor = isDark ? '#faf3e0' : '#18181b';
        const creamColor = isDark ? '#18181b' : '#faf3e0';
        const memphisChord = [chord.primary, chord.secondary, chord.accent, chord.glow];
        const baseBlend = blendProfile === 'normal' || blendProfile === 'solidgrad'
            ? 'source-over'
            : pickBlendMode(blendProfile, 1);

        const makeGraphicPattern = (idx) => {
            const useCheckers = idx === 0 ? Math.random() < 0.5 : Math.random() < 0.45;
            const useInk = Math.random() < 0.65;
            const patColor = useInk
                ? withAlpha(Math.random() < 0.8 ? inkColor : creamColor, rand(0.62, 0.94))
                : withAlpha(memphisChord[idx % memphisChord.length], rand(0.55, 0.88));
            const sz = idx === 0 ? rand(4, 13) : rand(11, 24);
            if (useCheckers) {
                return new GradientLayer({
                    type: 'checkers',
                    checkerVariant: Math.random() < 0.45 ? 'diagonal' : 'square',
                    color1: patColor,
                    color2: 'rgba(0,0,0,0)',
                    squareTile: true,
                    fullHeight: false,
                    measureX: sz,
                    measureY: sz,
                    alignX: rand(0, 1),
                    alignY: rand(0, 1),
                    blendMode: heroBlend(blendProfile, idx),
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.007, 0.007),
                    vy: rand(-0.005, 0.005)
                });
            }
            const stripeAngle = pick([0, 25, 45, 65, 90, 115, 135, 155, randInt(10, 80)]);
            const duty = rand(0.22, 0.48);
            return new GradientLayer({
                type: 'stripes',
                angle: stripeAngle,
                squareTile: true,
                fullHeight: false,
                measureX: sz,
                measureY: sz,
                alignX: 0,
                alignY: 0,
                stops: [
                    { pos: 0, color: patColor },
                    { pos: duty, color: patColor },
                    { pos: duty + 0.001, color: 'rgba(0,0,0,0)' },
                    { pos: 1, color: 'rgba(0,0,0,0)' }
                ],
                blendMode: heroBlend(blendProfile, idx),
                edgeBias: 'hard',
                softFlag: false,
                vx: rand(-0.008, 0.008),
                vy: rand(-0.006, 0.006)
            });
        };

        // 1. 2–4 bold asymmetric geometric AbExLayer planes spanning the full frame
        const planeCount = complexity >= 12 ? 4 : (complexity >= 8 ? 3 : 2);
        for (let i = 0; i < planeCount; i++) {
            const kind = pick(['fold', 'quartercut', 'conduit']);
            const baseCol = memphisChord[i % memphisChord.length];
            const nextCol = memphisChord[(i + 2) % memphisChord.length];
            const useGrad = i % 2 === 1 || Math.random() < 0.45;
            const fillMode = useGrad ? 'gradient' : 'solid';
            const gradType = Math.random() < 0.78 ? 'linear' : 'radial';
            const gradAngle = randInt(0, 360);
            const stops = Math.random() < 0.6
                ? [
                    { pos: 0, color: withAlpha(baseCol, rand(0.62, 0.94)) },
                    { pos: rand(0.38, 0.66), color: withAlpha(nextCol, rand(0.42, 0.78)) },
                    { pos: 1, color: 'rgba(0,0,0,0)' }
                ]
                : [
                    { pos: 0, color: withAlpha(baseCol, rand(0.6, 0.92)) },
                    { pos: 1, color: Math.random() < 0.5 ? 'rgba(0,0,0,0)' : withAlpha(nextCol, rand(0.45, 0.8)) }
                ];
            const color = withAlpha(baseCol, rand(0.6, 0.94));
            const blendMode = i === 0 ? 'source-over' : (Math.random() < 0.75 ? 'source-over' : baseBlend);
            const fillProps = { fillMode, color, gradType, gradAngle, gradRadius: rand(0.5, 0.95), stops };

            if (kind === 'fold') {
                // Dramatic diagonal slashes spanning the entire frame
                const slashStyle = Math.random();
                let pts;
                if (slashStyle < 0.4) {
                    const a = rand(-0.12, 0.48);
                    const b = rand(0.52, 1.12);
                    pts = [[a, -0.08], [a + rand(0.24, 0.58), -0.08], [b, 1.08], [b - rand(0.24, 0.58), 1.08]];
                } else if (slashStyle < 0.75) {
                    const splitA = rand(0.08, 0.68);
                    const splitB = clamp(splitA + rand(-0.42, 0.46), -0.08, 1.08);
                    pts = Math.random() < 0.5
                        ? [[-0.06, -0.06], [splitA, -0.06], [splitB, 1.06], [-0.06, 1.06]]
                        : [[splitA, -0.06], [1.06, -0.06], [1.06, rand(0.32, 0.96)], [splitB, rand(0.18, 0.88)]];
                } else {
                    pts = [
                        [-0.08, rand(0.05, 0.55)],
                        [1.08, rand(-0.08, 0.48)],
                        [1.08, rand(0.48, 1.08)],
                        [-0.08, rand(0.58, 1.08)]
                    ];
                }
                layers.push(new AbExLayer(Object.assign(fillProps, {
                    kind: 'fold',
                    pts,
                    blendMode,
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.004, 0.004),
                    vy: rand(-0.003, 0.003)
                })));
            } else if (kind === 'quartercut') {
                // Oversized asymmetric arcs
                const corner = pick([[0, 0, 0], [1, 0, Math.PI / 2], [1, 1, Math.PI], [0, 1, Math.PI * 1.5], [rand(0.1, 0.9), rand(0.1, 0.9), rand(0, Math.PI * 2)]]);
                layers.push(new AbExLayer(Object.assign(fillProps, {
                    kind: 'quartercut',
                    cx: corner[0],
                    cy: corner[1],
                    r: rand(0.22, 0.78),
                    a0: corner[2],
                    a1: corner[2] + pick([Math.PI / 2, Math.PI * 0.75, Math.PI]),
                    blendMode,
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.002, 0.002),
                    vy: rand(-0.002, 0.002)
                })));
            } else {
                // Off-kilter skewed conduits
                const isHoriz = Math.random() < 0.5;
                layers.push(new AbExLayer(Object.assign(fillProps, {
                    kind: 'conduit',
                    x: isHoriz ? rand(-0.14, 0.25) : rand(0.06, 0.76),
                    y: isHoriz ? rand(0.06, 0.76) : rand(-0.14, 0.25),
                    w: isHoriz ? rand(0.62, 1.24) : rand(0.12, 0.34),
                    h: isHoriz ? rand(0.12, 0.34) : rand(0.62, 1.24),
                    skew: rand(-0.32, 0.32),
                    tilt: rand(-0.28, 0.28),
                    blendMode,
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.004, 0.004),
                    vy: rand(-0.004, 0.004)
                })));
            }
        }

        // Interleave first bold graphic pattern early when rendering 2 patterns
        const patternCount = complexity >= 12 ? 2 : 1;
        if (patternCount >= 2) {
            layers.push(makeGraphicPattern(0));
        }

        // 2. 2–3 playful SculptedGradientLayer ribbons (stepped ziggurats, scallops, waves)
        const ribbonCount = complexity >= 11 ? 3 : 2;
        for (let i = 0; i < ribbonCount; i++) {
            const cutoff = pick(['stepped', 'stepped', 'scallop', 'wave']);
            const ribbon = createSculptedCutoffLayer(paletteCtx, blendProfile, layers.length, [cutoff]);
            const colA = memphisChord[(i + 2) % memphisChord.length];
            const colB = memphisChord[(i + 3) % memphisChord.length];
            ribbon.tiled = Math.random() < 0.38;
            if (Math.random() < 0.38) {
                ribbon.fillMode = 'solid';
                ribbon.solidColor = withAlpha(colA, rand(0.55, 0.92));
            } else {
                ribbon.fillMode = 'gradient';
                ribbon.gradType = Math.random() < 0.8 ? 'linear' : 'radial';
                ribbon.gradAngle = randInt(0, 360);
                ribbon.stops = Math.random() < 0.45
                    ? [
                        { pos: 0, color: withAlpha(colA, rand(0.55, 0.92)) },
                        { pos: 1, color: 'rgba(0,0,0,0)' }
                    ]
                    : [
                        { pos: 0, color: withAlpha(colA, rand(0.55, 0.92)) },
                        { pos: rand(0.42, 0.72), color: withAlpha(colB, rand(0.38, 0.74)) },
                        { pos: 1, color: 'rgba(0,0,0,0)' }
                    ];
            }
            ribbon.edgeBias = 'hard';
            ribbon.softFlag = false;
            ribbon.blendMode = blendProfile === 'normal' || blendProfile === 'solidgrad'
                ? 'source-over'
                : pickBlendMode(blendProfile, layers.length);
            if (cutoff === 'stepped') {
                ribbon.stepCount = randInt(4, 8);
                ribbon.stepLevels = Array.from({ length: ribbon.stepCount }, (_, s) =>
                    clamp(0.18 + (s % 2 === 0 ? 0.14 : 0.44) + rand(-0.08, 0.08), 0.12, 0.88)
                );
            }
            layers.push(ribbon);
        }

        // 3. Place crisp high-contrast graphic laminate pattern AFTER base planes & ribbons
        layers.push(makeGraphicPattern(patternCount - 1));

        // 4. Bold floating geometric AbExLayer accents scaling with complexity
        const accentCount = clamp(Math.floor((complexity - 2) / 3), 1, 6);
        for (let i = 0; i < accentCount; i++) {
            const kind = pick(['quartercut', 'zip', 'conduit']);
            const color = i % 3 === 0 ? inkColor : (i % 4 === 1 ? creamColor : memphisChord[i % memphisChord.length]);
            if (kind === 'quartercut') {
                const a0 = rand(0, Math.PI * 2);
                layers.push(new AbExLayer({
                    kind: 'quartercut',
                    fillMode: 'solid',
                    color,
                    cx: rand(0.06, 0.94),
                    cy: rand(0.06, 0.94),
                    r: rand(0.1, 0.34),
                    a0,
                    a1: a0 + pick([Math.PI / 2, Math.PI * 0.75, Math.PI]),
                    blendMode: heroBlend(blendProfile, layers.length),
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.005, 0.005),
                    vy: rand(-0.005, 0.005)
                }));
            } else if (kind === 'zip') {
                layers.push(new AbExLayer({
                    kind: 'zip',
                    vertical: Math.random() < 0.5,
                    pos: rand(0.06, 0.94),
                    thickness: rand(0.01, 0.036),
                    color,
                    blendMode: heroBlend(blendProfile, layers.length),
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.005, 0.005),
                    vy: rand(-0.005, 0.005)
                }));
            } else {
                layers.push(new AbExLayer({
                    kind: 'conduit',
                    fillMode: 'solid',
                    color,
                    x: rand(-0.04, 0.8),
                    y: rand(-0.04, 0.8),
                    w: rand(0.12, 0.44),
                    h: rand(0.04, 0.16),
                    skew: rand(-0.3, 0.3),
                    tilt: rand(-0.26, 0.26),
                    blendMode: heroBlend(blendProfile, layers.length),
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.005, 0.005),
                    vy: rand(-0.005, 0.005)
                }));
            }
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'memphis');
        return { ground: chord.ground, layers };
    }

    function buildOpArtScene(paletteCtx, blendProfile, complexity) {
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        // Lock each Op-Art scene to a vivid, high-contrast 3–4 color chord so high layer counts stay electric, never muddy
        const opChord = [chord.primary, chord.secondary, chord.accent, chord.glow];
        const baseAngle = randInt(0, 180);
        const bandCount = clamp(Math.round(complexity * 0.52) + 2, 3, 11);

        const pickOpBlend = (idx) => {
            if (idx === 0) return 'source-over';
            if (blendProfile === 'normal') {
                return Math.random() < 0.8 ? 'source-over' : pick(['screen', 'exclusion']);
            }
            if (blendProfile === 'solidgrad') return 'source-over';
            return pick(['source-over', 'source-over', 'screen', 'exclusion', pickBlendMode(blendProfile, idx)]);
        };

        // Bold scale contrast: wide architectural bands, crisp medium bands, and tight moiré interference bands
        const pickOpPeriod = (idx) => {
            const role = idx % 3;
            if (role === 0) return rand(14, 34); // wide architectural
            if (role === 1) return rand(7, 15);  // crisp medium
            return rand(3.5, 8);                 // tight moiré
        };

        for (let i = 0; i < bandCount; i++) {
            const isCross = i >= 2 && Math.random() < 0.42;
            const angle = isCross
                ? (baseAngle + rand(28, 78)) % 360
                : (baseAngle + (i === 0 ? 0 : rand(4, 16) * (i % 2 === 0 ? 1 : -1)) + 360) % 360;
            const colA = opChord[i % opChord.length];
            const colB = i === 0
                ? withAlpha(chord.ground, 0.9)
                : 'rgba(0,0,0,0)';
            const duty = i === 0 ? rand(0.32, 0.46) : rand(0.18, 0.42);
            const period = pickOpPeriod(i);
            const speed = rand(0.006, 0.016) * (i % 2 === 0 ? 1 : -1);
            const rad = (angle * Math.PI) / 180;

            layers.push(new GradientLayer({
                type: 'stripes',
                angle,
                squareTile: true,
                fullHeight: false,
                measureX: period,
                measureY: period,
                alignX: 0,
                alignY: 0,
                stops: [
                    { pos: 0, color: colA },
                    { pos: duty, color: colA },
                    { pos: duty + 0.002, color: colB },
                    { pos: 1, color: colB }
                ],
                blendMode: pickOpBlend(i),
                edgeBias: 'hard',
                softFlag: false,
                vx: Math.cos(rad) * speed,
                vy: Math.sin(rad) * speed
            }));
        }

        // Occasional dramatic conic or radial optical burst
        if (Math.random() < 0.72) {
            const isConic = Math.random() < 0.58;
            const burstCol = opChord[2];
            const altCol = opChord[3];
            const burstStops = [];
            const segments = isConic ? randInt(6, 12) : randInt(4, 7);
            for (let s = 0; s < segments; s++) {
                const t0 = s / segments;
                const t1 = (s + 0.36) / segments;
                const t2 = Math.min(1, t1 + 0.002);
                const t3 = (s + 1) / segments;
                const col = withAlpha(s % 2 === 0 ? burstCol : altCol, rand(0.45, 0.78));
                burstStops.push(
                    { pos: t0, color: col },
                    { pos: Math.min(1, t1), color: col },
                    { pos: t2, color: 'rgba(0,0,0,0)' },
                    { pos: Math.min(1, t3), color: 'rgba(0,0,0,0)' }
                );
            }
            layers.push(new GradientLayer({
                type: isConic ? 'conic' : 'radial',
                angle: randInt(0, 360),
                centerX: rand(0.2, 0.8),
                centerY: rand(0.2, 0.8),
                radiusScale: rand(0.55, 0.95),
                squareTile: false,
                fullHeight: true,
                measureX: isConic ? 100 : rand(38, 86),
                measureY: isConic ? 100 : rand(38, 86),
                alignX: 0.5,
                alignY: 0.5,
                stops: burstStops,
                blendMode: pickOpBlend(layers.length),
                edgeBias: 'hard',
                softFlag: false,
                vx: rand(-0.006, 0.006),
                vy: rand(-0.006, 0.006)
            }));
        }

        // Sweeping SculptedGradientLayer wave / lens / stepped warps with bold angles and high-contrast chord stops
        const waveCount = clamp(Math.floor(complexity / 4) + 1, 1, 5);
        for (let i = 0; i < waveCount; i++) {
            const cut = pick(['wave', 'lens', 'stepped']);
            const wave = createSculptedCutoffLayer(paletteCtx, blendProfile, layers.length, [cut]);
            wave.tiled = false;
            wave.vertical = i % 2 === 0;
            wave.fillMode = 'gradient';
            wave.gradType = 'linear';
            wave.gradAngle = (baseAngle + pick([18, 45, 72, -24, -55]) + 360) % 360;
            const cA = opChord[(i + 2) % opChord.length];
            const cB = opChord[(i + 1) % opChord.length];
            wave.stops = [
                { pos: 0, color: withAlpha(cA, 0.82) },
                { pos: 0.45, color: 'rgba(0,0,0,0)' },
                { pos: 0.6, color: 'rgba(0,0,0,0)' },
                { pos: 1, color: withAlpha(cB, 0.68) }
            ];
            wave.amp = rand(0.08, 0.2);
            wave.cycles = rand(2.2, 5.5);
            wave.edgeBias = 'hard';
            wave.softFlag = false;
            wave.vx = rand(-0.008, 0.008) || 0.005;
            wave.vy = rand(-0.008, 0.008) || -0.004;
            wave.blendMode = pickOpBlend(layers.length);
            layers.push(wave);
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'opart');
        return { ground: chord.ground, layers };
    }

    function buildRisographScene(paletteCtx, blendProfile, complexity) {
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        // True Risograph prints use 2–3 spot-ink drums so multiply overprints yield vivid secondary colors
        const spotCount = Math.random() < 0.38 ? 2 : 3;
        const spotInks = [chord.primary, chord.secondary, chord.accent].slice(0, spotCount);
        const risoBlend = (idx) => {
            if (idx === 0) return 'multiply';
            if (blendProfile === 'overprint' || blendProfile === 'normal') {
                return pick(['multiply', 'multiply', 'darken', 'source-over']);
            }
            return pickBlendMode(blendProfile, idx);
        };

        // 2–4 translucent spot-ink AbExLayer plates mixing large architectural blocks & crisp misregistered shapes
        const blockCount = clamp(Math.floor(complexity / 4) + 1, 2, 4);
        for (let i = 0; i < blockCount; i++) {
            const kind = pick(['fold', 'quartercut', 'conduit']);
            const baseCol = spotInks[i % spotInks.length];
            const isSmall = i >= 2 && Math.random() < 0.55;
            const ink = withAlpha(baseCol, rand(0.5, 0.85));
            const misX = rand(-0.018, 0.018);
            const misY = rand(-0.018, 0.018);

            if (kind === 'fold') {
                const x0 = isSmall ? rand(0.1, 0.58) : rand(-0.04, 0.36);
                const x1 = isSmall ? x0 + rand(0.16, 0.34) : rand(0.52, 1.02);
                const y0 = isSmall ? rand(0.1, 0.58) : rand(-0.04, 0.3);
                const y1 = isSmall ? y0 + rand(0.16, 0.34) : rand(0.62, 1.04);
                layers.push(new AbExLayer({
                    kind: 'fold',
                    fillMode: 'solid',
                    color: ink,
                    pts: [
                        [clamp(x0 + misX, -0.05, 1.05), clamp(y0 + misY, -0.05, 1.05)],
                        [clamp(x1 + misX, -0.05, 1.05), clamp(y0 + misY * 0.5, -0.05, 1.05)],
                        [clamp(x1 - misX * 0.6, -0.05, 1.05), clamp(y1 + misY, -0.05, 1.05)],
                        [clamp(x0 + misX * 0.4, -0.05, 1.05), clamp(y1 - misY * 0.5, -0.05, 1.05)]
                    ],
                    blendMode: risoBlend(i),
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.0025, 0.0025),
                    vy: rand(-0.0025, 0.0025)
                }));
            } else if (kind === 'quartercut') {
                const corner = isSmall
                    ? [rand(0.15, 0.85), rand(0.15, 0.85), rand(0, Math.PI * 2)]
                    : pick([[0, 0, 0], [1, 0, Math.PI / 2], [1, 1, Math.PI], [0, 1, Math.PI * 1.5]]);
                layers.push(new AbExLayer({
                    kind: 'quartercut',
                    fillMode: 'solid',
                    color: ink,
                    cx: corner[0] + misX,
                    cy: corner[1] + misY,
                    r: isSmall ? rand(0.12, 0.28) : rand(0.42, 0.84),
                    a0: corner[2],
                    a1: corner[2] + pick([Math.PI / 2, Math.PI]),
                    blendMode: risoBlend(i),
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.002, 0.002),
                    vy: rand(-0.002, 0.002)
                }));
            } else {
                const isVert = Math.random() < 0.5;
                layers.push(new AbExLayer({
                    kind: 'conduit',
                    fillMode: 'solid',
                    color: ink,
                    x: (isVert ? rand(0.1, 0.72) : rand(-0.02, 0.22)) + misX,
                    y: (isVert ? rand(-0.02, 0.22) : rand(0.1, 0.72)) + misY,
                    w: isVert ? (isSmall ? rand(0.1, 0.2) : rand(0.22, 0.42)) : (isSmall ? rand(0.28, 0.48) : rand(0.68, 1.04)),
                    h: isVert ? (isSmall ? rand(0.28, 0.48) : rand(0.68, 1.04)) : (isSmall ? rand(0.1, 0.2) : rand(0.22, 0.42)),
                    skew: rand(-0.1, 0.1),
                    tilt: rand(-0.08, 0.08),
                    blendMode: risoBlend(i),
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.0025, 0.0025),
                    vy: rand(-0.0025, 0.0025)
                }));
            }
        }

        // Occasional halftone-like fine checkers or stripes overprint using spot inks
        if (Math.random() < 0.65) {
            const htInk = withAlpha(spotInks[spotInks.length - 1], rand(0.32, 0.58));
            const useCheckers = Math.random() < 0.5;
            const sz = rand(3.5, 9.5);
            if (useCheckers) {
                layers.push(new GradientLayer({
                    type: 'checkers',
                    checkerVariant: Math.random() < 0.5 ? 'diagonal' : 'square',
                    color1: htInk,
                    color2: 'rgba(0,0,0,0)',
                    squareTile: true,
                    fullHeight: false,
                    measureX: sz,
                    measureY: sz,
                    alignX: rand(0, 1),
                    alignY: rand(0, 1),
                    blendMode: 'multiply',
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.0025, 0.0025),
                    vy: rand(-0.0025, 0.0025)
                }));
            } else {
                const duty = rand(0.22, 0.42);
                layers.push(new GradientLayer({
                    type: 'stripes',
                    angle: pick([15, 30, 45, 75, 120, 135, 165]),
                    squareTile: true,
                    fullHeight: false,
                    measureX: sz,
                    measureY: sz,
                    alignX: rand(0, 1),
                    alignY: rand(0, 1),
                    stops: [
                        { pos: 0, color: htInk },
                        { pos: duty, color: htInk },
                        { pos: duty + 0.002, color: 'rgba(0,0,0,0)' },
                        { pos: 1, color: 'rgba(0,0,0,0)' }
                    ],
                    blendMode: 'multiply',
                    edgeBias: 'hard',
                    softFlag: false,
                    vx: rand(-0.0025, 0.0025),
                    vy: rand(-0.0025, 0.0025)
                }));
            }
        }

        // 2–3 overprinted SculptedGradientLayer plates (stepped, facet, lens) drawn strictly from spotInks
        const plateCount = complexity >= 11 ? 3 : 2;
        for (let i = 0; i < plateCount; i++) {
            const cutoff = pick(['stepped', 'facet', 'lens']);
            const plate = createSculptedCutoffLayer(paletteCtx, 'overprint', layers.length, [cutoff]);
            plate.tiled = false;
            plate.fillMode = Math.random() < 0.48 ? 'solid' : 'gradient';
            const colA = spotInks[i % spotInks.length];
            const colB = spotInks[(i + 1) % spotInks.length];
            plate.solidColor = withAlpha(colA, rand(0.45, 0.8));
            plate.gradType = 'linear';
            plate.gradAngle = randInt(0, 360);
            plate.stops = [
                { pos: 0, color: withAlpha(colA, rand(0.48, 0.82)) },
                { pos: 1, color: withAlpha(colB, rand(0.2, 0.52)) }
            ];
            plate.edgeBias = 'hard';
            plate.softFlag = false;
            plate.blendMode = risoBlend(layers.length);
            plate.vx = rand(-0.003, 0.003);
            plate.vy = rand(-0.003, 0.003);
            layers.push(plate);
        }

        appendGenerativeDepthLayers(layers, chord, paletteCtx, blendProfile, complexity, 'risograph');
        return { ground: chord.ground, layers };
    }

    const MIXED_STYLE_POOL = [
        'classic', 'hardedge', 'softedge', 'sculpted', 'solidgrad',
        'prism', 'flow', 'geometric', 'collage', 'silicon',
        'coffeehouse', 'memphis', 'opart', 'risograph'
    ];
    let lastMixedStyle = '';

    function createScene(config) {
        const paletteCtx = createPaletteContext(config.palette);
        const layerCount = clamp(Math.round(config.complexity), 2, 23);
        let layers = [];
        let ground = paletteCtx.ground;

        let activeStyle = config.style;
        if (activeStyle === 'mixed') {
            const choices = MIXED_STYLE_POOL.filter((s) => s !== lastMixedStyle);
            activeStyle = pick(choices);
            lastMixedStyle = activeStyle;
        }

        if (activeStyle === 'classic') {
            const totalSubLayers = layerCount * 2 - 1;
            for (let i = 0; i < totalSubLayers; i++) {
                layers.push(createClassicLayer(paletteCtx, config.blendMode, i, i === 0));
            }
        } else if (activeStyle === 'hardedge') {
            const built = buildHardEdgeAbExScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'softedge') {
            const built = buildSoftEdgeAbExScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'sculpted') {
            const built = buildSculptedScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'solidgrad') {
            const built = buildSolidGradScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'prism') {
            const built = buildPrismScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'flow') {
            const built = buildFlowScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'geometric') {
            const built = buildGeometricScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'collage') {
            const built = buildMixedScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'silicon') {
            const built = buildSiliconDreamsScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'coffeehouse') {
            const built = buildCoffeehouseScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'memphis') {
            const built = buildMemphisScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'opart') {
            const built = buildOpArtScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (activeStyle === 'risograph') {
            const built = buildRisographScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else {
            for (let i = 0; i < layerCount; i++) {
                layers.push(createStylizedLayer(activeStyle, paletteCtx, config.blendMode, i));
            }
        }

        return {
            id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            style: activeStyle,
            palette: config.palette,
            blendMode: config.blendMode,
            ground,
            layers,
            _staticBaseCanvas: null,
            _staticBaseKey: '',
            clearCaches() {
                releaseCanvas(this._staticBaseCanvas);
                this._staticBaseCanvas = null;
                this._staticBaseKey = '';
                for (let i = 0; i < this.layers.length; i++) {
                    this.layers[i].clearCache();
                }
            }
        };
    }

    // ---------- Main Engine Controller ----------

    class MeditationsEngine {
        constructor(canvas, initialConfig = {}, callbacks = {}) {
            this.canvas = canvas;
            this.ctx = canvas.getContext('2d', { alpha: false });
            this.callbacks = callbacks;

            this.config = Object.assign({
                holdDuration: 0.5,
                shiftDuration: 2,
                complexity: 12,
                palette: 'random',
                style: 'classic',
                blendMode: 'normal',
                edgeSoftness: 0,       // 0 = razor hard-edge (matches original Meditations 1:1)
                drift: 0
            }, initialConfig);

            this.cssWidth = 1;
            this.cssHeight = 1;
            this.width = 1;
            this.height = 1;
            this.bufWidth = 1;
            this.bufHeight = 1;
            this.dpr = 1;

            this.bufferA = createOffscreen(1, 1);
            this.ctxA = this.bufferA.getContext('2d', { alpha: false });
            this.bufferB = createOffscreen(1, 1);
            this.ctxB = this.bufferB.getContext('2d', { alpha: false });
            // Reused scratch canvas for one-time soft-edge feathering during scene bake
            this._scratchCanvas = createOffscreen(1, 1);
            this._scratchCtx = this._scratchCanvas.getContext('2d');

            this._bakedAId = null;
            this._bakedADrift = null;
            this._bakedBId = null;
            this._bakedBDrift = null;

            this.history = [];
            this.maxHistory = 15;
            this.historyIndex = -1;

            this.currentScene = null;
            this.nextScene = null;
            this.isTransitioning = false;
            this.transitionElapsed = 0;
            this.holdElapsed = 0;
            this.driftPhase = 0;

            this.isPaused = false;
            this.isHidden = document.hidden;
            this._rafId = null;
            this._holdTimer = null;
            this._lastTimestamp = 0;

            this._boundTick = this._tick.bind(this);
            this._boundVisibility = this._onVisibilityChange.bind(this);

            document.addEventListener('visibilitychange', this._boundVisibility);
            this.resize();
            this._initFirstScene();
        }

        _initFirstScene() {
            const first = createScene(this.config);
            this.history = [first];
            this.historyIndex = 0;
            this.currentScene = first;
            this.holdElapsed = 0;
            this._notifyHistory();
            this.renderFrame();
            this._scheduleNextWork();
        }

        _pruneInactiveCaches() {
            for (let i = 0; i < this.history.length; i++) {
                const scene = this.history[i];
                if (scene !== this.currentScene && scene !== this.nextScene) {
                    scene.clearCaches();
                }
            }
        }

        _notifyHistory() {
            if (typeof this.callbacks.onHistoryChange === 'function') {
                this.callbacks.onHistoryChange({
                    index: this.historyIndex,
                    total: this.history.length,
                    canPrev: this.historyIndex > 0,
                    canNext: true
                });
            }
        }

        _notifyState() {
            if (typeof this.callbacks.onStateChange === 'function') {
                this.callbacks.onStateChange({
                    isPaused: this.isPaused,
                    isTransitioning: this.isTransitioning
                });
            }
        }

        _invalidateBakedBuffers() {
            this._bakedAId = null;
            this._bakedADrift = null;
            this._bakedBId = null;
            this._bakedBDrift = null;
        }

        _syncBufferSize() {
            const isDrifting = this.config.drift > 0;
            let bw = isDrifting ? this.cssWidth : this.width;
            let bh = isDrifting ? this.cssHeight : this.height;

            if (isDrifting) {
                const maxDim = 1024;
                const maxPixels = 600000;
                const dimScale = Math.min(1, maxDim / Math.max(bw, bh));
                const pixScale = Math.min(1, Math.sqrt(maxPixels / Math.max(1, bw * bh)));
                const scale = Math.min(dimScale, pixScale);
                bw = Math.max(1, Math.round(bw * scale));
                bh = Math.max(1, Math.round(bh * scale));
            }

            const canvasW = isDrifting ? bw : this.width;
            const canvasH = isDrifting ? bh : this.height;
            if (this.canvas.width !== canvasW || this.canvas.height !== canvasH) {
                this.canvas.width = canvasW;
                this.canvas.height = canvasH;
            }

            if (this._scratchCanvas.width > bw || this._scratchCanvas.height > bh) {
                this._scratchCanvas.width = bw;
                this._scratchCanvas.height = bh;
            }

            if (bw === this.bufWidth && bh === this.bufHeight) return;

            this.bufWidth = bw;
            this.bufHeight = bh;
            this.bufferA.width = bw;
            this.bufferA.height = bh;
            this.bufferB.width = bw;
            this.bufferB.height = bh;

            for (let i = 0; i < this.history.length; i++) {
                this.history[i].clearCaches();
            }
            if (this.nextScene) this.nextScene.clearCaches();
            this._invalidateBakedBuffers();
        }

        resize() {
            const rect = this.canvas.getBoundingClientRect();
            const cssW = Math.max(1, Math.round(rect.width || window.innerWidth));
            const cssH = Math.max(1, Math.round(rect.height || window.innerHeight));

            // Guard against mobile URL bar collapse/expand triggering full buffer reallocations
            const isCoarsePointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
            if (isCoarsePointer && this.cssWidth > 0 && cssW === this.cssWidth && Math.abs(cssH - this.cssHeight) / Math.max(1, this.cssHeight) < 0.16) {
                return;
            }

            const rawDpr = Math.min(window.devicePixelRatio || 1, 1.5);
            let targetW = Math.round(cssW * rawDpr);
            let targetH = Math.round(cssH * rawDpr);
            const maxPixels = 2500000;
            if (targetW * targetH > maxPixels) {
                const s = Math.sqrt(maxPixels / (targetW * targetH));
                targetW = Math.max(1, Math.round(targetW * s));
                targetH = Math.max(1, Math.round(targetH * s));
            }

            if (targetW === this.width && targetH === this.height && cssW === this.cssWidth && cssH === this.cssHeight) {
                return;
            }

            this.cssWidth = cssW;
            this.cssHeight = cssH;
            this.dpr = rawDpr;
            this.width = targetW;
            this.height = targetH;

            this._syncBufferSize();
            this.renderFrame();
        }

        updateConfig(partial) {
            const prevShift = this._activeTransitionDuration || this.config.shiftDuration;
            const prevDrift = this.config.drift;
            const prevSoftness = this.config.edgeSoftness;
            const prevStyle = this.config.style;
            const prevPalette = this.config.palette;
            const prevBlend = this.config.blendMode;
            const prevComplexity = this.config.complexity;
            Object.assign(this.config, partial);

            const driftModeChanged = (prevDrift > 0) !== (this.config.drift > 0);
            if (driftModeChanged) {
                this._syncBufferSize();
            }

            if (typeof partial.shiftDuration === 'number' && this.isTransitioning && prevShift > 0) {
                const progress = clamp(this.transitionElapsed / prevShift, 0, 1);
                const nextDur = Math.max(0.2, this.config.shiftDuration);
                this._activeTransitionDuration = nextDur;
                this.transitionElapsed = progress * nextDur;
            }

            if (typeof partial.holdDuration === 'number' && !this.isTransitioning) {
                this._clearHoldTimer();
            }

            const softnessChanged = typeof partial.edgeSoftness === 'number' && partial.edgeSoftness !== prevSoftness;
            if (softnessChanged) {
                this._invalidateBakedBuffers();
            }

            const visualChanged =
                softnessChanged ||
                driftModeChanged ||
                this.config.style !== prevStyle ||
                this.config.palette !== prevPalette ||
                this.config.blendMode !== prevBlend ||
                this.config.complexity !== prevComplexity;

            if (visualChanged && !this._rafId) {
                this.renderFrame();
            }
            this._scheduleNextWork();
        }

        setPaused(paused) {
            const next = Boolean(paused);
            if (this.isPaused === next) return;
            this.isPaused = next;
            this._notifyState();
            if (this.isPaused) {
                this._stopAllTimers();
                this.renderFrame();
            } else {
                this._lastTimestamp = 0;
                this._scheduleNextWork();
            }
        }

        togglePaused() {
            this.setPaused(!this.isPaused);
            return this.isPaused;
        }

        next(forceGenerate = false) {
            this._clearHoldTimer();
            if (this.isTransitioning && this.nextScene) {
                this._commitTransition();
            }

            let target;
            if (!forceGenerate && this.historyIndex < this.history.length - 1) {
                this.historyIndex += 1;
                target = this.history[this.historyIndex];
            } else {
                target = createScene(this.config);
                this.history.push(target);
                if (this.history.length > this.maxHistory) {
                    const evicted = this.history.shift();
                    if (evicted) evicted.clearCaches();
                }
                this.historyIndex = this.history.length - 1;
            }

            this._startTransitionTo(target, this.isPaused ? Math.min(0.8, this.config.shiftDuration) : null);
            this._pruneInactiveCaches();
            this._notifyHistory();
        }

        prev() {
            if (this.historyIndex <= 0) return false;
            this._clearHoldTimer();
            if (this.isTransitioning && this.nextScene) {
                this._commitTransition();
            }
            this.historyIndex -= 1;
            const target = this.history[this.historyIndex];
            this._startTransitionTo(target, Math.min(0.65, this.config.shiftDuration));
            this._pruneInactiveCaches();
            this._notifyHistory();
            return true;
        }

        _startTransitionTo(scene, overrideDurationSec = null) {
            this._clearHoldTimer();
            if (typeof scene._driftBase !== 'number') {
                scene._driftBase = this.driftPhase;
            }
            this.nextScene = scene;
            this._bakedBId = null;
            this._bakedBDrift = null;
            this.isTransitioning = true;
            this.transitionElapsed = 0;
            this._activeTransitionDuration = overrideDurationSec ?? Math.max(0.2, this.config.shiftDuration);
            this.holdElapsed = 0;
            this._lastTimestamp = 0;
            this._ensureLoop();
        }

        _commitTransition() {
            if (!this.nextScene) return;
            const prevScene = this.currentScene;

            const tmpBuf = this.bufferA;
            const tmpCtx = this.ctxA;
            this.bufferA = this.bufferB;
            this.ctxA = this.ctxB;
            this.bufferB = tmpBuf;
            this.ctxB = tmpCtx;

            this._bakedAId = this._bakedBId;
            this._bakedADrift = this._bakedBDrift;
            this._bakedBId = null;
            this._bakedBDrift = null;

            this.currentScene = this.nextScene;
            if (typeof this.currentScene._driftBase !== 'number') {
                this.currentScene._driftBase = this.driftPhase;
            }
            this.nextScene = null;
            this.isTransitioning = false;
            this.transitionElapsed = 0;
            this.holdElapsed = 0;

            if (prevScene && prevScene !== this.currentScene) {
                prevScene.clearCaches();
            }
        }

        _onVisibilityChange() {
            this.isHidden = document.hidden;
            if (this.isHidden) {
                this._stopAllTimers();
            } else {
                this._lastTimestamp = 0;
                this._scheduleNextWork();
            }
        }

        _clearHoldTimer() {
            if (this._holdTimer !== null) {
                clearTimeout(this._holdTimer);
                this._holdTimer = null;
            }
        }

        _stopLoop() {
            if (this._rafId !== null) {
                cancelAnimationFrame(this._rafId);
                this._rafId = null;
            }
        }

        _stopAllTimers() {
            this._stopLoop();
            this._clearHoldTimer();
        }

        _needsRaf() {
            if (this.isHidden) return false;
            if (this.isTransitioning) return true;
            if (!this.isPaused && this.config.drift > 0) return true;
            return false;
        }

        _scheduleNextWork() {
            if (this.isHidden) return;

            if (this._needsRaf()) {
                this._clearHoldTimer();
                this._ensureLoop();
                return;
            }

            this._stopLoop();
            if (!this.isPaused && !this.isTransitioning && this._holdTimer === null) {
                const remainingMs = Math.max(0, (this.config.holdDuration - this.holdElapsed) * 1000);
                this._holdTimer = setTimeout(() => {
                    this._holdTimer = null;
                    if (!this.isPaused && !this.isHidden && !this.isTransitioning) {
                        this.next(true);
                    }
                }, remainingMs);
            }
        }

        _ensureLoop() {
            if (this._rafId !== null) return;
            if (!this._needsRaf()) return;
            this._rafId = requestAnimationFrame(this._boundTick);
        }

        _tick(timestamp) {
            this._rafId = null;
            if (!this._needsRaf()) {
                this._scheduleNextWork();
                return;
            }

            const drifting = !this.isPaused && this.config.drift > 0;
            const minMs = this.isTransitioning && !drifting ? 16 : 33;
            if (this._lastTimestamp && timestamp - this._lastTimestamp < minMs - 1) {
                this._rafId = requestAnimationFrame(this._boundTick);
                return;
            }

            if (!this._lastTimestamp) {
                this._lastTimestamp = timestamp;
            }
            const dt = Math.min(0.1, Math.max(0, (timestamp - this._lastTimestamp) / 1000));
            this._lastTimestamp = timestamp;

            if (!this.isPaused && this.config.drift > 0) {
                this.driftPhase += dt * this.config.drift;
            }

            if (this.isTransitioning) {
                const dur = this._activeTransitionDuration || Math.max(0.2, this.config.shiftDuration);
                this.transitionElapsed += dt;
                if (this.transitionElapsed >= dur) {
                    this._commitTransition();
                    if (!this.isPaused && this.config.holdDuration <= 0) {
                        this.next(true);
                    }
                }
            } else if (!this.isPaused && this.config.drift > 0) {
                const holdDuration = Math.max(0, this.config.holdDuration);
                this.holdElapsed += dt;
                if (this.holdElapsed >= holdDuration) {
                    this.next(true);
                }
            }

            this.renderFrame();
            this._scheduleNextWork();
        }

        _renderSceneToContext(targetCtx, scene, w, h, driftPhase, useCache = true) {
            const edgeSoftness = clamp(this.config.edgeSoftness ?? 0.5, 0, 1);
            const minDim = Math.min(w, h);
            const opts = { edgeSoftness };
            const isDrifting = useCache && this.config.drift > 0;

            // Reuse one scratch buffer when baking feathered layers (zero per-frame overhead!)
            const canFeather = SUPPORTS_CTX_FILTER && edgeSoftness > 0.04;
            let scratchCanvas = null;
            let scratchCtx = null;

            const drawLayerWithFeather = (ctx, layer, i, dp) => {
                const featherPx = canFeather && i > 0 ? computeLayerFeather(layer, edgeSoftness, minDim) : 0;

                if (featherPx >= 2) {
                    const fw = Math.max(1, Math.round(w * 0.5));
                    const fh = Math.max(1, Math.round(h * 0.5));
                    const fBlur = Math.max(1, Math.round(featherPx * 0.5));
                    if (isDrifting) {
                        const cacheKey = `${w}x${h}x${featherPx}`;
                        if (!layer._featherCanvas || layer._featherKey !== cacheKey) {
                            if (this._scratchCanvas.width !== fw || this._scratchCanvas.height !== fh) {
                                this._scratchCanvas.width = fw;
                                this._scratchCanvas.height = fh;
                            }
                            this._scratchCtx.setTransform(1, 0, 0, 1, 0, 0);
                            this._scratchCtx.globalCompositeOperation = 'source-over';
                            this._scratchCtx.globalAlpha = 1;
                            this._scratchCtx.clearRect(0, 0, fw, fh);
                            layer.draw(this._scratchCtx, fw, fh, 0, true, opts);

                            if (!layer._featherCanvas || layer._featherCanvas.width !== fw || layer._featherCanvas.height !== fh) {
                                releaseCanvas(layer._featherCanvas);
                                layer._featherCanvas = createOffscreen(fw, fh);
                            }
                            const bCtx = layer._featherCanvas.getContext('2d');
                            bCtx.setTransform(1, 0, 0, 1, 0, 0);
                            bCtx.globalCompositeOperation = 'source-over';
                            bCtx.globalAlpha = 1;
                            bCtx.filter = 'none';
                            bCtx.clearRect(0, 0, fw, fh);
                            bCtx.filter = `blur(${fBlur}px)`;
                            bCtx.drawImage(this._scratchCanvas, 0, 0, fw, fh);
                            bCtx.filter = 'none';

                            layer._featherKey = cacheKey;
                        }
                        const wave = dp !== 0 ? Math.sin(dp * 0.55) * 4 : 0;
                        const dx = (layer.vx || 0) * wave * w * 0.4;
                        const dy = (layer.vy || 0) * wave * h * 0.4;
                        ctx.save();
                        ctx.globalCompositeOperation = layer.blendMode || 'source-over';
                        ctx.drawImage(layer._featherCanvas, 0, 0, fw, fh, dx, dy, w, h);
                        ctx.restore();
                    } else {
                        let sCanvas;
                        let sCtx;
                        if (useCache) {
                            if (this._scratchCanvas.width !== fw || this._scratchCanvas.height !== fh) {
                                this._scratchCanvas.width = fw;
                                this._scratchCanvas.height = fh;
                            }
                            sCanvas = this._scratchCanvas;
                            sCtx = this._scratchCtx;
                        } else {
                            if (!scratchCanvas) {
                                scratchCanvas = createOffscreen(fw, fh);
                                scratchCtx = scratchCanvas.getContext('2d');
                            } else if (scratchCanvas.width !== fw || scratchCanvas.height !== fh) {
                                scratchCanvas.width = fw;
                                scratchCanvas.height = fh;
                            }
                            sCanvas = scratchCanvas;
                            sCtx = scratchCtx;
                        }
                        sCtx.setTransform(1, 0, 0, 1, 0, 0);
                        sCtx.globalCompositeOperation = 'source-over';
                        sCtx.globalAlpha = 1;
                        sCtx.clearRect(0, 0, fw, fh);
                        layer.draw(sCtx, fw, fh, dp, useCache, opts);

                        ctx.save();
                        ctx.globalCompositeOperation = layer.blendMode || 'source-over';
                        ctx.filter = `blur(${fBlur}px)`;
                        ctx.drawImage(sCanvas, 0, 0, fw, fh, 0, 0, w, h);
                        ctx.restore();
                    }
                } else {
                    layer.draw(ctx, w, h, dp, useCache, opts);
                }
            };

            try {
                targetCtx.globalCompositeOperation = 'source-over';
                targetCtx.globalAlpha = 1;
                targetCtx.filter = 'none';

                let startIndex = 0;
                if (isDrifting) {
                    let staticCount = 0;
                    while (staticCount < scene.layers.length && !scene.layers[staticCount].vx && !scene.layers[staticCount].vy) {
                        staticCount++;
                    }
                    if (staticCount >= 1) {
                        const baseKey = `${w}x${h}x${Math.round(edgeSoftness * 100)}`;
                        if (!scene._staticBaseCanvas || scene._staticBaseKey !== baseKey) {
                            if (!scene._staticBaseCanvas || scene._staticBaseCanvas.width !== w || scene._staticBaseCanvas.height !== h) {
                                releaseCanvas(scene._staticBaseCanvas);
                                scene._staticBaseCanvas = createOffscreen(w, h);
                            }
                            const baseCtx = scene._staticBaseCanvas.getContext('2d', { alpha: false });
                            baseCtx.setTransform(1, 0, 0, 1, 0, 0);
                            baseCtx.globalCompositeOperation = 'source-over';
                            baseCtx.globalAlpha = 1;
                            baseCtx.filter = 'none';
                            baseCtx.fillStyle = scene.ground;
                            baseCtx.fillRect(0, 0, w, h);
                            for (let i = 0; i < staticCount; i++) {
                                drawLayerWithFeather(baseCtx, scene.layers[i], i, 0);
                            }
                            baseCtx.globalCompositeOperation = 'source-over';
                            baseCtx.filter = 'none';
                            scene._staticBaseKey = baseKey;
                        }
                        targetCtx.drawImage(scene._staticBaseCanvas, 0, 0);
                        startIndex = staticCount;
                    }
                }

                if (startIndex === 0) {
                    targetCtx.fillStyle = scene.ground;
                    targetCtx.fillRect(0, 0, w, h);
                }

                for (let i = startIndex; i < scene.layers.length; i++) {
                    drawLayerWithFeather(targetCtx, scene.layers[i], i, driftPhase);
                }

                targetCtx.globalCompositeOperation = 'source-over';
                targetCtx.filter = 'none';
            } finally {
                if (scratchCanvas) {
                    releaseCanvas(scratchCanvas);
                }
            }
        }

        _ensureBakedA() {
            const drifting = this.config.drift > 0;
            const sceneDrift = Math.max(0, this.driftPhase - (this.currentScene._driftBase || 0));
            const needsBake =
                this._bakedAId !== this.currentScene.id ||
                (drifting && this._bakedADrift !== sceneDrift);
            if (!needsBake) return;

            this._renderSceneToContext(this.ctxA, this.currentScene, this.bufWidth, this.bufHeight, sceneDrift, true);
            this._bakedAId = this.currentScene.id;
            this._bakedADrift = sceneDrift;
        }

        _ensureBakedB() {
            if (!this.nextScene) return;
            const drifting = this.config.drift > 0;
            const nextDrift = drifting ? Math.max(0, this.driftPhase - (this.nextScene._driftBase || 0)) : 0;
            const needsBake =
                this._bakedBId !== this.nextScene.id ||
                (drifting && this._bakedBDrift !== nextDrift);
            if (!needsBake) return;

            this._renderSceneToContext(this.ctxB, this.nextScene, this.bufWidth, this.bufHeight, nextDrift, true);
            this._bakedBId = this.nextScene.id;
            this._bakedBDrift = nextDrift;
        }

        renderFrame() {
            if (!this.currentScene) return;

            if (this.config.drift > 0 && !this.isTransitioning) {
                const sceneDrift = Math.max(0, this.driftPhase - (this.currentScene._driftBase || 0));
                this._renderSceneToContext(this.ctx, this.currentScene, this.bufWidth, this.bufHeight, sceneDrift, true);
                return;
            }

            this._ensureBakedA();

            this.ctx.globalCompositeOperation = 'source-over';
            this.ctx.globalAlpha = 1;
            this.ctx.drawImage(this.bufferA, 0, 0, this.canvas.width, this.canvas.height);

            if (this.isTransitioning && this.nextScene) {
                const dur = this._activeTransitionDuration || Math.max(0.2, this.config.shiftDuration);
                const eased = easeInOutCubic(clamp(this.transitionElapsed / dur, 0, 1));
                this._ensureBakedB();
                this.ctx.globalAlpha = eased;
                this.ctx.drawImage(this.bufferB, 0, 0, this.canvas.width, this.canvas.height);
                this.ctx.globalAlpha = 1;
            }
        }

        exportBlob({ width, height, mimeType = 'image/png', quality = 0.94 } = {}) {
            const targetW = Math.max(1, Math.round(width || this.cssWidth * Math.min(window.devicePixelRatio || 1, 2)));
            const targetH = Math.max(1, Math.round(height || this.cssHeight * Math.min(window.devicePixelRatio || 1, 2)));

            const outCanvas = createOffscreen(targetW, targetH);
            const outCtx = outCanvas.getContext('2d', { alpha: false });
            let nextBuf = null;

            const sceneDrift = Math.max(0, this.driftPhase - (this.currentScene._driftBase || 0));
            this._renderSceneToContext(outCtx, this.currentScene, targetW, targetH, sceneDrift, false);

            if (this.isTransitioning && this.nextScene) {
                const dur = this._activeTransitionDuration || Math.max(0.2, this.config.shiftDuration);
                const eased = easeInOutCubic(clamp(this.transitionElapsed / dur, 0, 1));
                nextBuf = createOffscreen(targetW, targetH);
                const nextCtx = nextBuf.getContext('2d', { alpha: false });
                const nextDrift = this.config.drift > 0 ? Math.max(0, this.driftPhase - (this.nextScene._driftBase || 0)) : 0;
                this._renderSceneToContext(nextCtx, this.nextScene, targetW, targetH, nextDrift, false);
                outCtx.globalAlpha = eased;
                outCtx.drawImage(nextBuf, 0, 0);
                outCtx.globalAlpha = 1;
            }

            return new Promise((resolve, reject) => {
                if (typeof outCanvas.toBlob === 'function') {
                    outCanvas.toBlob(
                        (blob) => {
                            if (blob) resolve(blob);
                            else reject(new Error('Canvas image encoding failed.'));
                        },
                        mimeType,
                        mimeType === 'image/png' ? undefined : quality
                    );
                } else {
                    try {
                        const dataUrl = outCanvas.toDataURL(mimeType, quality);
                        const [header, b64] = dataUrl.split(',');
                        const bin = atob(b64);
                        const bytes = new Uint8Array(bin.length);
                        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                        const type = (header.match(/:(.*?);/) || [])[1] || mimeType;
                        resolve(new Blob([bytes], { type }));
                    } catch (err) {
                        reject(err);
                    }
                }
            }).finally(() => {
                releaseCanvas(outCanvas);
                releaseCanvas(nextBuf);
            });
        }

        destroy() {
            this._stopAllTimers();
            document.removeEventListener('visibilitychange', this._boundVisibility);
            for (let i = 0; i < this.history.length; i++) {
                this.history[i].clearCaches();
            }
            if (this.nextScene) this.nextScene.clearCaches();
            releaseCanvas(this.bufferA);
            releaseCanvas(this.bufferB);
            releaseCanvas(this._scratchCanvas);
            this.bufferA = null;
            this.bufferB = null;
            this._scratchCanvas = null;
        }
    }

    global.MeditationsEngine = MeditationsEngine;
})(window);
