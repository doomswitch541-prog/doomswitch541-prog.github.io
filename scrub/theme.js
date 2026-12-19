/* The day / night switch: a glass capsule with a little sky in it. By day a glowing sun sits in a blue sky with two
   clouds. Flip it and the sun crosses the capsule, the sky runs through dusk, and a cratered moon comes out with the
   stars (all of that is CSS on :root[data-theme], in scrub.css, so it's right before any script runs).
   The page turns with it: the new light spreads out from the switch in a soft-edged circle (a view transition), so the
   photos, the list and the buttons stay on screen the whole way. Browsers without view transitions, and reduced
   motion, switch in place. Until it's flipped, the page follows the phone's own day or night.
   It began as corpus's moon and sun switch; the sliding knob and the light that spreads from it come from there. */
(function () {
    'use strict';
    const KEY = 'scrub-theme';
    const META = { day: '#ebeae6', night: '#0b1220' };
    const GROUND = { day: '235,234,230', night: '10,17,30' };    // each page's ground color, for the circle's soft edge
    const GLOW = { day: '255,214,140', night: '255,168,120' };   // sunrise gold, sunset amber
    const D = 780;                                                // one page turn, ms
    const root = document.documentElement;
    const reduce = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
    const ease = (t) => 1 - (1 - t) * (1 - t);
    const cur = () => (root.getAttribute('data-theme') === 'night' ? 'night' : 'day');
    const saved = () => { try { return localStorage.getItem(KEY); } catch (e) { return null; } };

    function apply(t, keep) {
        root.setAttribute('data-theme', t);
        if (keep) { try { localStorage.setItem(KEY, t); } catch (e) {} }
        document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', META[t]));
    }

    // the soft edge of the turning circle, drawn just inside it: the page being left fades off into the new one, with
    // a line of low sun along it
    function paintEdge(cv, x, y, R, t, prev, next) {
        const g = cv.getContext('2d');
        g.clearRect(0, 0, cv.clientWidth, cv.clientHeight);
        const w = Math.min(34 + R * 0.09, R), fade = t > 0.8 ? 1 - (t - 0.8) / 0.2 : 1;
        if (w < 1 || fade <= 0) return;
        let grad = g.createRadialGradient(x, y, R - w, x, y, R);
        grad.addColorStop(0, `rgba(${GROUND[prev]},0)`);
        grad.addColorStop(0.55, `rgba(${GROUND[prev]},${(0.42 * fade).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${GROUND[prev]},${(0.96 * fade).toFixed(3)})`);
        g.fillStyle = grad;
        g.beginPath(); g.arc(x, y, R + 3, 0, 6.2832); g.arc(x, y, R - w, 0, 6.2832, true); g.fill();
        grad = g.createRadialGradient(x, y, R - w, x, y, R);
        grad.addColorStop(0, `rgba(${GLOW[next]},0)`);
        grad.addColorStop(0.62, `rgba(${GLOW[next]},${(0.28 * fade).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${GLOW[next]},0)`);
        g.fillStyle = grad;
        g.beginPath(); g.arc(x, y, R, 0, 6.2832); g.arc(x, y, R - w, 0, 6.2832, true); g.fill();
    }

    // turn the page from the switch outward. The circle starts fast, so the switch is inside the new page from the
    // first frame, and it runs a little past the far corner so its edge never lingers on screen.
    function turn(tg, next) {
        const prev = next === 'night' ? 'day' : 'night';
        const r = tg.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
        const W = window.innerWidth, H = window.innerHeight;
        const maxR = (Math.hypot(Math.max(x, W - x), Math.max(y, H - y)) + 8) * 1.12;
        let cv = null;
        root.classList.add('theme-turn');
        const vt = document.startViewTransition(() => {
            apply(next, true);
            const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
            cv = document.createElement('canvas');
            cv.className = 'ms-light';
            cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
            cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
            document.body.appendChild(cv);
        });
        vt.ready.then(() => {
            const frames = [], N = 30;
            for (let i = 0; i <= N; i++) frames.push({ clipPath: `circle(${(ease(i / N) * maxR).toFixed(1)}px at ${x}px ${y}px)` });
            // the circle and its soft edge step together, frame by frame, so the edge never drifts off the circle
            const anim = root.animate(frames, { duration: D, easing: 'linear', fill: 'both', pseudoElement: '::view-transition-new(root)' });
            anim.pause();
            const t0 = performance.now();
            const draw = (now) => {
                const t = clamp((now - t0) / D);
                anim.currentTime = t * D;
                if (cv) paintEdge(cv, x, y, ease(t) * maxR, t, prev, next);
                if (t < 1) requestAnimationFrame(draw); else anim.finish();
            };
            draw(t0);
        }, () => {});
        const done = () => { root.classList.remove('theme-turn'); if (cv) cv.remove(); };
        return vt.finished.then(done, done);
    }

    function start() {
        const tg = document.getElementById('theme-toggle');
        if (!tg) return;
        const show = (t) => tg.setAttribute('aria-checked', String(t === 'night'));
        show(cur());
        let busy = false, duskTimer = 0;
        const dusk = () => {            // the little sky inside the capsule passes through dusk on its way
            tg.classList.remove('turning'); void tg.offsetWidth; tg.classList.add('turning');
            clearTimeout(duskTimer); duskTimer = setTimeout(() => tg.classList.remove('turning'), 900);
        };
        tg.addEventListener('click', () => {
            if (busy) return;
            const next = cur() === 'night' ? 'day' : 'night';
            show(next);
            if (reduce()) { apply(next, true); return; }
            dusk();
            if (!document.startViewTransition) { apply(next, true); return; }
            busy = true;
            turn(tg, next).then(() => { busy = false; });
        });
        // until the switch is flipped, the page follows the phone's own day or night
        const mq = window.matchMedia && matchMedia('(prefers-color-scheme: dark)');
        if (mq) {
            const follow = () => {
                const s = saved();
                if (s === 'day' || s === 'night') return;
                const t = mq.matches ? 'night' : 'day';
                apply(t, false);
                show(t);
            };
            if (mq.addEventListener) mq.addEventListener('change', follow); else if (mq.addListener) mq.addListener(follow);
        }
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
