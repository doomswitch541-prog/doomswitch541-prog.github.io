// === RG HQ — clock, backgrounds, theme, idle ===
// Lifted from the raccoongang clock project and stripped for static hosting:
// no /api/* calls. Background manifest is inline; weather goes straight to
// Open-Meteo from the browser. Health panel and news ticker were backend-only
// and are gone. Design system untouched (css/styles.css).

// === Static background manifest (was GET /api/backgrounds) ===
// Files live in /assets/backgrounds/. Original clock set — the two Discord
// photos are in that folder but deliberately NOT in this rotation.
const BG = '/assets/backgrounds/';
const BACKGROUND_MANIFEST = {
    day:       [BG + 'bg-day-1.png', BG + 'bg-day-2.jpg', BG + 'bg-day-3.png', BG + 'bg-day-4.jpg', BG + 'bg-day-5.jpg'],
    afternoon: [BG + 'bg-afternoon-1.jpg', BG + 'bg-afternoon-2.jpg'],
    evening:   [BG + 'bg-evening-1.jpg', BG + 'bg-evening-2.jpg', BG + 'bg-evening-3.png'],
    night:     [BG + 'bg-night-1.png', BG + 'bg-night-2.png', BG + 'bg-night-3.png', BG + 'bg-night-4.png'],
};

// === Shared Navigation ===
// SiteNavigation (the link list + the drawer) lives in js/site-nav.js, loaded ahead of this file.

function renderThemeButtons() {
    return [
        ['auto', 'Auto'], ['day', 'Day'], ['afternoon', 'Afternoon'],
        ['evening', 'Evening'], ['night', 'Night'],
    ].map(([theme, label]) => `<button data-theme="${theme}"${theme === 'auto' ? ' class="active"' : ''}>${label}</button>`).join('');
}

// === The real sky over HQ ===
// Where the sun and the moon stand right now, seen from the site's own point (the campus the weather pill reads).
// The backgrounds follow the real sun, and the home page's compass carries both, the moon in its real phase.
// Low-precision sums, good to a degree or two; the same ones the screensaver's globe uses.
const Sky = {
    RAD: Math.PI / 180,
    // the spot on the earth the sun is straight above, in degrees
    sunPoint(date = new Date()) {
        const day = (date - Date.UTC(date.getUTCFullYear(), 0, 0)) / 864e5;
        const b = 2 * Math.PI * (day - 81) / 365;
        const ahead = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);      // minutes the sun runs ahead of the clock
        const hours = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
        return { lat: 23.44 * Math.sin(b), lon: -15 * (hours - 12 + ahead / 60) };
    },
    // the spot the moon is straight above
    moonPoint(date = new Date()) {
        const R = this.RAD, d = (date - Date.UTC(2000, 0, 1, 12)) / 864e5;
        const lam = (218.316 + 13.176396 * d + 6.289 * Math.sin((134.963 + 13.064993 * d) * R)) * R;
        const beta = 5.128 * Math.sin((93.272 + 13.229350 * d) * R) * R, eps = 23.439 * R;
        const x = Math.cos(beta) * Math.cos(lam);
        const y = Math.cos(eps) * Math.cos(beta) * Math.sin(lam) - Math.sin(eps) * Math.sin(beta);
        const z = Math.sin(eps) * Math.cos(beta) * Math.sin(lam) + Math.cos(eps) * Math.sin(beta);
        const turned = 280.46061837 + 360.98564736629 * d;
        return { lat: Math.asin(z) / R, lon: (((Math.atan2(y, x) / R - turned) % 360) + 540) % 360 - 180 };
    },
    // from the site's point: compass bearing (0 = north, clockwise), height above the horizon, and whether it's past its high point
    seen(point) {
        const R = this.RAD, lat = HomeWeather.latitude * R, dec = point.lat * R, h = (HomeWeather.longitude - point.lon) * R;
        const height = Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(h));
        const bearing = Math.atan2(-Math.sin(h) * Math.cos(dec), Math.sin(dec) * Math.cos(lat) - Math.cos(dec) * Math.sin(lat) * Math.cos(h));
        return { bearing: (bearing / R + 360) % 360, height: height / R, west: Math.sin(h) > 0 };
    },
    // the angle between two of those spots as seen from the earth's middle (sun to moon: 0 = new moon, 180 = full)
    apart(a, b) {
        const R = this.RAD;
        return Math.acos(Math.max(-1, Math.min(1, Math.sin(a.lat * R) * Math.sin(b.lat * R) + Math.cos(a.lat * R) * Math.cos(b.lat * R) * Math.cos((a.lon - b.lon) * R)))) / R;
    },
};

