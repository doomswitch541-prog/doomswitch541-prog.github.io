/* The day / night switch, borrowed as it is from corpus's moon-sun switch: a knob of 64 specks that walk from a pixel sun
   to a crescent moon with stars, a springy slide, a halo behind the knob by day and a moonlit edge by night, and one burst
   of weather per flip that spreads the new light out from the switch. With reduced motion it's a plain switch. Until it's
   flipped, the page follows the phone's own day or night. */
(function () {
    'use strict';
    const KEY = 'scrub-theme';
    const META = { day: '#ebeae6', night: '#0b1220' };
    const GROUND = { day: '#ebeae6', night: '#0a111e' };
    const root = document.documentElement;
    const reduce = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const cur = () => (root.getAttribute('data-theme') === 'night' ? 'night' : 'day');
    const saved = () => { try { return localStorage.getItem(KEY); } catch (e) { return null; } };

    function apply(t, keep) {
        root.setAttribute('data-theme', t);
        if (keep) { try { localStorage.setItem(KEY, t); } catch (e) {} }
        document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', META[t]));
    }

    // the knob's icon: 64 specks, a dithered pixel sun by day, a scatter that makes a crescent moon by night
    function makeIcon(canvas) {
        const S = 30, dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = S * dpr; canvas.height = S * dpr;
        const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
        let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const sun = [], moon = [], N = 64, step = 2.2;
        for (let y = -5.5; y <= 5.6; y += step) for (let x = -5.5; x <= 5.6; x += step) if (x * x + y * y <= 31) sun.push([x, y]);
        const disc = sun.length;
        for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4; for (const r of [8.7, 11]) sun.push([Math.round(Math.cos(a) * r * 2) / 2, Math.round(Math.sin(a) * r * 2) / 2]); }
        while (sun.length < N) sun.push(sun[Math.floor(rnd() * disc)]);
        const stars = [[8, -9], [10.5, -6.5], [11, -11], [6, -12], [12.5, -3], [9, -12.5], [4.5, -10], [12, -8.5]];
        while (moon.length < N - stars.length) {
            const x = (rnd() * 2 - 1) * 10, y = (rnd() * 2 - 1) * 10;
            if (x * x + y * y <= 92 && (x - 4.8) * (x - 4.8) + (y + 3.6) * (y + 3.6) > 62) moon.push([x - 1.2, y + 0.8]);
        }
        for (const s of stars) moon.push(s);
        const P = sun.map((s, i) => {
            const a = rnd() * Math.PI * 2, r = 2.5 + rnd() * 4.5, star = i >= N - stars.length;
            return { s, m: moon[i], d: rnd() * 0.28, sx: Math.cos(a) * r, sy: Math.sin(a) * r,
                ms: star ? 0.7 + rnd() * 0.5 : 0.9 + rnd() * 0.9, ma: star ? 0.55 + rnd() * 0.35 : 0.65 + rnd() * 0.35 };
        });
        let k = 0, raf = 0;
        function draw(kk) {
            g.clearRect(0, 0, S, S);
            const ink = [59 + (233 - 59) * kk, 52 + (237 - 52) * kk, 42 + (255 - 42) * kk].map(Math.round);
            for (const q of P) {
                const e = ease(clamp(kk * 1.28 - q.d)), lift = Math.sin(Math.PI * e);
                const x = 15 + q.s[0] + (q.m[0] - q.s[0]) * e + q.sx * lift, y = 15 + q.s[1] + (q.m[1] - q.s[1]) * e + q.sy * lift;
                const size = 1.8 + (q.ms - 1.8) * e, a = 1 + (q.ma - 1) * e;
                g.fillStyle = `rgba(${ink[0]},${ink[1]},${ink[2]},${a.toFixed(3)})`;
                if (e < 0.5) g.fillRect(x - size / 2, y - size / 2, size, size);
                else { g.beginPath(); g.arc(x, y, size / 2, 0, Math.PI * 2); g.fill(); }
            }
        }
        return {
            set(v) { cancelAnimationFrame(raf); k = v; draw(k); },
            go(v, D) {
                cancelAnimationFrame(raf);
                if (reduce()) return this.set(v);
                const from = k, t0 = performance.now();
                const tick = (now) => { const t = clamp((now - t0) / D); k = from + (v - from) * t; draw(k); if (t < 1) raf = requestAnimationFrame(tick); };
                raf = requestAnimationFrame(tick);
            },
        };
    }

    // the weather: the new light spreads out from the switch with a rough, glowing edge (amber sparks by day, linked
    // stars by night), the page underneath turns while it's covered, then the light lifts off the new page. Once per flip.
    function weather(fromEl, next, change) {
        if (reduce()) { change(); return Promise.resolve(); }
        return new Promise((done) => {
            const r = fromEl.getBoundingClientRect(), ox = r.left + r.width / 2, oy = r.top + r.height / 2;
            const W = window.innerWidth, H = window.innerHeight, dpr = Math.min(window.devicePixelRatio || 1, 1.5);
            const cv = document.createElement('canvas');
            cv.className = 'ms-weather';
            cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
            document.body.appendChild(cv);
            const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
            const day = next === 'day', fill = GROUND[next];
            const rim = day ? 'rgba(255,186,84,0.95)' : 'rgba(202,214,255,0.95)';
            const maxR = Math.hypot(Math.max(ox, W - ox), Math.max(oy, H - oy)) * 1.12 + 30;
            const L = 9, ph = [], amp = [], fr = [];
            for (let i = 0; i < L; i++) { ph.push(Math.random() * 6.283); amp.push((0.05 + Math.random() * 0.08) / (1 + i * 0.3)); fr.push(2 + i + Math.floor(Math.random() * 2)); }
            const toward = Math.atan2(H / 2 - oy, W / 2 - ox), n = day ? 74 : 92, parts = [];
            for (let i = 0; i < n; i++) {
                const a = toward + (Math.random() * 2 - 1) * 1.95;
                parts.push({ a, v: day ? 300 + Math.random() * 640 : 70 + Math.random() * 300, life: day ? 0.45 + Math.random() * 0.5 : 0.7 + Math.random() * 0.55,
                    dl: Math.random() * 0.2, s: day ? 0.8 + Math.random() * 1.5 : 0.6 + Math.random() * 1.2, hot: Math.random() < 0.3 });
            }
            const at = (p, t) => { const d = p.v * (1 - Math.exp(-1.7 * t)) / 1.7; return [ox + Math.cos(p.a) * d, oy + Math.sin(p.a) * d]; };
            const REVEAL = 560, FADE = 420, END = REVEAL + FADE + 380, t0 = performance.now();
            let changed = false;
            const frame = (now) => {
                const t = now - t0;
                g.clearRect(0, 0, W, H);
                const k = clamp(t / REVEAL), grow = 1 - Math.pow(1 - k, 3), R = grow * maxR;
                const alpha = t <= REVEAL ? 1 : clamp(1 - (t - REVEAL) / FADE);
                if (alpha > 0 && R > 1) {
                    g.beginPath();
                    for (let i = 0; i <= 120; i++) {
                        const th = i / 120 * 6.2832; let m = 1;
                        for (let j = 0; j < L; j++) m += amp[j] * Math.sin(fr[j] * th + ph[j] + t * 0.003 * (j % 2 ? 1 : -1));
                        const x = ox + Math.cos(th) * R * m, y = oy + Math.sin(th) * R * m;
                        if (i) g.lineTo(x, y); else g.moveTo(x, y);
                    }
                    g.closePath(); g.globalAlpha = alpha; g.fillStyle = fill; g.fill();
                    if (t < REVEAL) { g.shadowBlur = 16; g.shadowColor = rim; g.strokeStyle = rim; g.lineWidth = 1.6; g.stroke(); g.shadowBlur = 0; }
                }
                if (!changed && t >= REVEAL) { changed = true; change(); }
                g.globalAlpha = 1;
                const live = [];
                for (const p of parts) {
                    const age = t / 1000 - p.dl; if (age < 0 || age > p.life) continue;
                    const f = Math.pow(1 - age / p.life, 1.2), xy = at(p, age);
                    live.push([xy[0], xy[1], f]);
                    if (day) {
                        const back = at(p, Math.max(0, age - 0.045));
                        g.strokeStyle = p.hot ? `rgba(255,246,224,${f})` : `rgba(255,178,74,${f})`; g.lineWidth = p.s; g.lineCap = 'round';
                        g.beginPath(); g.moveTo(back[0], back[1]); g.lineTo(xy[0], xy[1]); g.stroke();
                    } else {
                        g.fillStyle = `rgba(226,232,255,${f})`; g.beginPath(); g.arc(xy[0], xy[1], p.s, 0, 6.2832); g.fill();
                    }
                }
                if (!day) {        // by night, near specks link up with faint lines, like a star map
                    g.lineWidth = 0.6;
                    for (let i = 0; i < live.length; i++) for (const j of [i + 1, i + 5]) {
                        const b = live[j]; if (!b) continue; const a = live[i], dx = a[0] - b[0], dy = a[1] - b[1];
                        if (dx * dx + dy * dy < 3600) { g.strokeStyle = `rgba(200,212,255,${(0.28 * Math.min(a[2], b[2])).toFixed(3)})`; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
                    }
                }
                if (t < END) requestAnimationFrame(frame); else { cv.remove(); if (!changed) change(); done(); }
            };
            requestAnimationFrame(frame);
        });
    }

    function start() {
        const tg = document.getElementById('theme-toggle');
        if (!tg) return;
        const icon = makeIcon(tg.querySelector('canvas'));
        const D = 700;
        const show = (t, animate) => {
            tg.dataset.mode = t === 'night' ? 'moon' : 'sun';
            tg.setAttribute('aria-checked', String(t === 'night'));
            if (animate) icon.go(t === 'night' ? 1 : 0, D); else icon.set(t === 'night' ? 1 : 0);
        };
        show(cur(), false);
        let busy = false;
        tg.addEventListener('click', () => {
            if (busy) return;
            busy = true;
            const next = cur() === 'night' ? 'day' : 'night';
            show(next, true);
            weather(tg, next, () => apply(next, true)).then(() => { busy = false; });
        });
        // until the switch is flipped, the page follows the phone's own day or night
        const mq = window.matchMedia && matchMedia('(prefers-color-scheme: dark)');
        if (mq) {
            const follow = () => {
                const s = saved();
                if (s === 'day' || s === 'night') return;
                const t = mq.matches ? 'night' : 'day';
                apply(t, false);
                show(t, true);
            };
            if (mq.addEventListener) mq.addEventListener('change', follow); else if (mq.addListener) mq.addListener(follow);
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
