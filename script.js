(function () {
    'use strict';

    const canvas = document.getElementById('canvas');
    const toolbar = document.getElementById('toolbar');
    const panel = document.getElementById('controls-panel');
    const toast = document.getElementById('status-toast');
    const sceneCounter = document.getElementById('scene-counter');

    const btnPrev = document.getElementById('btn-prev');
    const btnPlayPause = document.getElementById('btn-play-pause');
    const btnNext = document.getElementById('btn-next');
    const btnQuickSave = document.getElementById('btn-quick-save');
    const btnSettings = document.getElementById('btn-settings');
    const btnZen = document.getElementById('btn-zen');
    const btnFullscreen = document.getElementById('btn-fullscreen');
    const btnExitZen = document.getElementById('btn-exit-zen');
    const btnClosePanel = document.getElementById('btn-close-panel');
    const btnRandomComp = document.getElementById('btn-random-comp');
    const btnRandom = document.getElementById('btn-random');
    const btnExportDownload = document.getElementById('btn-export-download');
    const btnExportCopy = document.getElementById('btn-export-copy');

    const inputs = {
        preset: document.getElementById('preset'),
        style: document.getElementById('style'),
        palette: document.getElementById('palette'),
        blend: document.getElementById('blend'),
        edgeSoftness: document.getElementById('edge-softness'),
        complexity: document.getElementById('complexity'),
        holdTime: document.getElementById('hold-time'),
        shiftPace: document.getElementById('shift-pace'),
        drift: document.getElementById('drift'),
        preserveTiming: document.getElementById('preserve-timing'),
        exportSize: document.getElementById('export-size'),
        exportFormat: document.getElementById('export-format')
    };

    const PRESETS = {
        original: {
            label: 'Original 1:1',
            style: 'classic',
            palette: 'random',
            blend: 'normal',
            edgeSoftness: 0,
            complexity: 12,
            holdTime: 0.5,
            shiftPace: 2,
            drift: 0
        },
        'hardedge-gallery': {
            label: 'Hard-Edge Gallery',
            style: 'hardedge',
            palette: 'hardedge',
            blend: 'normal',
            edgeSoftness: 0,
            complexity: 10,
            holdTime: 3,
            shiftPace: 2.5,
            drift: 0
        },
        'rothko-scully': {
            label: 'Luminous Rothko / Scully',
            style: 'softedge',
            palette: 'rothko',
            blend: 'normal',
            edgeSoftness: 55,
            complexity: 8,
            holdTime: 4,
            shiftPace: 4,
            drift: 0
        },
        'sculpted-poster': {
            label: 'Sculpted Poster',
            style: 'sculpted',
            palette: 'spectrum',
            blend: 'normal',
            edgeSoftness: 25,
            complexity: 8,
            holdTime: 3,
            shiftPace: 3,
            drift: 0
        },
        'vivid-cutpaper': {
            label: 'Vivid Cut-Paper',
            style: 'solidgrad',
            palette: 'spectrum',
            blend: 'solidgrad',
            edgeSoftness: 0,
            complexity: 9,
            holdTime: 3,
            shiftPace: 2.5,
            drift: 0
        },
        'soak-stain': {
            label: 'Soak-Stain Atmosphere',
            style: 'softedge',
            palette: 'painterly',
            blend: 'watercolor',
            edgeSoftness: 80,
            complexity: 7,
            holdTime: 4,
            shiftPace: 4.5,
            drift: 0
        },
        'chromatic-prism': {
            label: 'Chromatic Prism',
            style: 'prism',
            palette: 'chromatic',
            blend: 'luminous',
            edgeSoftness: 15,
            complexity: 10,
            holdTime: 2.5,
            shiftPace: 3,
            drift: 0
        },
        'silicon-dreams': {
            label: 'Silicon Dreams',
            style: 'silicon',
            palette: 'silicon',
            blend: 'normal',
            edgeSoftness: 15,
            complexity: 8,
            holdTime: 3,
            shiftPace: 3,
            drift: 0
        },
        'global-coffeehouse': {
            label: 'Global Coffeehouse',
            style: 'coffeehouse',
            palette: 'coffeehouse',
            blend: 'normal',
            edgeSoftness: 25,
            complexity: 8,
            holdTime: 3.5,
            shiftPace: 3.5,
            drift: 0
        },
        'memphis-milano': {
            label: 'Memphis Milano',
            style: 'memphis',
            palette: 'memphis',
            blend: 'solidgrad',
            edgeSoftness: 0,
            complexity: 10,
            holdTime: 3,
            shiftPace: 2.5,
            drift: 0
        },
        'opart-moire': {
            label: 'Op-Art / Moir\u00e9',
            style: 'opart',
            palette: 'spectrum',
            blend: 'normal',
            edgeSoftness: 0,
            complexity: 10,
            holdTime: 4,
            shiftPace: 3,
            drift: 20
        },
        'risograph-print': {
            label: 'Risograph Overprint',
            style: 'risograph',
            palette: 'risograph',
            blend: 'overprint',
            edgeSoftness: 0,
            complexity: 9,
            holdTime: 3.5,
            shiftPace: 3,
            drift: 0
        },
        'supergraphics-70s': {
            label: '70s Supergraphics',
            style: 'sculpted',
            palette: 'supergraphics',
            blend: 'solidgrad',
            edgeSoftness: 10,
            complexity: 8,
            holdTime: 3.5,
            shiftPace: 3,
            drift: 0
        }
    };

    const TIMING_STORAGE_KEY = 'meditations:preserve-timing';

    function loadSavedTiming(reducedMotion = prefersReducedMotion) {
        try {
            const raw = localStorage.getItem(TIMING_STORAGE_KEY);
            if (!raw) return;
            const saved = JSON.parse(raw);
            if (!saved || !saved.preserve) return;

            if (inputs.preserveTiming) inputs.preserveTiming.checked = true;
            const clampToInput = (input, val, maxOverride) => {
                const min = Number(input.min);
                const max = maxOverride !== undefined ? maxOverride : Number(input.max);
                return Math.min(max, Math.max(min, val));
            };
            if (Number.isFinite(saved.complexity)) {
                const val = clampToInput(inputs.complexity, saved.complexity);
                inputs.complexity.value = String(val);
                outputs.complexity.textContent = String(val);
            }
            if (Number.isFinite(saved.holdTime)) {
                const val = clampToInput(inputs.holdTime, saved.holdTime);
                inputs.holdTime.value = String(val);
                outputs.holdTime.textContent = `${val}s`;
            }
            if (Number.isFinite(saved.shiftPace)) {
                const val = clampToInput(inputs.shiftPace, saved.shiftPace);
                inputs.shiftPace.value = String(val);
                outputs.shiftPace.textContent = `${val}s`;
            }
            if (Number.isFinite(saved.drift)) {
                const val = clampToInput(inputs.drift, saved.drift, reducedMotion ? 0 : undefined);
                inputs.drift.value = String(val);
                outputs.drift.textContent = `${val}%`;
            }
        } catch {
            // Ignore storage errors
        }
    }

    function saveTimingState() {
        try {
            if (!inputs.preserveTiming || !inputs.preserveTiming.checked) {
                localStorage.removeItem(TIMING_STORAGE_KEY);
                return;
            }
            localStorage.setItem(
                TIMING_STORAGE_KEY,
                JSON.stringify({
                    preserve: true,
                    complexity: Number(inputs.complexity.value),
                    holdTime: Number(inputs.holdTime.value),
                    shiftPace: Number(inputs.shiftPace.value),
                    drift: Number(inputs.drift.value)
                })
            );
        } catch {
            // Ignore storage errors
        }
    }

    let saveTimingTimer = null;
    function scheduleSaveTiming() {
        clearTimeout(saveTimingTimer);
        saveTimingTimer = setTimeout(saveTimingState, 300);
    }

    function markCustomPreset() {
        if (inputs.preset && inputs.preset.value !== 'custom') {
            inputs.preset.value = 'custom';
        }
    }

    let edgeTimer = null;
    let complexityTimer = null;

    function applyPreset(presetKey) {
        const p = PRESETS[presetKey];
        if (!p) return;

        clearTimeout(edgeTimer);
        clearTimeout(complexityTimer);

        const preserveTiming = Boolean(inputs.preserveTiming && inputs.preserveTiming.checked);

        inputs.style.value = p.style;
        inputs.palette.value = p.palette;
        inputs.blend.value = p.blend;
        inputs.edgeSoftness.value = String(p.edgeSoftness);
        outputs.edgeSoftness.textContent = formatEdgeLabel(p.edgeSoftness);

        if (!preserveTiming) {
            inputs.complexity.value = String(p.complexity);
            outputs.complexity.textContent = String(p.complexity);
            inputs.holdTime.value = String(p.holdTime);
            outputs.holdTime.textContent = `${p.holdTime}s`;
            inputs.shiftPace.value = String(p.shiftPace);
            outputs.shiftPace.textContent = `${p.shiftPace}s`;
            inputs.drift.value = String(p.drift);
            outputs.drift.textContent = `${p.drift}%`;
        }

        engine.updateConfig({
            style: p.style,
            palette: p.palette,
            blendMode: p.blend,
            edgeSoftness: p.edgeSoftness / 100,
            complexity: preserveTiming ? Number(inputs.complexity.value) : p.complexity,
            holdDuration: preserveTiming ? Number(inputs.holdTime.value) : p.holdTime,
            shiftDuration: preserveTiming ? Number(inputs.shiftPace.value) : p.shiftPace,
            drift: preserveTiming ? Number(inputs.drift.value) / 100 : p.drift / 100
        });
        engine.next(true);
        announce(`Preset: ${p.label}`);
    }

    const outputs = {
        edgeSoftness: document.getElementById('edge-softness-val'),
        complexity: document.getElementById('complexity-val'),
        holdTime: document.getElementById('hold-time-val'),
        shiftPace: document.getElementById('shift-pace-val'),
        drift: document.getElementById('drift-val')
    };

    function formatEdgeLabel(val) {
        if (val <= 15) return 'Hard';
        if (val <= 35) return 'Crisp';
        if (val <= 65) return 'Mix';
        if (val <= 85) return 'Soft';
        return 'Mist';
    }

    const EXPORT_PRESETS = {
        viewport: { label: 'Viewport' },
        hd: { width: 1920, height: 1080, label: 'HD' },
        '4k': { width: 3840, height: 2160, label: '4K' },
        square: { width: 2048, height: 2048, label: 'Square' },
        phone: { width: 1290, height: 2796, label: 'Phone' }
    };

    const FORMAT_EXT = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/webp': 'webp'
    };

    function syncReadouts() {
        outputs.edgeSoftness.textContent = formatEdgeLabel(Number(inputs.edgeSoftness.value));
        outputs.complexity.textContent = String(Number(inputs.complexity.value));
        outputs.holdTime.textContent = `${Number(inputs.holdTime.value)}s`;
        outputs.shiftPace.textContent = `${Number(inputs.shiftPace.value)}s`;
        outputs.drift.textContent = `${Number(inputs.drift.value)}%`;
    }

    // ---------- Respect Reduced Motion & Restore Preserved Timing ----------

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReducedMotion) {
        inputs.drift.value = '0';
        outputs.drift.textContent = '0%';
        inputs.holdTime.value = '6';
        outputs.holdTime.textContent = '6s';
        inputs.shiftPace.value = '5';
        outputs.shiftPace.textContent = '5s';
    }
    loadSavedTiming();
    syncReadouts();

    // ---------- Status Toast (Live Region) ----------

    let toastTimer = null;
    function announce(message) {
        toast.textContent = '';
        requestAnimationFrame(() => {
            toast.textContent = message;
            toast.classList.add('is-visible');
        });
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            toast.classList.remove('is-visible');
        }, 2200);
    }

    // ---------- Initialize Canvas Engine ----------

    const engine = new window.MeditationsEngine(
        canvas,
        {
            style: inputs.style.value,
            palette: inputs.palette.value,
            blendMode: inputs.blend.value,
            edgeSoftness: Number(inputs.edgeSoftness.value) / 100,
            complexity: Number(inputs.complexity.value),
            holdDuration: Number(inputs.holdTime.value),
            shiftDuration: Number(inputs.shiftPace.value),
            drift: Number(inputs.drift.value) / 100
        },
        {
            onHistoryChange({ index, total, canPrev }) {
                sceneCounter.textContent = `Card ${index + 1} / ${total}`;
                btnPrev.setAttribute('aria-disabled', canPrev ? 'false' : 'true');
            },
            onStateChange({ isPaused }) {
                btnPlayPause.dataset.state = isPaused ? 'paused' : 'playing';
                btnPlayPause.setAttribute('aria-label', isPaused ? 'Play meditation' : 'Pause meditation');
                btnPlayPause.setAttribute('title', isPaused ? 'Play (Space)' : 'Pause (Space)');
            }
        }
    );

    // ---------- Popover Fallback (for older browsers without Popover API) ----------

    const hasNativePopover = Object.hasOwn(HTMLElement.prototype, 'popover');
    let lastPanelCloseTime = 0;

    function isPanelOpen() {
        if (hasNativePopover) {
            return panel.matches(':popover-open');
        }
        return panel.classList.contains('is-open');
    }

    function closePanel() {
        if (hasNativePopover) {
            if (panel.matches(':popover-open')) {
                lastPanelCloseTime = performance.now();
                try {
                    panel.hidePopover();
                } catch {
                    // Already closed
                }
            }
        } else if (panel.classList.contains('is-open')) {
            lastPanelCloseTime = performance.now();
            panel.classList.remove('is-open');
        }
    }

    if (hasNativePopover) {
        panel.addEventListener('toggle', (e) => {
            if (e.newState === 'closed') {
                lastPanelCloseTime = performance.now();
            }
        });
    } else {
        btnSettings.addEventListener('click', (e) => {
            e.stopPropagation();
            panel.classList.toggle('is-open');
        });
        document.addEventListener('click', (e) => {
            if (isPanelOpen() && !panel.contains(e.target) && !btnSettings.contains(e.target)) {
                closePanel();
            }
        });
    }

    // ---------- Toolbar Roving Tabindex Fallback (when native focusgroup is unsupported) ----------

    if (!('focusGroup' in HTMLElement.prototype)) {
        const items = Array.from(toolbar.querySelectorAll('button'));
        items.forEach((btn, i) => {
            btn.tabIndex = i === 0 ? 0 : -1;
        });

        toolbar.addEventListener('focusin', (e) => {
            const idx = items.indexOf(e.target);
            if (idx !== -1) {
                items.forEach((btn, i) => {
                    btn.tabIndex = i === idx ? 0 : -1;
                });
            }
        });

        toolbar.addEventListener('keydown', (e) => {
            const currentIdx = items.indexOf(document.activeElement);
            if (currentIdx === -1) return;

            const rtl = getComputedStyle(toolbar).direction === 'rtl';
            let nextIdx = null;

            if (e.key === 'ArrowRight') nextIdx = (currentIdx + (rtl ? -1 : 1) + items.length) % items.length;
            else if (e.key === 'ArrowLeft') nextIdx = (currentIdx + (rtl ? 1 : -1) + items.length) % items.length;
            else if (e.key === 'Home') nextIdx = 0;
            else if (e.key === 'End') nextIdx = items.length - 1;

            if (nextIdx !== null) {
                e.preventDefault();
                items[nextIdx].focus();
            }
        });
    }

    // ---------- Image Export & Clipboard ----------

    let isExporting = false;

    function buildFilename(sizeKey, mimeType) {
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const stamp = [
            now.getFullYear(),
            pad(now.getMonth() + 1),
            pad(now.getDate()),
            '-',
            pad(now.getHours()),
            pad(now.getMinutes()),
            pad(now.getSeconds())
        ].join('');
        const ext = FORMAT_EXT[mimeType] || 'png';
        const style = engine.currentScene ? engine.currentScene.style : inputs.style.value;
        const palette = engine.currentScene ? engine.currentScene.palette : inputs.palette.value;
        return `meditation-${style}-${palette}-${sizeKey}-${stamp}.${ext}`;
    }

    async function downloadImage() {
        if (isExporting) return;
        isExporting = true;
        btnExportDownload.disabled = true;
        btnQuickSave.disabled = true;

        try {
            const sizeKey = inputs.exportSize.value;
            const preset = EXPORT_PRESETS[sizeKey] || EXPORT_PRESETS.viewport;
            const mimeType = inputs.exportFormat.value;
            const ext = (FORMAT_EXT[mimeType] || 'png').toUpperCase();

            const width = preset.width || Math.round(engine.cssWidth * Math.min(window.devicePixelRatio || 1, 2));
            const height = preset.height || Math.round(engine.cssHeight * Math.min(window.devicePixelRatio || 1, 2));

            await new Promise((r) => requestAnimationFrame(r));
            const blob = await engine.exportBlob({ width, height, mimeType });
            const actualMime = blob.type || mimeType;
            const actualExt = (FORMAT_EXT[actualMime] || ext).toUpperCase();
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = buildFilename(sizeKey, actualMime);
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);

            announce(`Saved ${preset.label} ${actualExt} (${width}\u00d7${height})`);
        } catch (err) {
            console.error('Export failed:', err);
            announce('Could not save image');
        } finally {
            isExporting = false;
            btnExportDownload.disabled = false;
            btnQuickSave.disabled = false;
        }
    }

    const canCopyImage = Boolean(
        navigator.clipboard &&
        typeof navigator.clipboard.write === 'function' &&
        typeof window.ClipboardItem === 'function'
    );

    if (!canCopyImage) {
        btnExportCopy.hidden = true;
    }

    function copyImage() {
        if (!canCopyImage || isExporting) return;
        isExporting = true;
        btnExportCopy.disabled = true;
        btnQuickSave.disabled = true;

        const sizeKey = inputs.exportSize.value;
        const preset = EXPORT_PRESETS[sizeKey] || EXPORT_PRESETS.viewport;
        const width = preset.width || Math.round(engine.cssWidth * Math.min(window.devicePixelRatio || 1, 2));
        const height = preset.height || Math.round(engine.cssHeight * Math.min(window.devicePixelRatio || 1, 2));

        let writePromise;
        try {
            const blobPromise = engine.exportBlob({ width, height, mimeType: 'image/png' });
            writePromise = navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
        } catch (err) {
            console.error('Clipboard copy failed:', err);
            announce('Clipboard copy failed');
            isExporting = false;
            btnExportCopy.disabled = false;
            btnQuickSave.disabled = false;
            return;
        }

        writePromise
            .then(() => {
                announce(`Copied ${preset.label} PNG to clipboard`);
            })
            .catch((err) => {
                console.error('Clipboard copy failed:', err);
                announce('Clipboard copy failed');
            })
            .finally(() => {
                isExporting = false;
                btnExportCopy.disabled = false;
                btnQuickSave.disabled = false;
            });
    }

    // ---------- Zen Mode ----------

    let isZenMode = false;
    function setZenMode(enabled) {
        isZenMode = Boolean(enabled);
        if (isZenMode) {
            closePanel();
            toolbar.classList.add('is-hidden');
            toolbar.setAttribute('aria-hidden', 'true');
            toolbar.inert = true;
            btnExitZen.hidden = false;
            announce('Controls hidden \u2014 press H to restore');
        } else {
            toolbar.classList.remove('is-hidden');
            toolbar.removeAttribute('aria-hidden');
            toolbar.inert = false;
            btnExitZen.hidden = true;
        }
    }

    // ---------- Event Listeners ----------

    btnPrev.addEventListener('click', () => {
        if (btnPrev.getAttribute('aria-disabled') === 'true') return;
        engine.prev();
    });

    btnPlayPause.addEventListener('click', () => {
        const paused = engine.togglePaused();
        announce(paused ? 'Paused' : 'Playing');
    });

    btnNext.addEventListener('click', () => {
        engine.next(false);
    });

    btnQuickSave.addEventListener('click', downloadImage);
    btnExportDownload.addEventListener('click', downloadImage);
    btnExportCopy.addEventListener('click', copyImage);

    // ---------- Full Screen Mode ----------

    function syncFullscreenButton() {
        if (!btnFullscreen) return;
        const isFullscreen = Boolean(document.fullscreenElement);
        btnFullscreen.setAttribute('aria-pressed', String(isFullscreen));
        btnFullscreen.setAttribute('aria-label', isFullscreen ? 'Exit full screen' : 'Enter full screen');
        btnFullscreen.title = isFullscreen ? 'Exit full screen (F)' : 'Full screen (F)';
    }

    function toggleFullscreen() {
        if (!document.fullscreenEnabled) return;
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen().catch(() => {});
        } else {
            document.exitFullscreen().catch(() => {});
        }
    }

    if (btnFullscreen) {
        if (!document.fullscreenEnabled) {
            btnFullscreen.hidden = true;
        } else {
            btnFullscreen.addEventListener('click', toggleFullscreen);
            document.addEventListener('fullscreenchange', syncFullscreenButton);
        }
    }

    btnZen.addEventListener('click', () => setZenMode(true));
    btnExitZen.addEventListener('click', () => setZenMode(false));
    btnClosePanel.addEventListener('click', closePanel);

    // Clicking the artwork generates a fresh meditation
    canvas.addEventListener('click', () => {
        if (isPanelOpen() || performance.now() - lastPanelCloseTime < 250) return;
        engine.next(true);
    });

    // Preset switcher
    inputs.preset.addEventListener('change', (e) => {
        if (e.target.value !== 'custom') {
            applyPreset(e.target.value);
        }
    });

    // Randomize the four non-preset composition parameters
    function randomizeComposition() {
        clearTimeout(edgeTimer);
        clearTimeout(complexityTimer);

        const pickOption = (select) =>
            select.options[Math.floor(Math.random() * select.options.length)].value;

        const style = pickOption(inputs.style);
        const palette = pickOption(inputs.palette);
        const blend = pickOption(inputs.blend);
        const edgeVal = Math.floor(Math.random() * 21) * 5;

        inputs.style.value = style;
        inputs.palette.value = palette;
        inputs.blend.value = blend;
        inputs.edgeSoftness.value = String(edgeVal);
        outputs.edgeSoftness.textContent = formatEdgeLabel(edgeVal);
        markCustomPreset();

        engine.updateConfig({
            style,
            palette,
            blendMode: blend,
            edgeSoftness: edgeVal / 100
        });
        engine.next(true);
        announce('Randomized composition');
    }

    if (btnRandomComp) {
        btnRandomComp.addEventListener('click', randomizeComposition);
    }
    if (btnRandom) {
        btnRandom.addEventListener('click', randomizeComposition);
    }

    // Composition settings trigger an immediate crossfade to showcase the change
    inputs.style.addEventListener('change', (e) => {
        clearTimeout(edgeTimer);
        clearTimeout(complexityTimer);
        markCustomPreset();
        engine.updateConfig({ style: e.target.value });
        engine.next(true);
    });

    inputs.palette.addEventListener('change', (e) => {
        clearTimeout(edgeTimer);
        clearTimeout(complexityTimer);
        markCustomPreset();
        engine.updateConfig({ palette: e.target.value });
        engine.next(true);
    });

    inputs.blend.addEventListener('change', (e) => {
        clearTimeout(edgeTimer);
        clearTimeout(complexityTimer);
        markCustomPreset();
        engine.updateConfig({ blendMode: e.target.value });
        engine.next(true);
    });

    inputs.edgeSoftness.addEventListener('input', (e) => {
        markCustomPreset();
        const val = Number(e.target.value);
        outputs.edgeSoftness.textContent = formatEdgeLabel(val);
        clearTimeout(edgeTimer);
        edgeTimer = setTimeout(() => {
            engine.updateConfig({ edgeSoftness: val / 100 });
        }, 130);
    });

    inputs.complexity.addEventListener('input', (e) => {
        if (!inputs.preserveTiming || !inputs.preserveTiming.checked) markCustomPreset();
        const val = Number(e.target.value);
        outputs.complexity.textContent = String(val);
        scheduleSaveTiming();
        clearTimeout(complexityTimer);
        complexityTimer = setTimeout(() => {
            engine.updateConfig({ complexity: val });
            engine.next(true);
        }, 260);
    });
    inputs.complexity.addEventListener('change', () => {
        clearTimeout(saveTimingTimer);
        saveTimingState();
    });

    inputs.holdTime.addEventListener('input', (e) => {
        if (!inputs.preserveTiming || !inputs.preserveTiming.checked) markCustomPreset();
        const val = Number(e.target.value);
        outputs.holdTime.textContent = `${val}s`;
        engine.updateConfig({ holdDuration: val });
        scheduleSaveTiming();
    });
    inputs.holdTime.addEventListener('change', () => {
        clearTimeout(saveTimingTimer);
        saveTimingState();
    });

    inputs.shiftPace.addEventListener('input', (e) => {
        if (!inputs.preserveTiming || !inputs.preserveTiming.checked) markCustomPreset();
        const val = Number(e.target.value);
        outputs.shiftPace.textContent = `${val}s`;
        engine.updateConfig({ shiftDuration: val });
        scheduleSaveTiming();
    });
    inputs.shiftPace.addEventListener('change', () => {
        clearTimeout(saveTimingTimer);
        saveTimingState();
    });

    inputs.drift.addEventListener('input', (e) => {
        if (!inputs.preserveTiming || !inputs.preserveTiming.checked) markCustomPreset();
        const val = Number(e.target.value);
        outputs.drift.textContent = `${val}%`;
        engine.updateConfig({ drift: val / 100 });
        scheduleSaveTiming();
    });
    inputs.drift.addEventListener('change', () => {
        clearTimeout(saveTimingTimer);
        saveTimingState();
    });

    if (inputs.preserveTiming) {
        inputs.preserveTiming.addEventListener('change', () => {
            clearTimeout(saveTimingTimer);
            saveTimingState();
        });
    }

    window.addEventListener('pageshow', (e) => {
        if (!e.persisted) return;
        clearTimeout(edgeTimer);
        clearTimeout(complexityTimer);
        const reducedMotionNow = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reducedMotionNow && Number(inputs.drift.value) > 0) {
            inputs.drift.value = '0';
        }
        loadSavedTiming(reducedMotionNow);
        syncReadouts();
        engine.updateConfig({
            style: inputs.style.value,
            palette: inputs.palette.value,
            blendMode: inputs.blend.value,
            edgeSoftness: Number(inputs.edgeSoftness.value) / 100,
            complexity: Number(inputs.complexity.value),
            holdDuration: Number(inputs.holdTime.value),
            shiftDuration: Number(inputs.shiftPace.value),
            drift: Number(inputs.drift.value) / 100
        });
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;

        const target = e.target;
        const isFormControl = target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName);
        if (isFormControl) return;

        if (e.key === 'Escape' && isZenMode) {
            e.preventDefault();
            setZenMode(false);
            return;
        }

        if (e.key === 'h' || e.key === 'H') {
            e.preventDefault();
            setZenMode(!isZenMode);
            return;
        }

        if (e.key === 'f' || e.key === 'F') {
            e.preventDefault();
            toggleFullscreen();
            return;
        }

        if (e.key === 's' || e.key === 'S') {
            e.preventDefault();
            downloadImage();
            return;
        }

        if (e.key === ' ' && !toolbar.contains(target) && !panel.contains(target)) {
            e.preventDefault();
            const paused = engine.togglePaused();
            announce(paused ? 'Paused' : 'Playing');
            return;
        }

        if (!toolbar.contains(target) && !panel.contains(target)) {
            if (e.key === 'ArrowRight') {
                e.preventDefault();
                engine.next(false);
            } else if (e.key === 'n' || e.key === 'N') {
                e.preventDefault();
                engine.next(true);
            } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                if (engine.prev()) {
                    announce('Previous meditation');
                }
            }
        }
    });

    // Responsive canvas sizing
    let resizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => engine.resize(), 80);
    });

    // Restore animation state when returning from bfcache
    window.addEventListener('pageshow', (e) => {
        if (e.persisted) {
            engine.resize();
            engine.renderFrame();
            if (typeof engine._onVisibilityChange === 'function') {
                engine._onVisibilityChange();
            }
        }
    });
})();