// The sun and the moon on the home page's compass: each sits on the rim at its real bearing, faint below the horizon.
const SkyMarks = {
    init() {
        const svg = document.querySelector('.compass-svg');
        if (!svg) return;
        const make = (tag, attrs = {}) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
        const group = make('g', { class: 'sky-marks', 'aria-hidden': 'true' });
        this.sun = make('circle', { r: 4.2, class: 'sky-sun' });
        this.moon = make('g', { class: 'sky-moon' });
        this.moonLit = make('path');
        this.moon.append(make('circle', { r: 4.6 }), this.moonLit);
        group.append(this.sun, this.moon);
        svg.insertBefore(group, svg.querySelector('#hour-hand'));   // under the clock's hands
        this.update();
        setInterval(() => this.update(), 60000);
    },
    update() {
        const sunAt = Sky.sunPoint(), moonAt = Sky.moonPoint();
        const sun = Sky.seen(sunAt), moon = Sky.seen(moonAt);
        const rim = (bearing) => { const a = bearing * Sky.RAD; return [100 + 94 * Math.sin(a), 100 - 94 * Math.cos(a)]; };
        const [sx, sy] = rim(sun.bearing), [mx, my] = rim(moon.bearing);
        this.sun.setAttribute('cx', sx.toFixed(2)); this.sun.setAttribute('cy', sy.toFixed(2));
        this.sun.style.opacity = sun.height > -1 ? 1 : 0.28;
        // the lit half is drawn to the right and cut by the moon's own shadow line, then turned to face the sun's mark
        const k = Math.cos(Sky.apart(sunAt, moonAt) * Sky.RAD), r = 4.6;
        this.moonLit.setAttribute('d', `M0 ${-r}A${r} ${r} 0 0 1 0 ${r}A${(Math.abs(k) * r).toFixed(2)} ${r} 0 0 ${k > 0 ? 0 : 1} 0 ${-r}Z`);
        this.moon.setAttribute('transform', `translate(${mx.toFixed(2)} ${my.toFixed(2)}) rotate(${(Math.atan2(sy - my, sx - mx) / Sky.RAD).toFixed(1)})`);
        this.moon.style.opacity = moon.height > -1 ? 1 : 0.32;
    },
};

