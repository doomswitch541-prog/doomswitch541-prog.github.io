/* Photo Scrubber: the editor. Crop, Rotate, Cover, Undo.
   Every edit is painted into real pixels on a canvas, so a covered spot is gone from the file,
   not hidden behind a layer. The result is saved fresh, with no hidden info at all.
   Photos past 12 megapixels are edited at 12 (iPhone Safari stops canvases near 16.7). */

const MAX_PIXELS = 12_000_000;
const EMOJI = ['🙂', '😎', '🐱', '🌸'];
const EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
const $ = (id) => document.getElementById(id);

function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
}

/** Hands a canvas's memory back right away (iPhones cap the total). */
function release(c) { if (c) { c.width = 0; c.height = 0; } }

/* An emoji drawn once at 160px, then scaled: big emoji text draws unevenly across browsers. */
const glyphs = new Map();
function glyph(e) {
    if (!glyphs.has(e)) {
        const c = makeCanvas(200, 200);
        const x = c.getContext('2d');
        x.font = `160px ${EMOJI_FONT}`;
        x.textAlign = 'center';
        x.textBaseline = 'middle';
        x.fillText(e, 100, 110);
        glyphs.set(e, c);
    }
    return glyphs.get(e);
}

function paintCover(x, op) {
    const { x: rx, y: ry, w, h } = op.rect;
    if (op.style === 'black') {
        x.fillStyle = '#000';
        x.fillRect(rx, ry, w, h);
        return;
    }
    const size = Math.max(w, h) * 1.2;
    x.drawImage(glyph(op.style), rx + w / 2 - size / 2, ry + h / 2 - size / 2, size, size);
}

