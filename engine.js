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
        // Keep Hard (0–15%) and Crisp (16–30%) genuinely razor-sharp so shapes never turn mushy unexpectedly
        if (s <= 0.18) return 0;

        const bias = layer.edgeBias || (layer.softFlag ? 'soft' : 'hard');
        let factor = 0;

        if (bias === 'soft') {
            // Smooth curve starting gently after 0.18, capping softly so bands stay legible instead of smudge
            factor = Math.pow((s - 0.18) / 0.82, 1.35) * 0.58;
        } else if (bias === 'asymmetric') {
            // Tension / Rothko / Scully layers already fade via gradients — only add subtle edge bloom
            factor = Math.pow((s - 0.18) / 0.82, 1.5) * 0.24;
        } else {
            // 'hard' bias stays crisp through Mix, softening only in the upper Soft/Mist range
            factor = s > 0.65 ? ((s - 0.65) / 0.35) * 0.48 : 0;
        }

        if (factor <= 0.015) return 0;
        return clamp(Math.round(minDim * 0.038 * factor), 1, 32);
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
        }
    }

    function pickBlendMode(blendProfile, layerIndex) {
        if (layerIndex === 0 || blendProfile === 'solidgrad') return 'source-over';
        switch (blendProfile) {
            case 'luminous':
                return pick(['source-over', 'screen', 'soft-light', 'lighten']);
            case 'watercolor':
                return pick(['multiply', 'multiply', 'source-over', 'darken']);
            case 'vivid':
                return pick(['overlay', 'hard-light', 'source-over', 'color-dodge']);
            case 'normal':
            default:
                return 'source-over';
        }
    }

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
        }

        clearCache() {
            // Pure procedural geometry & gradients — zero offscreen tile cache needed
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
            const ox = (this.vx || 0) * driftPhase * w * 0.35;
            const oy = (this.vy || 0) * driftPhase * h * 0.35;

            ctx.save();
            if (ox !== 0 || oy !== 0) {
                ctx.translate(ox, oy);
            }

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
                // Mark Rothko floating luminous band with built-in feathered margins (fast even without blur!)
                const x = this.x * w;
                const y = this.y * h;
                const bw = this.w * w;
                const bh = this.h * h;
                const feather = clamp(0.12 + soft * 0.3, 0.08, 0.44);

                const vGrad = ctx.createLinearGradient(0, y, 0, y + bh);
                vGrad.addColorStop(0, 'rgba(0,0,0,0)');
                vGrad.addColorStop(feather, this.color);
                vGrad.addColorStop(0.5, this.coreColor || this.color);
                vGrad.addColorStop(1 - feather, this.color);
                vGrad.addColorStop(1, 'rgba(0,0,0,0)');

                ctx.fillStyle = vGrad;
                ctx.fillRect(x, y, bw, bh);

                // Subtle glowing inner halo for authentic hovering Rothko luminosity
                const sidePad = bw * (0.04 + soft * 0.06);
                const rx = x + bw * 0.5;
                const ry = y + bh * 0.5;
                const rad = Math.max(bw, bh) * 0.58;
                const glow = ctx.createRadialGradient(rx, ry, 0, rx, ry, rad);
                glow.addColorStop(0, this.glowColor || this.coreColor || this.color);
                glow.addColorStop(1, 'rgba(0,0,0,0)');
                ctx.fillStyle = glow;
                ctx.fillRect(x - sidePad * 0.5, y - bh * 0.06, bw + sidePad, bh * 1.12);
            } else if (this.kind === 'scullybar') {
                // Sean Scully / Pat Steir stacked heavy bar with rich interior gradient and bleeding seams
                const x = this.x * w;
                const y = this.y * h;
                const bw = this.w * w;
                const bh = this.h * h;
                const bleed = clamp(0.05 + soft * 0.22, 0.02, 0.34);

                const grad = this.vertical
                    ? ctx.createLinearGradient(x, 0, x + bw, 0)
                    : ctx.createLinearGradient(0, y, 0, y + bh);
                grad.addColorStop(0, this.edgeFade ? 'rgba(0,0,0,0)' : this.color);
                grad.addColorStop(bleed, this.color);
                grad.addColorStop(0.5, this.midColor || this.color);
                grad.addColorStop(1 - bleed, this.color2 || this.color);
                grad.addColorStop(1, this.edgeFade ? 'rgba(0,0,0,0)' : (this.color2 || this.color));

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

            ctx.restore();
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
            this._tileCanvas = null;
            this._tileKey = '';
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
                    if (!pattern) return;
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
                return;
            }

            // Full-bleed sculpted gradient plane (zero offscreen tile allocation!)
            ctx.save();
            ctx.globalCompositeOperation = this.blendMode || 'source-over';
            if (driftPhase !== 0 && (this.vx || this.vy)) {
                ctx.translate((this.vx || 0) * driftPhase * w * 0.4, (this.vy || 0) * driftPhase * h * 0.4);
            }
            this._paintClipped(ctx, w, h);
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
                this._tileCanvas = this._buildTile(pW, pH);
                this._tileKey = key;
                this._patternMap = new WeakMap();
                return { tile: this._tileCanvas, pW, pH, rebuilt: true };
            }
            return { tile: this._tileCanvas, pW, pH, rebuilt: false };
        }

        clearCache() {
            this._tileCanvas = null;
            this._tileKey = '';
            this._patternMap = new WeakMap();
        }

        draw(ctx, w, h, driftPhase, useCache = true) {
            const { tile, pW, pH } = this.getTile(w, h, useCache);

            let pattern = useCache ? this._patternMap.get(ctx) : null;
            if (!pattern) {
                pattern = ctx.createPattern(tile, 'repeat');
                if (!pattern) return;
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
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            // Optional Rockburne folded accent plane or crisp Newman zip
            if (complexity >= 6) {
                if (Math.random() < 0.55) {
                    layers.push(new AbExLayer({
                        kind: 'zip',
                        vertical: Math.random() < 0.75,
                        pos: pick([0.382, 0.618, splitA, splitB]),
                        thickness: rand(0.012, 0.032),
                        color: chord.accent,
                        softEdgeColor: withAlpha(chord.accent, 0),
                        blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
                    }));
                } else {
                    const gx = pick([0.382, 0.618]);
                    const gy = pick([0.382, 0.618]);
                    layers.push(new AbExLayer({
                        kind: 'fold',
                        fillMode: 'solid',
                        color: chord.accent,
                        pts: [[gx, gy], [gx + rand(0.22, 0.45), gy + rand(-0.1, 0.1)], [gx + rand(0.1, 0.35), gy + rand(0.22, 0.45)]],
                        blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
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
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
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
                    blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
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
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));

            // Crisp accent bar or diagonal slice
            layers.push(new AbExLayer({
                kind: 'zip',
                vertical: Math.random() < 0.6,
                pos: pick([0.382, 0.618]),
                thickness: rand(0.015, 0.038),
                color: chord.accent,
                softEdgeColor: withAlpha(chord.accent, 0),
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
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
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
            // Primary architectural cell
            layers.push(new AbExLayer({
                kind: 'conduit',
                fillMode: 'solid',
                color: chord.primary,
                x: cellX, y: cellY, w: cellW, h: cellH,
                skew: rand(-0.025, 0.025), tilt: rand(-0.02, 0.02),
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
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
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
            // Crisp punctuation accent zip
            layers.push(new AbExLayer({
                kind: 'zip',
                vertical: true,
                pos: cellX + cellW * 0.5,
                thickness: rand(0.014, 0.03),
                color: chord.accent,
                softEdgeColor: withAlpha(chord.accent, 0),
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        return { ground: chord.ground, layers };
    }

    function buildSoftEdgeAbExScene(paletteCtx, blendProfile, complexity) {
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const archetype = pick(['rothko-stack', 'scully-bars', 'gilliam-veil']);

        // Luminous atmospheric under-ground
        layers.push(new GradientLayer({
            type: 'radial',
            centerX: 0.5, centerY: 0.5, radiusScale: 0.95,
            stops: [
                { pos: 0, color: withAlpha(chord.glow, 0.35) },
                { pos: 1, color: chord.ground }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
        }));

        if (archetype === 'rothko-stack') {
            // Authentic Mark Rothko: 2 or 3 intentionally stacked horizontal floating fields with breathing margins
            const bandCount = complexity >= 10 ? 3 : pick([2, 3]);
            const marginX = rand(0.05, 0.1);
            const bandW = 1 - marginX * 2;
            const heights = bandCount === 2
                ? [rand(0.42, 0.54), rand(0.26, 0.38)]
                : [rand(0.26, 0.34), rand(0.28, 0.38), rand(0.14, 0.22)];
            const colors = [chord.primary, chord.secondary, chord.accent];
            let cursorY = rand(0.05, 0.09);

            for (let i = 0; i < bandCount; i++) {
                const bh = heights[i];
                const col = colors[i % colors.length];
                const core = i === 0 ? chord.glow : colors[(i + 1) % colors.length];
                layers.push(new AbExLayer({
                    kind: 'rothko',
                    x: marginX,
                    y: cursorY,
                    w: bandW,
                    h: bh,
                    color: withAlpha(col, rand(0.78, 0.94)),
                    coreColor: withAlpha(core, rand(0.35, 0.65)),
                    glowColor: withAlpha(chord.glow, rand(0.22, 0.45)),
                    blendMode: 'source-over',
                    edgeBias: 'asymmetric',
                    softFlag: true,
                    vx: 0, vy: 0
                }));
                cursorY += bh + rand(0.025, 0.055);
            }
        } else if (archetype === 'scully-bars') {
            // Sean Scully / Pat Steir: structured architectural stacked bars with bleeding luminous seams
            const splitX = pick([0.382, 0.5, 0.618]);
            const leftRows = randInt(3, 5);
            const rightCols = randInt(2, 4);
            const barColors = [chord.primary, chord.secondary, chord.ground, chord.accent, chord.glow];

            // Left block: horizontal stacked bleeding bars
            for (let r = 0; r < leftRows; r++) {
                const h = 1 / leftRows;
                const c1 = barColors[r % barColors.length];
                const c2 = barColors[(r + 1) % barColors.length];
                layers.push(new AbExLayer({
                    kind: 'scullybar',
                    vertical: false,
                    x: 0, y: r * h, w: splitX, h: h * 1.04,
                    color: withAlpha(c1, 0.88),
                    midColor: withAlpha(c2, 0.42),
                    color2: withAlpha(c1, 0.85),
                    edgeFade: true,
                    blendMode: 'source-over',
                    edgeBias: 'asymmetric',
                    softFlag: true,
                    vx: 0, vy: 0
                }));
            }

            // Right block: vertical stacked bleeding bars
            const rw = (1 - splitX) / rightCols;
            for (let c = 0; c < rightCols; c++) {
                const c1 = barColors[(c + 2) % barColors.length];
                const c2 = barColors[(c + 3) % barColors.length];
                layers.push(new AbExLayer({
                    kind: 'scullybar',
                    vertical: true,
                    x: splitX + c * rw, y: 0, w: rw * 1.04, h: 1,
                    color: withAlpha(c1, 0.88),
                    midColor: withAlpha(c2, 0.45),
                    color2: withAlpha(c1, 0.84),
                    edgeFade: true,
                    blendMode: 'source-over',
                    edgeBias: 'asymmetric',
                    softFlag: true,
                    vx: 0, vy: 0
                }));
            }
        } else {
            // Sam Gilliam / Helen Frankenthaler / 1990s edge tension: generous ground + 2-3 sweeping diagonal veils + 1 crisp-to-mist horizon
            layers.push(new AbExLayer({
                kind: 'drape',
                pts: [[rand(-0.05, 0.25), -0.05], [rand(0.55, 0.88), -0.05], [rand(0.45, 0.95), 1.05], [rand(-0.05, 0.35), 1.05]],
                fillMode: 'gradient', gradType: 'linear', gradAngle: randInt(20, 70),
                stops: [
                    { pos: 0, color: 'rgba(0,0,0,0)' },
                    { pos: 0.3, color: withAlpha(chord.primary, 0.72) },
                    { pos: 0.7, color: withAlpha(chord.glow, 0.58) },
                    { pos: 1, color: 'rgba(0,0,0,0)' }
                ],
                blendMode: 'source-over', edgeBias: 'soft', softFlag: true, vx: 0, vy: 0
            }));

            layers.push(new AbExLayer({
                kind: 'bloomclip',
                vertical: false, flipSide: Math.random() < 0.5,
                v0: rand(0.32, 0.68), v1: rand(0.28, 0.72),
                cx: rand(0.25, 0.75), cy: rand(0.25, 0.75),
                radius: rand(0.48, 0.78),
                color: withAlpha(chord.secondary, 0.82),
                midColor: withAlpha(chord.glow, 0.48),
                blendMode: 'source-over', edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
            }));

            layers.push(new AbExLayer({
                kind: 'tension',
                vertical: Math.random() < 0.5, flipSide: Math.random() < 0.5,
                v0: rand(0.25, 0.75), v1: rand(0.25, 0.75),
                fadeSpan: rand(0.42, 0.75),
                color: withAlpha(chord.accent, 0.78),
                midColor: withAlpha(chord.primary, 0.38),
                blendMode: 'source-over', edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
            }));
        }

        return { ground: chord.ground, layers };
    }

    function buildSculptedScene(paletteCtx, blendProfile, complexity) {
        // Unified sculptural cutoff family per card so layers converse harmoniously instead of clashing!
        const chord = buildColorChord(paletteCtx);
        const family = pick(['wave', 'bezier', 'stepped', 'scallop', 'lens']);
        const vertical = Math.random() < 0.45;
        const count = clamp(Math.round(complexity * 0.65), 3, 7);
        const layers = [];

        // Luminous base gradient
        layers.push(new GradientLayer({
            type: 'linear',
            angle: vertical ? 90 : 0,
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 1, color: withAlpha(chord.glow, 0.45) }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        const paletteCycle = [chord.primary, chord.secondary, chord.glow, chord.accent];
        for (let i = 0; i < count; i++) {
            const t = (i + 1) / (count + 1);
            const c1 = paletteCycle[i % paletteCycle.length];
            const c2 = paletteCycle[(i + 1) % paletteCycle.length];
            const isSolid = i === count - 1 || (blendProfile === 'solidgrad' && i % 2 === 1);

            const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 1, [family]);
            // Enforce shared direction & progressive depth spacing for museum-grade composition
            layer.vertical = vertical;
            layer.tiled = false;
            layer.flipSide = true;
            layer.fillMode = isSolid ? 'solid' : 'gradient';
            layer.solidColor = c1;
            layer.gradType = 'linear';
            layer.gradAngle = vertical ? (i % 2 === 0 ? 0 : 180) : (i % 2 === 0 ? 90 : 270);
            layer.stops = [
                { pos: 0, color: withAlpha(c1, isSolid ? 1 : rand(0.75, 0.95)) },
                { pos: 1, color: withAlpha(c2, isSolid ? 1 : rand(0.45, 0.85)) }
            ];
            if (family === 'wave' || family === 'scallop') {
                layer.cutPos = clamp(t + rand(-0.06, 0.06), 0.14, 0.88);
                layer.amp = rand(0.05, 0.13);
            } else if (family === 'bezier') {
                layer.v0 = clamp(t + rand(-0.14, 0.14), 0.1, 0.9);
                layer.v1 = clamp(t + rand(-0.14, 0.14), 0.1, 0.9);
            } else if (family === 'stepped') {
                layer.stepLevels = layer.stepLevels.map((_, idx) =>
                    clamp(t + (idx / Math.max(1, layer.stepCount - 1) - 0.5) * 0.24 + rand(-0.03, 0.03), 0.1, 0.9)
                );
            }
            layers.push(layer);
        }

        return { ground: chord.ground, layers };
    }

    function buildSolidGradScene(paletteCtx, blendProfile, complexity) {
        // Curated dialogue between 1 sweeping luminous gradient field, 2-3 bold 100% solid cut-paper planes,
        // and 1-2 translucent gradient overlaps — zero muddy random stacking!
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const mainAngle = pick([0, 45, 90, 135, 180, 225, 270, 315]);

        // 1. Lush full-bleed base gradient
        layers.push(new GradientLayer({
            type: Math.random() < 0.7 ? 'linear' : 'radial',
            angle: mainAngle,
            centerX: rand(0.25, 0.75), centerY: rand(0.25, 0.75), radiusScale: 0.95,
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 0.55, color: withAlpha(chord.glow, 0.75) },
                { pos: 1, color: chord.primary }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        // 2. Bold 100% solid sculpted foreground plane (bezier, facet, or stepped)
        const cutFamily = pick(['bezier', 'facet', 'stepped', 'lens']);
        const solidPlane = createSculptedCutoffLayer(paletteCtx, 'solidgrad', 1, [cutFamily]);
        solidPlane.tiled = false;
        solidPlane.fillMode = 'solid';
        solidPlane.solidColor = chord.secondary;
        solidPlane.edgeBias = 'hard';
        layers.push(solidPlane);

        // 3. Translucent sweeping gradient veil intersecting the solid plane
        const veil = createSculptedCutoffLayer(paletteCtx, blendProfile, 2, [pick(['bezier', 'wave', 'lens'])]);
        veil.tiled = false;
        veil.fillMode = 'gradient';
        veil.gradType = 'linear';
        veil.gradAngle = (mainAngle + 90) % 360;
        veil.stops = [
            { pos: 0, color: withAlpha(chord.primary, 0.82) },
            { pos: 1, color: withAlpha(chord.accent, 0.12) }
        ];
        layers.push(veil);

        // 4. Crisp high-contrast solid accent plane or zip
        if (Math.random() < 0.55) {
            layers.push(new AbExLayer({
                kind: 'fold',
                fillMode: 'solid',
                color: chord.accent,
                pts: Math.random() < 0.5
                    ? [[0, rand(0.55, 0.85)], [rand(0.35, 0.75), rand(0.35, 0.7)], [rand(0.2, 0.6), 1], [0, 1]]
                    : [[rand(0.45, 0.78), 0], [1, 0], [1, rand(0.35, 0.75)], [rand(0.55, 0.85), rand(0.25, 0.6)]],
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        } else {
            layers.push(new AbExLayer({
                kind: 'zip',
                vertical: Math.random() < 0.7,
                pos: pick([0.382, 0.618]),
                thickness: rand(0.018, 0.045),
                color: chord.accent,
                softEdgeColor: withAlpha(chord.accent, 0),
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        // Optional 5th luminous gradient accent when complexity is higher
        if (complexity >= 10) {
            const extra = createSculptedCutoffLayer(paletteCtx, blendProfile, 4, ['lens']);
            extra.tiled = false;
            extra.fillMode = 'gradient';
            extra.stops = [
                { pos: 0, color: withAlpha(chord.glow, 0.68) },
                { pos: 1, color: 'rgba(0,0,0,0)' }
            ];
            layers.push(extra);
        }

        return { ground: chord.ground, layers };
    }

    function buildPrismScene(paletteCtx, blendProfile, complexity) {
        // Full-bleed prismatic light installation (zero tile wrap seams!):
        // overlapping off-center conic light sweeps + crisp refracted diagonal planes
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const focusX = pick([0.28, 0.382, 0.618, 0.72]);
        const focusY = pick([0.28, 0.382, 0.618, 0.72]);
        const baseAngle = randInt(0, 360);

        // 1. Full-bleed primary conic prism sweep
        layers.push(new GradientLayer({
            type: 'conic',
            angle: baseAngle,
            centerX: focusX, centerY: focusY,
            stops: [
                { pos: 0, color: chord.primary },
                { pos: 0.33, color: chord.secondary },
                { pos: 0.66, color: chord.glow },
                { pos: 1, color: chord.primary }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        // 2. Counter-conic refraction from opposing golden-ratio focal point
        layers.push(new GradientLayer({
            type: 'conic',
            angle: (baseAngle + 140) % 360,
            centerX: 1 - focusX, centerY: 1 - focusY,
            stops: [
                { pos: 0, color: withAlpha(chord.accent, 0.72) },
                { pos: 0.35, color: 'rgba(0,0,0,0)' },
                { pos: 0.68, color: withAlpha(chord.secondary, 0.62) },
                { pos: 1, color: withAlpha(chord.accent, 0.72) }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0,
            blendMode: blendProfile === 'normal' ? 'screen' : pickBlendMode(blendProfile, 1),
            edgeBias: 'asymmetric', vx: 0, vy: 0
        }));

        // 3. 1-2 crisp refracted glass facets cutting cleanly across the prism
        const facetCount = complexity >= 10 ? 2 : 1;
        for (let i = 0; i < facetCount; i++) {
            const f = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 2, ['facet', 'lens']);
            f.tiled = false;
            f.fillMode = 'gradient';
            f.gradType = 'linear';
            f.gradAngle = (baseAngle + 45 + i * 90) % 360;
            f.stops = [
                { pos: 0, color: withAlpha(i === 0 ? chord.accent : chord.glow, 0.78) },
                { pos: 1, color: withAlpha(chord.primary, 0.1) }
            ];
            f.edgeBias = 'hard';
            layers.push(f);
        }

        // 4. Crisp focal zip or radial light core
        layers.push(new AbExLayer({
            kind: 'zip',
            vertical: Math.random() < 0.65,
            pos: focusX,
            thickness: rand(0.01, 0.026),
            color: withAlpha(chord.accent, 0.9),
            softEdgeColor: withAlpha(chord.accent, 0),
            blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
        }));

        return { ground: chord.ground, layers };
    }

    function buildFlowScene(paletteCtx, blendProfile, complexity) {
        // Full-bleed atmospheric color flow (zero vertical wrap seams, zero muddy taupe!)
        const chord = buildColorChord(paletteCtx);
        const layers = [];
        const flowAngle = pick([20, 45, 70, 110, 135, 160]);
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

        // 2. Flowing full-bleed curved horizons & lenses sharing the same serene direction
        const cols = [chord.primary, chord.secondary, chord.glow, chord.accent];
        for (let i = 0; i < count; i++) {
            const layer = createSculptedCutoffLayer(paletteCtx, blendProfile, i + 1, ['bezier', 'lens', 'wave']);
            layer.tiled = false;
            layer.vertical = false;
            layer.fillMode = 'gradient';
            layer.gradType = i % 2 === 0 ? 'linear' : 'radial';
            layer.gradAngle = (flowAngle + i * 35) % 360;
            layer.stops = [
                { pos: 0, color: withAlpha(cols[i % cols.length], rand(0.58, 0.82)) },
                { pos: 0.7, color: withAlpha(cols[(i + 1) % cols.length], rand(0.28, 0.55)) },
                { pos: 1, color: 'rgba(0,0,0,0)' }
            ];
            layer.edgeBias = 'soft';
            layer.softFlag = true;
            layers.push(layer);
        }

        return { ground: chord.ground, layers };
    }

    function buildGeometricScene(paletteCtx, blendProfile, complexity) {
        // Crisp architectural geometry: zero wallpaper tiling, zero wrap seams!
        const chord = buildColorChord(paletteCtx);
        const layers = [];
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
            layer.edgeBias = 'hard';
            layers.push(layer);
        }

        return { ground: chord.ground, layers };
    }

    function buildMixedScene(paletteCtx, blendProfile, complexity) {
        // Curated multimedia gallery collage sharing ONE 5-role color chord (zero whiteout glare, zero tile seams!)
        const chord = buildColorChord(paletteCtx);
        const layers = [];

        // 1. Atmospheric base wash
        layers.push(new GradientLayer({
            type: Math.random() < 0.6 ? 'linear' : 'radial',
            angle: pick([0, 45, 90, 135, 180, 270]),
            centerX: 0.5, centerY: 0.5, radiusScale: 1.0,
            stops: [
                { pos: 0, color: chord.ground },
                { pos: 1, color: withAlpha(chord.primary, 0.55) }
            ],
            measureX: 100, measureY: 100, fullHeight: true, squareTile: false,
            alignX: 0.5, alignY: 0, blendMode: 'source-over', edgeBias: 'hard', vx: 0, vy: 0
        }));

        // 2. Sculpted gradient plane
        const sculpted = createSculptedCutoffLayer(paletteCtx, blendProfile, 1, ['bezier', 'wave', 'stepped', 'lens']);
        sculpted.tiled = false;
        sculpted.fillMode = 'gradient';
        sculpted.gradType = 'linear';
        sculpted.stops = [
            { pos: 0, color: withAlpha(chord.secondary, 0.9) },
            { pos: 1, color: withAlpha(chord.glow, 0.55) }
        ];
        layers.push(sculpted);

        // 3. Soft-edge atmospheric tension veil
        layers.push(new AbExLayer({
            kind: 'tension',
            vertical: Math.random() < 0.5, flipSide: Math.random() < 0.5,
            v0: rand(0.22, 0.78), v1: rand(0.22, 0.78),
            fadeSpan: rand(0.4, 0.7),
            color: withAlpha(chord.primary, 0.82),
            midColor: withAlpha(chord.glow, 0.35),
            blendMode: 'source-over', edgeBias: 'asymmetric', softFlag: true, vx: 0, vy: 0
        }));

        // 4. Crisp hard-edge solid counter-plane + punctuation zip
        layers.push(new AbExLayer({
            kind: 'fold',
            fillMode: 'solid',
            color: chord.accent,
            pts: Math.random() < 0.5
                ? [[rand(0.5, 0.8), 0], [1, 0], [1, rand(0.4, 0.8)], [rand(0.6, 0.85), rand(0.3, 0.7)]]
                : [[0, rand(0.5, 0.8)], [rand(0.3, 0.65), rand(0.35, 0.7)], [rand(0.2, 0.5), 1], [0, 1]],
            blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
        }));

        if (complexity >= 7) {
            layers.push(new AbExLayer({
                kind: 'zip',
                vertical: Math.random() < 0.7,
                pos: pick([0.382, 0.618]),
                thickness: rand(0.012, 0.03),
                color: chord.ground,
                softEdgeColor: withAlpha(chord.ground, 0),
                blendMode: 'source-over', edgeBias: 'hard', softFlag: false, vx: 0, vy: 0
            }));
        }

        return { ground: chord.ground, layers };
    }

    function createScene(config) {
        const paletteCtx = createPaletteContext(config.palette);
        const layerCount = clamp(Math.round(config.complexity), 2, 23);
        let layers = [];
        let ground = paletteCtx.ground;

        if (config.style === 'classic') {
            const totalSubLayers = layerCount * 2 - 1;
            for (let i = 0; i < totalSubLayers; i++) {
                layers.push(createClassicLayer(paletteCtx, config.blendMode, i, i === 0));
            }
        } else if (config.style === 'hardedge') {
            const built = buildHardEdgeAbExScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (config.style === 'softedge') {
            const built = buildSoftEdgeAbExScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (config.style === 'sculpted') {
            const built = buildSculptedScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (config.style === 'solidgrad') {
            const built = buildSolidGradScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (config.style === 'prism') {
            const built = buildPrismScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (config.style === 'flow') {
            const built = buildFlowScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (config.style === 'geometric') {
            const built = buildGeometricScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else if (config.style === 'mixed') {
            const built = buildMixedScene(paletteCtx, config.blendMode, layerCount);
            ground = built.ground;
            layers = built.layers;
        } else {
            for (let i = 0; i < layerCount; i++) {
                layers.push(createStylizedLayer(config.style, paletteCtx, config.blendMode, i));
            }
        }

        return {
            id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            style: config.style,
            palette: config.palette,
            blendMode: config.blendMode,
            ground,
            layers,
            clearCaches() {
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
                const maxDim = 1280;
                const scale = Math.min(1, maxDim / Math.max(bw, bh));
                bw = Math.max(1, Math.round(bw * scale));
                bh = Math.max(1, Math.round(bh * scale));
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
            this.canvas.width = targetW;
            this.canvas.height = targetH;

            this._syncBufferSize();
            this.renderFrame();
        }

        updateConfig(partial) {
            const prevShift = this._activeTransitionDuration || this.config.shiftDuration;
            const prevDrift = this.config.drift;
            Object.assign(this.config, partial);

            if ((prevDrift > 0) !== (this.config.drift > 0)) {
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

            if (typeof partial.edgeSoftness === 'number') {
                this._invalidateBakedBuffers();
            }

            this.renderFrame();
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
            targetCtx.globalCompositeOperation = 'source-over';
            targetCtx.globalAlpha = 1;
            targetCtx.filter = 'none';
            targetCtx.fillStyle = scene.ground;
            targetCtx.fillRect(0, 0, w, h);

            const edgeSoftness = clamp(this.config.edgeSoftness ?? 0.5, 0, 1);
            const minDim = Math.min(w, h);
            const opts = { edgeSoftness };

            // Reuse one scratch buffer when baking feathered layers (zero per-frame overhead!)
            const canFeather = SUPPORTS_CTX_FILTER && edgeSoftness > 0.04;
            let scratchCanvas = null;
            let scratchCtx = null;

            for (let i = 0; i < scene.layers.length; i++) {
                const layer = scene.layers[i];
                const featherPx = canFeather && i > 0 ? computeLayerFeather(layer, edgeSoftness, minDim) : 0;

                if (featherPx >= 2) {
                    if (!scratchCanvas) {
                        if (useCache) {
                            if (this._scratchCanvas.width !== w || this._scratchCanvas.height !== h) {
                                this._scratchCanvas.width = w;
                                this._scratchCanvas.height = h;
                            }
                            scratchCanvas = this._scratchCanvas;
                            scratchCtx = this._scratchCtx;
                        } else {
                            scratchCanvas = createOffscreen(w, h);
                            scratchCtx = scratchCanvas.getContext('2d');
                        }
                    }

                    scratchCtx.setTransform(1, 0, 0, 1, 0, 0);
                    scratchCtx.globalCompositeOperation = 'source-over';
                    scratchCtx.globalAlpha = 1;
                    scratchCtx.clearRect(0, 0, w, h);
                    layer.draw(scratchCtx, w, h, driftPhase, useCache, opts);

                    targetCtx.save();
                    targetCtx.globalCompositeOperation = layer.blendMode || 'source-over';
                    targetCtx.filter = `blur(${featherPx}px)`;
                    targetCtx.drawImage(scratchCanvas, 0, 0);
                    targetCtx.restore();
                } else {
                    layer.draw(targetCtx, w, h, driftPhase, useCache, opts);
                }
            }

            targetCtx.globalCompositeOperation = 'source-over';
            targetCtx.filter = 'none';
        }

        _ensureBakedA() {
            const drifting = this.config.drift > 0;
            const needsBake =
                this._bakedAId !== this.currentScene.id ||
                (drifting && this._bakedADrift !== this.driftPhase);
            if (!needsBake) return;

            this._renderSceneToContext(this.ctxA, this.currentScene, this.bufWidth, this.bufHeight, this.driftPhase, true);
            this._bakedAId = this.currentScene.id;
            this._bakedADrift = this.driftPhase;
        }

        _ensureBakedB() {
            if (!this.nextScene) return;
            const drifting = this.config.drift > 0;
            const needsBake =
                this._bakedBId !== this.nextScene.id ||
                (drifting && this._bakedBDrift !== this.driftPhase);
            if (!needsBake) return;

            this._renderSceneToContext(this.ctxB, this.nextScene, this.bufWidth, this.bufHeight, this.driftPhase, true);
            this._bakedBId = this.nextScene.id;
            this._bakedBDrift = this.driftPhase;
        }

        renderFrame() {
            if (!this.currentScene) return;

            this._ensureBakedA();

            this.ctx.globalCompositeOperation = 'source-over';
            this.ctx.globalAlpha = 1;
            this.ctx.drawImage(this.bufferA, 0, 0, this.width, this.height);

            if (this.isTransitioning && this.nextScene) {
                const dur = this._activeTransitionDuration || Math.max(0.2, this.config.shiftDuration);
                const eased = easeInOutCubic(clamp(this.transitionElapsed / dur, 0, 1));
                this._ensureBakedB();
                this.ctx.globalAlpha = eased;
                this.ctx.drawImage(this.bufferB, 0, 0, this.width, this.height);
                this.ctx.globalAlpha = 1;
            }
        }

        exportBlob({ width, height, mimeType = 'image/png', quality = 0.94 } = {}) {
            const targetW = Math.max(1, Math.round(width || this.cssWidth * Math.min(window.devicePixelRatio || 1, 2)));
            const targetH = Math.max(1, Math.round(height || this.cssHeight * Math.min(window.devicePixelRatio || 1, 2)));

            const outCanvas = createOffscreen(targetW, targetH);
            const outCtx = outCanvas.getContext('2d', { alpha: false });

            this._renderSceneToContext(outCtx, this.currentScene, targetW, targetH, this.driftPhase, false);

            if (this.isTransitioning && this.nextScene) {
                const dur = this._activeTransitionDuration || Math.max(0.2, this.config.shiftDuration);
                const eased = easeInOutCubic(clamp(this.transitionElapsed / dur, 0, 1));
                const nextBuf = createOffscreen(targetW, targetH);
                const nextCtx = nextBuf.getContext('2d', { alpha: false });
                this._renderSceneToContext(nextCtx, this.nextScene, targetW, targetH, this.driftPhase, false);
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
            });
        }

        destroy() {
            this._stopAllTimers();
            document.removeEventListener('visibilitychange', this._boundVisibility);
        }
    }

    global.MeditationsEngine = MeditationsEngine;
})(window);