// === Theme Management ===
const ThemeManager = {
    currentTheme: 'auto',
    activeTheme: null,
    manifest: BACKGROUND_MANIFEST,
    rotationIndex: {},
    rotationTimer: null,
    ROTATE_MS: 10 * 60 * 1000,
    STATES: ['day', 'afternoon', 'evening', 'night'],

    init() {
        for (const s of this.STATES) this.rotationIndex[s] = 0;
        const saved = localStorage.getItem('rg-theme-mode') || 'auto';
        this.setTheme(saved);
        this.setupEventListeners();
        this.updateTimeBasedTheme();
        setInterval(() => this.updateTimeBasedTheme(), 60000);
    },

    rotateBackground(theme) {
        const layer = document.getElementById(`bg-${theme}`);
        const list = this.manifest[theme];
        if (!layer || !list || !list.length) return;

        const url = list[this.rotationIndex[theme] % list.length];
        this.rotationIndex[theme]++;

        const img = new Image();
        img.onload = () => {
            const wasActive = layer.classList.contains('active');
            if (wasActive) layer.classList.remove('active');
            layer.offsetHeight; // force reflow so the fade replays
            layer.style.backgroundImage = `url("${url}")`;
            if (wasActive || this.activeTheme === theme) {
                requestAnimationFrame(() => layer.classList.add('active'));
            }
            this.preloadNext(theme);
        };
        img.onerror = () => console.warn(`[bg] failed to load ${url}`);
        img.src = url;
    },

    preloadNext(theme) {
        const list = this.manifest[theme];
        if (!list || list.length < 2) return;
        new Image().src = list[this.rotationIndex[theme] % list.length];
    },

    applyConcreteTheme(theme) {
        const html = document.documentElement;
        this.activeTheme = theme;

        for (const s of this.STATES) {
            const layer = document.getElementById(`bg-${s}`);
            if (!layer) continue;
            layer.classList.toggle('active', s === theme);
        }
        html.setAttribute('data-theme', theme);

        const activeLayer = document.getElementById(`bg-${theme}`);
        if (activeLayer && !activeLayer.style.backgroundImage && this.manifest[theme]?.length) {
            const url = this.manifest[theme][0];
            this.rotationIndex[theme] = 1;
            activeLayer.style.backgroundImage = `url("${url}")`;
            this.preloadNext(theme);
        }

        if (this.rotationTimer) clearInterval(this.rotationTimer);
        if ((this.manifest[theme]?.length || 0) > 1) {
            this.rotationTimer = setInterval(() => this.rotateBackground(theme), this.ROTATE_MS);
        }
    },

    setTheme(mode) {
        this.currentTheme = mode;
        localStorage.setItem('rg-theme-mode', mode);

        const themeSwitch = document.getElementById('theme-switch');
        if (themeSwitch) {
            // The button says what it is (Theme) ahead of the theme it's on.
            const name = mode === 'auto' ? 'Auto' : mode.charAt(0).toUpperCase() + mode.slice(1);
            themeSwitch.innerHTML = `<span class="theme-kicker">Theme</span><span class="theme-name">${name}</span>`;
            themeSwitch.setAttribute('aria-label', `Theme: ${name}`);
            if (window.rgNavFit) window.rgNavFit();
        }
        document.querySelectorAll('.theme-menu button').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.theme === mode);
        });

        if (mode === 'auto') this.updateTimeBasedTheme();
        else if (this.STATES.includes(mode)) this.applyConcreteTheme(mode);
    },

    //   06:00–11:59 → day · 12:00–16:59 → afternoon
    //   17:00–19:59 → evening · 20:00–05:59 → night
    // Auto follows the real sun over HQ: night until it nears the horizon, day through the morning, afternoon once
    // it's past its high point, evening as it comes down to set, night again once it's well under.
    pickThemeForSun() {
        const sun = Sky.seen(Sky.sunPoint());
        if (sun.height < -6) return 'night';
        if (!sun.west) return 'day';
        return sun.height > 14 ? 'afternoon' : 'evening';
    },

    // (the old fixed hours, kept for reference)
    pickThemeForHour(hour) {
        if (hour >= 6 && hour < 12) return 'day';
        if (hour >= 12 && hour < 17) return 'afternoon';
        if (hour >= 17 && hour < 20) return 'evening';
        return 'night';
    },

    updateTimeBasedTheme() {
        if (this.currentTheme !== 'auto') return;
        const next = this.pickThemeForSun();
        if (next !== this.activeTheme) this.applyConcreteTheme(next);
    },

    setupEventListeners() {
        const themeSwitch = document.getElementById('theme-switch');
        const themeMenu = document.getElementById('theme-menu');

        if (themeSwitch && themeMenu) {
            themeSwitch.addEventListener('click', (e) => {
                e.stopPropagation();
                themeMenu.classList.toggle('active');
            });
            themeMenu.querySelectorAll('button').forEach(btn => {
                btn.addEventListener('click', () => {
                    this.setTheme(btn.dataset.theme);
                    themeMenu.classList.remove('active');
                });
            });
            document.addEventListener('click', () => themeMenu.classList.remove('active'));
        }

        // "Swap" button — rotates to the next background in the active theme.
        if (themeSwitch && !document.getElementById('bg-swap-btn')) {
            const btn = document.createElement('button');
            btn.id = 'bg-swap-btn';
            btn.className = 'btn';
            btn.title = 'Swap background';
            btn.innerHTML = '<span class="swap-icon" aria-hidden="true">⤾</span><span class="swap-label">Background</span>';
            btn.setAttribute('aria-label', 'Swap background');
            btn.addEventListener('click', (e) => { e.stopPropagation(); this.swapBackground(); });
            themeSwitch.parentElement.insertBefore(btn, themeSwitch);
        }
    },

    swapBackground() {
        const theme = this.activeTheme;
        if (!theme) return;
        const list = this.manifest[theme] || [];
        if (list.length < 2) return;
        this.rotateBackground(theme);
    }
};