/** One edit applied to a canvas. Rotate and crop make a new canvas; cover paints in place unless the base must be kept. */
function applyOp(base, op, keepBase) {
    if (op.type === 'rotate') {
        const c = makeCanvas(base.height, base.width);
        const x = c.getContext('2d');
        x.translate(c.width, 0);
        x.rotate(Math.PI / 2);
        x.drawImage(base, 0, 0);
        return c;
    }
    if (op.type === 'crop') {
        const { x: rx, y: ry, w, h } = op.rect;
        const c = makeCanvas(w, h);
        c.getContext('2d').drawImage(base, rx, ry, w, h, 0, 0, w, h);
        return c;
    }
    let c = base;
    if (keepBase) {
        c = makeCanvas(base.width, base.height);
        c.getContext('2d').drawImage(base, 0, 0);
    }
    paintCover(c.getContext('2d'), op);
    return c;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Opens the editor on one clean photo. Resolves with the edited Blob, or null when nothing changed. */
export function openEditor(item, { tool: firstTool = 'cover' } = {}) {
    return new Promise((resolve) => {
        const root = $('editor');
        const view = $('ed-view');
        const stage = $('ed-stage');
        const opts = $('ed-options');
        const hint = $('ed-hint');
        const undoBtn = $('ed-undo');
        const off = new AbortController();
        const on = (el, type, fn, o = {}) => el.addEventListener(type, fn, { ...o, signal: off.signal });
        const returnFocus = document.activeElement;

        const img = new Image();
        img.src = item.url;
        img.decode().then(start, () => resolve(null));

        let source;
        let current;
        let ops = [];
        let tool = 'cover';
        let style = 'black';
        let crop = null;
        let drag = null;
        let before = false;

        function start() {
            const s = Math.min(1, Math.sqrt(MAX_PIXELS / (img.naturalWidth * img.naturalHeight)));
            source = makeCanvas(img.naturalWidth * s, img.naturalHeight * s);
            source.getContext('2d').drawImage(img, 0, 0, source.width, source.height);
            current = source;
            root.hidden = false;
            document.body.style.overflow = 'hidden';
            setTool(firstTool === 'crop' ? 'crop' : 'cover', true);
            if (firstTool === 'rotate') { push({ type: 'rotate' }); renderOptions(); }
            fitAndDraw();
            root.querySelector(`[data-tool="${firstTool}"]`).focus();
        }

        /* ---------- edits ---------- */

        function push(op) {
            ops.push(op);
            const next = applyOp(current, op, current === source);
            if (next !== current && current !== source) release(current);
            current = next;
        }

        function rebuild() {
            if (current !== source) release(current);
            let c = source;
            for (const op of ops) {
                const next = applyOp(c, op, c === source);
                if (next !== c && c !== source) release(c);
                c = next;
            }
            current = c;
        }

        const fullCrop = () => ({ x: 0, y: 0, w: current.width, h: current.height });
        const cropChanged = () => crop && (crop.x > 0 || crop.y > 0 || crop.w < current.width || crop.h < current.height);

        function commitCrop() {
            if (tool !== 'crop' || !cropChanged()) return;
            const r = { x: Math.round(crop.x), y: Math.round(crop.y), w: Math.round(crop.w), h: Math.round(crop.h) };
            r.w = Math.min(r.w, current.width - r.x);
            r.h = Math.min(r.h, current.height - r.y);
            push({ type: 'crop', rect: r });
            crop = fullCrop();
        }

        function undo() {
            if (tool === 'crop' && cropChanged()) crop = fullCrop();
            else if (ops.length) { ops.pop(); rebuild(); if (tool === 'crop') crop = fullCrop(); }
            fitAndDraw();
        }

        /* ---------- tools ---------- */

        function setTool(t, first = false) {
            if (t === tool && !first) return;
            commitCrop();
            tool = t;
            crop = t === 'crop' ? fullCrop() : null;
            for (const b of root.querySelectorAll('[data-tool="crop"], [data-tool="cover"]')) b.setAttribute('aria-pressed', String(b.dataset.tool === t));
            stage.classList.toggle('cover', t === 'cover');
            renderOptions();
            fitAndDraw();
        }

        function option(label, pressed, fn, cls = '') {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'ed-opt ' + cls;
            if (pressed !== null) b.setAttribute('aria-pressed', String(pressed));
            if (label instanceof Node) b.append(label); else b.textContent = label;
            b.addEventListener('click', fn);
            return b;
        }

        function renderOptions() {
            const list = [];
            if (tool === 'cover') {
                hint.textContent = 'Drag over anything to cover it for good.';
                const sw = document.createElement('span');
                sw.className = 'swatch';
                const black = document.createDocumentFragment();
                black.append(sw, 'Black');
                list.push(option(black, style === 'black', () => { style = 'black'; renderOptions(); }));
                for (const e of EMOJI) {
                    const b = option(e, style === e, () => { style = e; renderOptions(); }, 'emoji');
                    b.setAttribute('aria-label', 'Cover with ' + e);
                    list.push(b);
                }
            } else {
                hint.textContent = 'Drag the corners, or drag a new box.';
                if (current && current.height / current.width >= 1.9) {
                    list.push(option('Cut off the top bar', null, () => {
                        const y = Math.round(current.height * 0.06);
                        crop = { x: crop.x, y, w: crop.w, h: crop.y + crop.h - y };
                        fitAndDraw();
                    }));
                }
            }
            opts.replaceChildren(...list);
            undoBtn.disabled = !ops.length && !cropChanged();
        }

        /* ---------- drawing ---------- */

        // what's on screen: the photo as edited so far, or the original while Before is held
        const onScreen = () => (before ? source : current);

        function fitAndDraw() {
            const shown = onScreen();
            const pad = 16;
            const sw = Math.max(50, stage.clientWidth - pad * 2);
            const sh = Math.max(50, stage.clientHeight - pad);
            const scale = Math.min(sw / shown.width, sh / shown.height);
            const cssW = Math.max(1, Math.floor(shown.width * scale));
            const cssH = Math.max(1, Math.floor(shown.height * scale));
            const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
            view.width = Math.round(cssW * dpr);
            view.height = Math.round(cssH * dpr);
            view.style.width = cssW + 'px';
            view.style.height = cssH + 'px';
            draw();
        }

        function draw() {
            const x = view.getContext('2d');
            x.setTransform(1, 0, 0, 1, 0, 0);
            x.imageSmoothingQuality = 'high';
            x.drawImage(onScreen(), 0, 0, view.width, view.height);
            undoBtn.disabled = !ops.length && !cropChanged();
            if (before) return;
            const k = view.width / current.width;
            if (drag && drag.kind === 'cover') {
                x.save();
                x.scale(k, k);
                paintCover(x, { rect: normRect(drag), style });
                x.restore();
            }
            if (tool === 'crop' && crop) {
                const r = { x: crop.x * k, y: crop.y * k, w: crop.w * k, h: crop.h * k };
                x.fillStyle = 'rgba(0, 0, 0, 0.58)';
                x.fillRect(0, 0, view.width, r.y);
                x.fillRect(0, r.y + r.h, view.width, view.height - r.y - r.h);
                x.fillRect(0, r.y, r.x, r.h);
                x.fillRect(r.x + r.w, r.y, view.width - r.x - r.w, r.h);
                const d = Math.min(window.devicePixelRatio || 1, 2.5);
                x.strokeStyle = 'rgba(255, 255, 255, 0.35)';
                x.lineWidth = d;
                x.beginPath();
                for (let i = 1; i < 3; i++) {
                    x.moveTo(r.x + (r.w * i) / 3, r.y); x.lineTo(r.x + (r.w * i) / 3, r.y + r.h);
                    x.moveTo(r.x, r.y + (r.h * i) / 3); x.lineTo(r.x + r.w, r.y + (r.h * i) / 3);
                }
                x.stroke();
                x.strokeStyle = '#fff';
                x.lineWidth = 1.5 * d;
                x.strokeRect(r.x, r.y, r.w, r.h);
                x.lineWidth = 4 * d;
                const L = Math.min(22 * d, r.w / 3, r.h / 3);
                x.beginPath();
                for (const [cx, cy, sx, sy] of [[r.x, r.y, 1, 1], [r.x + r.w, r.y, -1, 1], [r.x, r.y + r.h, 1, -1], [r.x + r.w, r.y + r.h, -1, -1]]) {
                    x.moveTo(cx + sx * L, cy); x.lineTo(cx, cy); x.lineTo(cx, cy + sy * L);
                }
                x.stroke();
            }
        }

        /* ---------- touch and mouse ---------- */

        function toImage(e) {
            const r = view.getBoundingClientRect();
            return {
                x: clamp(((e.clientX - r.left) / r.width) * current.width, 0, current.width),
                y: clamp(((e.clientY - r.top) / r.height) * current.height, 0, current.height),
                perCss: current.width / r.width,
            };
        }

        function normRect(d) {
            return { x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1), w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0) };
        }

        on(view, 'pointerdown', (e) => {
            if (before || e.button > 0) return;
            const p = toImage(e);
            view.setPointerCapture(e.pointerId);
            if (tool === 'cover') {
                drag = { kind: 'cover', x0: p.x, y0: p.y, x1: p.x, y1: p.y, perCss: p.perCss };
            } else {
                const reach = 30 * p.perCss;
                const corners = { tl: [crop.x, crop.y], tr: [crop.x + crop.w, crop.y], bl: [crop.x, crop.y + crop.h], br: [crop.x + crop.w, crop.y + crop.h] };
                const near = Object.entries(corners).find(([, [cx, cy]]) => Math.hypot(p.x - cx, p.y - cy) <= reach);
                if (near) drag = { kind: 'corner', corner: near[0], start: { ...crop }, perCss: p.perCss };
                else if (p.x > crop.x && p.x < crop.x + crop.w && p.y > crop.y && p.y < crop.y + crop.h) drag = { kind: 'move', dx: p.x - crop.x, dy: p.y - crop.y };
                else drag = { kind: 'new', x0: p.x, y0: p.y, perCss: p.perCss };
            }
            e.preventDefault();
        });

        on(view, 'pointermove', (e) => {
            if (!drag) return;
            const p = toImage(e);
            const min = 40 * p.perCss;
            if (drag.kind === 'cover') { drag.x1 = p.x; drag.y1 = p.y; }
            else if (drag.kind === 'move') {
                crop.x = clamp(p.x - drag.dx, 0, current.width - crop.w);
                crop.y = clamp(p.y - drag.dy, 0, current.height - crop.h);
            } else if (drag.kind === 'corner') {
                const s = drag.start;
                let left = s.x; let top = s.y; let right = s.x + s.w; let bottom = s.y + s.h;
                if (drag.corner.includes('l')) left = clamp(p.x, 0, right - min);
                if (drag.corner.includes('r')) right = clamp(p.x, left + min, current.width);
                if (drag.corner.includes('t')) top = clamp(p.y, 0, bottom - min);
                if (drag.corner.includes('b')) bottom = clamp(p.y, top + min, current.height);
                crop = { x: left, y: top, w: right - left, h: bottom - top };
            } else if (drag.kind === 'new') {
                const r = normRect({ x0: drag.x0, y0: drag.y0, x1: p.x, y1: p.y });
                if (r.w >= min && r.h >= min) crop = r;
            }
            draw();
        });

        const endDrag = () => {
            if (!drag) return;
            if (drag.kind === 'cover') {
                const r = normRect(drag);
                const min = 8 * drag.perCss;
                if (r.w >= min && r.h >= min) push({ type: 'cover', rect: { x: Math.floor(r.x), y: Math.floor(r.y), w: Math.ceil(r.w), h: Math.ceil(r.h) }, style });
            }
            drag = null;
            draw();
        };
        on(view, 'pointerup', endDrag);
        on(view, 'pointercancel', endDrag);

        /* ---------- buttons ---------- */

        for (const b of root.querySelectorAll('[data-tool]')) {
            on(b, 'click', () => {
                if (b.dataset.tool === 'rotate') {
                    commitCrop();
                    push({ type: 'rotate' });
                    if (tool === 'crop') crop = fullCrop();
                    renderOptions();
                    fitAndDraw();
                } else setTool(b.dataset.tool);
            });
        }

        const beforeBtn = $('ed-before');
        const showBefore = (v) => { if (before !== v && source) { before = v; fitAndDraw(); } };
        on(beforeBtn, 'pointerdown', () => showBefore(true));
        for (const t of ['pointerup', 'pointerleave', 'pointercancel']) on(beforeBtn, t, () => showBefore(false));
        on(beforeBtn, 'keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); showBefore(true); } });
        on(beforeBtn, 'keyup', () => showBefore(false));

        on(undoBtn, 'click', undo);

        function close(result) {
            off.abort();
            root.hidden = true;
            document.body.style.overflow = '';
            if (current && current !== source) release(current);
            release(source);
            if (returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
            resolve(result);
        }

        on($('ed-cancel'), 'click', () => close(null));
        on($('ed-done'), 'click', () => {
            commitCrop();
            if (!ops.length) { close(null); return; }
            const type = item.format === 'png' ? 'image/png' : 'image/jpeg';
            current.toBlob((blob) => close(blob), type, 0.95);
        });

        on(document, 'keydown', (e) => {
            if (e.key === 'Escape') close(null);
            else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
        });
        on(window, 'resize', () => { if (source) fitAndDraw(); });
    });
}
