# Meditations

[Meditations](https://alexlitel.github.io/meditations) is a generative art experiment inspired by the credit sequences of _Painting with John_, expanded solid-color geometric abstraction, sculpted gradient cutoffs, and 1950s–1990s hard-edge and soft-edge Abstract Expressionism.

It renders entirely on HTML `<canvas>` using pre-baked offscreen buffers and zero-CPU idle holds for smooth performance, paired with a 1-bit monochrome ditherpunk interface inspired by pre-Windows 3.1 desktop environments.

By default, opening the app matches the original CSS-based version 1:1 (`Classic (Original)` pattern, `Pure Random` palette, `Normal` blend, `Hard` edge, `0.5s` hold, `2s` shift pace, `12` layers, `0%` drift).

---

## Toolbar & Keyboard Shortcuts

| Control | Shortcut | Action |
| :--- | :--- | :--- |
| **Previous (`◀`)** | `←` | Step back through recent cards (up to 15 stored in history) |
| **Pause / Play (`❚❚` / `▶`)** | `Space` | Pause or resume automatic shifting |
| **Next (`▶`)** | `→` | Step forward through history, or generate a new card at the end |
| *(Generate New)* | `N` or click canvas | Immediately generate and append a new card to the end of history |
| **Save** | `S` | Download the current frame using the selected Resolution and Format |
| **Prefs** | — | Open or close the **Meditations** preferences window |
| **Hide** | `H` | Minimize the toolbar into a compact **Meditations** icon (`Esc` or `H` restores) |

> **History limit:** Up to **15 cards** are kept in memory. Newly generated cards are always appended to the end of the list, and inactive cards automatically release their cached tile textures to keep memory and GPU usage low.

---

## Composition Options

### Pattern

| Option | Description |
| :--- | :--- |
| **Classic (Original)** *(default)* | Recreates the original generator: stacked angled hard-stop linear gradients anchored at `50% 0`, `20–100%` wide (50/50 square or `100%` tall), alternating `color → transparent` and `color → color` layers. |
| **Mixed** | Hops across all 14 pattern styles from card to card (without repeating back-to-back) while honoring your chosen Palette, Blend, Edge, and Motion settings. |
| **Atmospheric Flow** | Soft, sweeping large-scale linear and radial gradients with occasional curved/wave/organic cutoffs. |
| **Geometric** | Hard-stop gradients, multi-band stripes, diagonal/grid checkers, stepped terraces, folded facets, scallops, and lenses. |
| **Conic Prism** | Emphasizes radial and conic gradient fans with linear accents. |
| **Solid & Gradient** | Alternates bold 100% solid opaque color shards, ribbons, wedges, and sculpted cutoffs against sweeping translucent gradients. |
| **Sculpted Cutoffs** | Gradient and solid planes clipped along non-CSS boundaries: **sine waves**, **sweeping S-curves**, **scalloped arches**, **stepped terraces**, **curved two-edge lenses**, **folded facets**, and **organic islands**. |
| **Hard-Edge AbEx** | 1950s–1990s hard-edge abstraction (*Kelly*, *Herrera*, *Newman*, *Rockburne*, *Held*, *Halley*, *Heilmann*): monumental tilted planes, folded overlaps, tapering conduits, quarter-circle field cuts, and full-bleed contrasting "zips." |
| **Soft-Edge AbEx** | 1950s–1990s soft-edge & color-field abstraction (*Rothko*, *Frankenthaler*, *Louis*, *Gilliam*, *Dzubas*, *Scully*, *Steir*): hovering luminous bands, draped diagonal veils, seam-bleeding stacked bars, and one-edge-hard / one-edge-soft tension curtains. |
| **Silicon Dreams** | 1980s broadcast CRT / *Silicon Dreams* phosphor aesthetic in pure flat 2D (matching the rest of the app, with no 3D shading): deep luminous voids, flat diagonal planes, sculpted wave/lens color fields, and crisp electric zips. |
| **Global Coffeehouse** | 1990s *Global Village Coffeehouse* aesthetic in pure flat 2D: warm terracotta arches, organic kraft-paper islands, roasted espresso/ochre/sage strata, and translucent ink-wash overlays. |
| **Memphis Milano** | 1981–1986 Memphis/Milano graphic grammar: translucent and solid geometric planes, oversized arcs, skewed conduits, stepped ziggurat ribbons, and crisp graphic checker/stripe laminate tiles. |
| **Op-Art / Moiré Bands** | Bridget Riley / Vasarely-inspired kinetic geometry: wide, medium, and tight chord-locked striped bands with clean gaps, conic/radial optical bursts, and sweeping wave warps tuned for optical moiré drift. |
| **Risograph Overprint** | 1970s–1980s Swiss/Risograph spot-ink printmaking: 2–3 translucent spot-ink drums layered with slight misregistration offsets, large architectural plates, and fine halftone-like checker/stripe overprints. |

### Palette

| Option | Description |
| :--- | :--- |
| **Pure Random** *(default)* | Unconstrained RGB (`0–255`) with `0.14–0.50` alpha over a pure `#ffffff` ground (matches the original). |
| **Painterly** | Split-complementary and triadic muted-to-rich hues over warm light or deep dark grounds. |
| **Warm Dusk** | Reds, oranges, golds, and warm magentas over a cream ground. |
| **Cool Mist** | Aquas, teals, cobalts, indigos, and sea greens over a cool pale ground. |
| **Pastel Veil** | Soft high-lightness harmonious tints across the color wheel. |
| **Earth & Ochre** | Terracotta, ochre, amber, olive, sage, and slate over a linen ground. |
| **Nocturne** | Deep saturated hues over a dark midnight ground. |
| **Bauhaus Spectrum (28)** | Draws 8–15 vivid studio pigments per card from a 28-color palette (cadmium red, vermilion, tangerine, marigold, chartreuse, viridian, cyan, cobalt, Klein ultramarine, royal violet, carmine, terracotta, ivory, lamp black, and more), naturally mixing solid and translucent opacities. |
| **Albers Pigment (24)** | Draws 7–13 fine-art oil/gouache pigments per card from a 24-color palette inspired by Josef Albers and Ellsworth Kelly. |
| **Chromatic Riot** | Generates 10–18 distinct high-chroma hues spanning the full 360° wheel per card, accented with bone white and obsidian. |
| **Rothko / Scully Veil** | Deep glowing mineral and veil tones (oxblood, burnt umber, peat charcoal, ultramarine dusk, saffron glow, smoky plum, oxidized teal, warm putty) tuned for luminous stacking. |
| **Post-Painterly Studio** | 22 high-contrast 1970s–1990s gallery tones (signal red, cobalt, Kelly green, chartreuse, coral, turquoise, dusty mauve, slate, ivory, obsidian) tuned for simultaneous edge contrast. |
| **Silicon Dreams (CRT)** | 20 broadcast-era 1980s phosphor & chrome tones (CRT midnight, electric cobalt, phosphor cyan, broadcast magenta, hot coral, electric marigold, acid chartreuse, brushed chrome silver) over luminous dark voids or studio chrome. |
| **Global Village Coffeehouse** | 18 warm 1990s café/printmaking tones (espresso, roasted sienna, terracotta, mustard ochre, faded sage, muted teal, dusty plum, kraft parchment). |
| **Memphis / Milano 1983** | Playful 1980s laminate palette: pale mint, coral, lemon, cobalt, cyan, lavender, warm cream, and graphic ink black. |
| **Morandi / Alabaster** | Quiet, high-key chalky white, raw linen, warm putty, muted celadon, pale slate, dusty clay, soft taupe, and graphite. |
| **Risograph Spot Inks** | Fluorescent pink, federal blue, sunflower yellow, hunter green, bright red, teal, violet, and soy black on warm off-white paper. |
| **70s Supergraphics** | Burnt orange, harvest gold, avocado, espresso brown, rust, ochre, mustard, and warm cream. |

### Blend

| Option | Description |
| :--- | :--- |
| **Normal** *(default)* | Standard `source-over` alpha compositing. |
| **Luminous** | Mixes `screen`, `soft-light`, `lighten`, and `source-over` for glowing overlaps. |
| **Watercolor** | Emphasizes `multiply` and `darken` for soaked pigment layering. |
| **Vivid** | Mixes `overlay`, `hard-light`, `soft-light`, and `source-over` for bold contrast without neon clipping. |
| **Mix Solid Accents** | Injects crisp 100% opaque solid pigment shards and cutouts into any pattern mode. |
| **Overprint (Riso / Ink)** | Biases toward `multiply` and `darken` balanced with `source-over` so overlaps deepen like physical spot ink. |
| **Solarize / Darkroom** | Mixes sparse `difference`, `exclusion`, and `overlay` accents over `source-over` for Sabattier darkroom contrast. |

### Edge (`Hard ↔ Soft`)

Range: `0%`–`100%` (default **`0%` / `Hard`**). Updates live on the current card without generating a new one.

- **`0–12%` (`Hard`)**: Razor-sharp knife-cut boundaries on every layer (zero blur).
- **`15–35%` (`Crisp`)**: Sharp geometric clarity with subtle softening emerging on softer and asymmetric layers.
- **`40–65%` (`Mix`)**: Pairs hard-edge planes against softly feathered washes inside the same composition.
- **`70–85%` (`Soft`)**: Broadly feathered transitions across most layers.
- **`90–100%` (`Mist`)**: Deep velvety bleedouts and soak-stain atmospheres.

> Soft-edge feathering is rendered at half resolution and cached per layer during drift (rather than recomputed at full size every frame), so crossfades and idle holds stay fast.

### Randomize Composition

Click **Randomize Composition** to randomly pick new values for **Pattern**, **Palette**, **Blend**, and **Edge** (switching Preset to `Custom`) while keeping your Motion & Timing settings intact.

---

## Motion & Timing

| Slider | Range | Default | Description |
| :--- | :--- | :--- | :--- |
| **Hold Time** | `0s`–`30s` (step `0.5s`) | `0.5s` | How long each finished card sits before shifting to the next (`0s` shifts continuously). |
| **Shift Pace** | `0.5s`–`15s` (step `0.5s`) | `2s` | Duration of each cubic-eased crossfade transition. Adjusting mid-shift rescales smoothly without jumping. |
| **Layers** | `3`–`23` (step `1`) | `12` | Controls compositional density / layer count for newly generated cards. |
| **Drift** | `0%`–`100%` (step `5%`) | `0%` | Optional slow layer translation. Non-tiled layers gently oscillate so they stay framed. At `0%`, the animation loop stops completely between shifts for **0% idle CPU/GPU usage**. |
| **Preserve across presets** | Checkbox | Off | Keeps your current `Hold Time`, `Shift Pace`, `Layers`, and `Drift` values when switching presets, and persists them in `localStorage` across page reloads. |

---

## Save Image

Exports re-render the exact current frame (including any active crossfade and drift position) directly on an offscreen canvas at full target resolution.

- **Resolution presets:**
  - **Viewport** *(default)* — current display dimensions (up to 2× DPR)
  - **HD** — `1920×1080`
  - **4K** — `3840×2160`
  - **Square** — `2048×2048`
  - **Phone** — `1290×2796`
- **Formats:** **PNG** *(default)*, **JPEG**, **WebP**
- **Actions:**
  - **Save Image...** (or toolbar **Save** / `S`) — downloads `meditation-<pattern>-<palette>-<size>-<timestamp>.<ext>`
  - **Copy PNG** — copies the rendered PNG directly to the system clipboard (when supported by the browser)

---

## Suggested Combos

- **Original 1:1:** `Classic (Original)` · `Pure Random` · `Normal` · `Edge: Hard`
- **Hard-Edge Gallery:** `Hard-Edge AbEx` · `Post-Painterly Studio` · `Edge: Hard` · `Layers: 8–12`
- **Luminous Rothko / Scully:** `Soft-Edge AbEx` · `Rothko / Scully Veil` · `Edge: Mix` or `Soft` · `Layers: 6–10`
- **Sculpted Poster:** `Sculpted Cutoffs` · `Bauhaus Spectrum (28)` · `Edge: Crisp` · `Layers: 7–10`
- **Vivid Cut-Paper:** `Solid & Gradient` · `Bauhaus Spectrum (28)` · `Mix Solid Accents` · `Edge: Hard`
- **Silicon Dreams:** `Silicon Dreams` · `Silicon Dreams (CRT)` · `Normal` · `Edge: Hard (15%)` · `Layers: 8`
- **Global Coffeehouse:** `Global Coffeehouse` · `Global Village Coffeehouse` · `Normal` · `Edge: Crisp (25%)` · `Layers: 8`
- **Memphis Milano:** `Memphis Milano` · `Memphis / Milano 1983` · `Mix Solid Accents` · `Edge: Hard (0%)` · `Layers: 10`
- **Op-Art / Moiré:** `Op-Art / Moiré Bands` · `Bauhaus Spectrum (28)` · `Normal` · `Edge: Hard (0%)` · `Drift: 20%` · `Layers: 10`
- **Risograph Overprint:** `Risograph Overprint` · `Risograph Spot Inks` · `Overprint (Riso / Ink)` · `Edge: Hard (0%)` · `Layers: 9`
- **70s Supergraphics:** `Sculpted Cutoffs` · `70s Supergraphics` · `Mix Solid Accents` · `Edge: Hard (10%)` · `Layers: 8`