// === Clock ===
const ClockManager = {
    init() {
        this.generateHourMarkers();
        this.animate();
    },

    generateHourMarkers() {
        const container = document.getElementById('hour-markers');
        if (!container) return;
        let svg = '';
        for (let i = 0; i < 60; i++) {
            const angle = i * 6;
            const isHour = i % 5 === 0;
            const innerR = isHour ? 82 : 86;
            const outerR = 88;
            const x1 = 100 + innerR * Math.sin(angle * Math.PI / 180);
            const y1 = 100 - innerR * Math.cos(angle * Math.PI / 180);
            const x2 = 100 + outerR * Math.sin(angle * Math.PI / 180);
            const y2 = 100 - outerR * Math.cos(angle * Math.PI / 180);
            const className = isHour ? 'hour-marker major' : 'hour-marker';
            svg += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${className}"/>`;
        }
        container.innerHTML = svg;
    },

    update() {
        const now = new Date();
        const hours = now.getHours();
        const minutes = now.getMinutes();
        const seconds = now.getSeconds();
        const milliseconds = now.getMilliseconds();

        const displayHours = hours % 12 || 12;
        const ampm = hours >= 12 ? 'PM' : 'AM';

        const elHours = document.getElementById('hours');
        const elMinutes = document.getElementById('minutes');
        const elSeconds = document.getElementById('seconds');
        const elAmPm = document.getElementById('ampm');
        const elDate = document.getElementById('date');

        if (elHours) elHours.textContent = String(displayHours).padStart(2, '0');
        if (elMinutes) elMinutes.textContent = String(minutes).padStart(2, '0');
        if (elSeconds) elSeconds.textContent = String(seconds).padStart(2, '0');
        if (elAmPm) elAmPm.textContent = ampm;

        if (elDate) {
            const options = { weekday: 'long', month: 'long', day: 'numeric' };
            elDate.textContent = now.toLocaleDateString('en-US', options);
        }

        this.updateAnalog(hours, minutes, seconds, milliseconds);
    },

    updateAnalog(hours, minutes, seconds, milliseconds) {
        const hourHand = document.getElementById('hour-hand');
        const minuteHand = document.getElementById('minute-hand');
        const secondHand = document.getElementById('second-hand');
        if (!hourHand || !minuteHand || !secondHand) return;

        const hourAngle = ((hours % 12) + minutes / 60) * 30;
        const minuteAngle = (minutes + seconds / 60) * 6;
        const secondAngle = (seconds + milliseconds / 1000) * 6;

        hourHand.style.transform = `rotate(${hourAngle}deg)`;
        minuteHand.style.transform = `rotate(${minuteAngle}deg)`;
        secondHand.style.transform = `rotate(${secondAngle}deg)`;
    },

    animate() {
        this.update();
        requestAnimationFrame(() => this.animate());
    }
};

// === Home Weather ===
// A fixed public point (the university campus) keeps the readout useful without
// requesting device location. Open-Meteo provides the current modelled conditions directly.
const HomeWeather = {
    latitude: 30.2122,
    longitude: -92.0200,
    refreshMs: 15 * 60 * 1000,
    conditions: {
        0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast',
        45: 'Fog', 48: 'Rime fog',
        51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
        56: 'Freezing drizzle', 57: 'Heavy freezing drizzle',
        61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
        66: 'Freezing rain', 67: 'Heavy freezing rain',
        71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
        80: 'Light showers', 81: 'Showers', 82: 'Heavy showers',
        85: 'Snow showers', 86: 'Heavy snow showers',
        95: 'Thunderstorm', 96: 'Storm + hail', 99: 'Heavy storm + hail',
    },

    // 8-point compass. Open-Meteo gives the bearing the wind blows *from*, so a
    // north wind (0°) is named "N". The label shows that source; the arrow points
    // the way the wind is actually heading (downwind = source + 180°).
    cardinal(deg) {
        const points = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
        return points[Math.round(deg / 45) % 8];
    },

    // Last good reading survives a reload, so a single Open-Meteo blip never
    // blanks the strip — we keep showing the most recent conditions instead of
    // "Weather unavailable". Coordinates stay server-side of the readout; the UI
    // only ever renders temperature, sky, and wind.
    cacheKey: 'hq-weather-last',
    attempts: 3,

    init() {
        this.pill = document.getElementById('weather');
        this.temp = document.getElementById('weather-temp');
        this.description = document.getElementById('weather-desc');
        this.windText = document.getElementById('weather-wind-text');
        this.windArrow = document.getElementById('wind-arrow');
        if (!this.pill || !this.temp || !this.description) return;

        this.pill.hidden = false;
        this.pill.removeAttribute('aria-hidden');
        this.pill.setAttribute('aria-live', 'polite');
        this.pill.title = 'HQ weather via Open-Meteo';
        this.paint(this.readCache());   // show last-good instantly, if we have it
        this.refresh();
        setInterval(() => this.refresh(), this.refreshMs);
    },

    readCache() {
        try {
            const raw = localStorage.getItem(this.cacheKey);
            const reading = raw ? JSON.parse(raw) : null;
            return reading && Number.isFinite(reading.temperature) ? reading : null;
        } catch { return null; }
    },

    hasReading() {
        return this.readCache() || this.temp.textContent !== '--°';
    },

    paint(reading) {
        if (!reading) return;
        this.temp.textContent = `${Math.round(reading.temperature)}°`;
        this.description.textContent = this.conditions[reading.code] || 'Current weather';
        if (this.windText && Number.isFinite(reading.windSpeed) && Number.isFinite(reading.windDir)) {
            const from = this.cardinal(reading.windDir);
            this.windText.textContent = `${from} ${Math.round(reading.windSpeed)}mph`;
            if (this.windArrow) this.windArrow.style.transform = `rotate(${(reading.windDir + 180) % 360}deg)`;
            this.pill.title = `Wind from the ${from} at ${Math.round(reading.windSpeed)} mph — HQ weather via Open-Meteo`;
        }
        this.pill.classList.remove('weather-unavailable');
    },

    async fetchOnce() {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        const params = new URLSearchParams({
            latitude: this.latitude,
            longitude: this.longitude,
            current: 'temperature_2m,weather_code,wind_speed_10m,wind_direction_10m',
            temperature_unit: 'fahrenheit',
            wind_speed_unit: 'mph',
            timezone: 'auto',
            forecast_days: '1',
        });
        try {
            const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, {
                signal: controller.signal,
                cache: 'no-store',
            });
            if (!response.ok) throw new Error(`Weather request failed: ${response.status}`);
            const data = await response.json();
            const temperature = Number(data.current?.temperature_2m);
            const code = Number(data.current?.weather_code);
            if (!Number.isFinite(temperature) || !Number.isFinite(code)) {
                throw new Error('Weather response was incomplete');
            }
            return {
                temperature, code,
                windSpeed: Number(data.current?.wind_speed_10m),
                windDir: Number(data.current?.wind_direction_10m),
            };
        } finally {
            clearTimeout(timeout);
        }
    },

    async refresh() {
        for (let attempt = 1; attempt <= this.attempts; attempt++) {
            try {
                const reading = await this.fetchOnce();
                this.paint(reading);
                try { localStorage.setItem(this.cacheKey, JSON.stringify({ ...reading, at: Date.now() })); } catch {}
                return;
            } catch (error) {
                if (attempt < this.attempts) {
                    await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
                    continue;
                }
                console.warn('[weather] Open-Meteo unavailable', error);
                // A blip after we already had a reading leaves the last-good one
                // on screen. Only blank out when there's genuinely nothing to show.
                if (this.hasReading()) return;
                this.temp.textContent = '--°';
                this.description.textContent = 'Weather unavailable';
                if (this.windText) this.windText.textContent = '--';
                this.pill.classList.add('weather-unavailable');
            }
        }
    },
};

// === Idle Mode (screensaver-only) ===
// Fades chrome after IDLE_MS of no input. Any input wakes. Only runs where a
// .clock-section is present.
const IdleManager = {
    IDLE_MS: 2 * 60 * 1000,
    timer: null,

    init() {
        if (!document.querySelector('.clock-section')) return;
        const wake = () => this.wake();
        const opts = { passive: true };
        ['mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel', 'scroll'].forEach(ev => {
            window.addEventListener(ev, wake, opts);
        });
        this.scheduleSleep();
    },

    scheduleSleep() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => document.body.classList.add('idle'), this.IDLE_MS);
    },

    wake() {
        if (document.body.classList.contains('idle')) document.body.classList.remove('idle');
        this.scheduleSleep();
    },
};

// === Resonance ===
// The imageflow layer: a WebGL canvas behind all content that flow-warps the real background
// photo and gives it a water reflection (/js/imageflow.js). Only on pages with the shared
// background system (.bg-layer); immersive pages are untouched. The effect switch turns it on.
function initResonance() {
    if (!document.querySelector('.bg-layer')) return;
    if (document.querySelector('canvas[data-imageflow]')) return;
    const c = document.createElement('canvas');
    c.className = 'imageflow';
    c.setAttribute('data-imageflow', '');  // WebGL flow-warp + water reflection of the real photo
    c.setAttribute('aria-hidden', 'true');
    document.body.appendChild(c);
    const s = document.createElement('script');
    s.src = '/js/imageflow.js';
    document.body.appendChild(s);
}

// === Effect switch ===
// The imageflow effect stays off, on the plain photo, until it's switched on in the pill;
// the choice is kept per browser. Turning it off takes the effect's canvas away.
const EffectSwitch = {
    KEY: 'rg-effect',
    button: null,
    isOn() { try { return localStorage.getItem(this.KEY) === 'on'; } catch { return false; } },
    init() {
        if (!document.querySelector('.bg-layer')) return;
        const navRight = document.querySelector('.nav-right');
        if (navRight && !document.getElementById('effect-switch')) {
            const b = document.createElement('button');
            b.id = 'effect-switch'; b.type = 'button'; b.className = 'btn effect-switch';
            navRight.insertBefore(b, navRight.firstChild);
            b.addEventListener('click', () => this.set(!this.isOn()));
            this.button = b;
        }
        this.set(this.isOn());
    },
    set(on) {
        try { localStorage.setItem(this.KEY, on ? 'on' : 'off'); } catch {}
        if (this.button) {
            const label = on ? 'Effect on' : 'Effect off';
            this.button.innerHTML = `<span class="fx-icon" aria-hidden="true">&#10022;</span><span class="fx-label">${label}</span>`;
            this.button.setAttribute('aria-label', label); this.button.setAttribute('aria-pressed', String(on));
        }
        if (on) initResonance();
        else document.querySelectorAll('canvas[data-imageflow]').forEach(c => c.remove());
    },
};

// === Top bar fit ===
// On a narrow screen the top bar shows every word while there's room for it. When there isn't, the least needed
// steps back first: the section on the way in a long crumb (Home / Books instead of Home / Archive / Books), then
// "4o's" in the castle link, then the theme's name (the button still says Theme and the menu marks the one that's
// on), then the word Background (the button keeps it as its name and tooltip), and last the crumb itself.
const NavFit = {
    LEVELS: 5,
    queued: false,
    init() {
        this.bar = document.querySelector('.navbar');
        if (!this.bar) return;
        const again = () => this.schedule();
        if ('ResizeObserver' in window) {
            const watch = new ResizeObserver(again);
            [this.bar, ...this.bar.children].forEach(el => watch.observe(el));
        }
        addEventListener('resize', again, { passive: true });
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(again);
        window.rgNavFit = again;
        this.fit();
    },
    schedule() {
        if (this.queued) return;
        this.queued = true;
        requestAnimationFrame(() => { this.queued = false; this.fit(); });
    },
    fit() {
        const bar = this.bar;
        if (!bar) return;
        for (let i = 1; i <= this.LEVELS; i++) bar.classList.remove('fit-' + i);
        for (let i = 1; i <= this.LEVELS && bar.scrollWidth > bar.clientWidth + 1; i++) bar.classList.add('fit-' + i);
    },
};

// === Init ===
document.addEventListener('DOMContentLoaded', () => {
    if (typeof SiteNavigation !== 'undefined') SiteNavigation.init();
    ThemeManager.init();
    if (document.getElementById('hours')) ClockManager.init();
    IdleManager.init();
    HomeWeather.init();
    SkyMarks.init();
    EffectSwitch.init();
    NavFit.init();
});
