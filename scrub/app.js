/* Photo Scrubber: the screens.
   Pick photos → see what's hidden in them (and crop, rotate or cover first if you like)
   → Clean: the hidden info comes off, one kind at a time → save or send the clean copies.
   Everything happens right here in the browser. Nothing is uploaded anywhere:
   the page's own rules (connect-src 'none') block every connection. */

import { cleanFile } from './clean.js';
import { openEditor } from './editor.js';
import { startTour } from './tour.js';

const LABELS = {
    location: 'Where it was taken',
    date: 'When it was taken',
    camera: 'Which phone or camera took it',
    thumbnail: 'A hidden small copy of the photo',
    extra: 'Hidden extras tacked on the end',
    ai: 'AI labels and prompts',
    history: 'Editing history',
    notes: 'Hidden text notes',
    other: 'Other hidden app data',
    name: 'The date in the file name',
};

/* The orange date-stamp words drawn on the photo, one per kind it found. */
const STAMPS = {
    location: 'LOCATION',
    date: 'DATE & TIME',
    camera: 'PHONE MODEL',
    thumbnail: 'HIDDEN COPY',
    extra: 'EXTRAS',
    ai: 'AI LABEL',
    history: 'EDIT HISTORY',
    notes: 'NOTES',
    other: 'APP DATA',
    name: 'DATED NAME',
};

const SOURCES = { iphone: 'an iPhone', ipad: 'an iPad', android: 'an Android phone', camera: 'a camera' };

const REASONS = {
    heif: "HEIC photos can't be cleaned here yet.",
    gif: "GIFs can't be cleaned here yet.",
    unknown: "this kind of file can't be cleaned here.",
    broken: 'it looks damaged, so it was left alone.',
};

const STEP = 170; // ms between one kind coming off and the next
const still = matchMedia('(prefers-reduced-motion: reduce)');

const ua = navigator.userAgent;
const IOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const ANDROID = /Android/.test(ua);

const $ = (id) => document.getElementById(id);
const screens = ['home', 'working', 'results'];

let items = [];
let usedNames = new Set();
let fromSample = false;
let phase = 'found'; // found → cleaning → clean
let finishTimer = 0;

/* ---------- screens ---------- */

function show(id) {
    for (const s of screens) $(s).hidden = s !== id;
    window.scrollTo(0, 0);
    const title = $(id).querySelector('h1');
    if (title && id !== 'home') title.focus({ preventScroll: true });
    watchDock();
}

const ICON_CLEAN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3c.6 4 2.6 6 6.5 6.8-3.9.8-5.9 2.8-6.5 6.8-.6-4-2.6-6-6.5-6.8C9.4 9 11.4 7 12 3Z"/><path d="M19 15.5c.3 1.6 1 2.3 2.5 2.6-1.5.3-2.2 1-2.5 2.6-.3-1.6-1-2.3-2.5-2.6 1.5-.3 2.2-1 2.5-2.6Z"/></svg>';
const ICON_SAVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="m7.5 9.5 4.5 4.5 4.5-4.5"/><path d="M4 15v3a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-3"/></svg>';

/* ---------- the dock: the page's main action, close at hand whenever its real button is out of view ---------- */

const dock = $('dock');
const dockGo = $('dock-go');
const dockSample = $('dock-sample');
let dockTarget = null;
let targetSeen = true;
// the screen's title rides in the dock above its button: "Clean your photos" above Choose photos, and once it's
// clean, "Photo cleaned" above Save
const dockWatch = new IntersectionObserver((entries) => {
    for (const e of entries) targetSeen = e.isIntersecting;
    syncDock();
}, { threshold: 0.5 });

function watchDock() {
    dockWatch.disconnect();
    dockTarget = !$('home').hidden ? $('choose') : !$('results').hidden && !$('go').hidden ? $('go') : null;
    targetSeen = true;
    if (dockTarget) dockWatch.observe(dockTarget);
    syncDock();
}

function syncDock() {
    const home = dockTarget === $('choose');
    const on = !!dockTarget && !targetSeen;
    dock.classList.toggle('show', on);
    dock.inert = !on;
    document.body.classList.toggle('dock-on', !!dockTarget);
    dockSample.hidden = !home;
    if (home) dockGo.innerHTML = $('choose').querySelector('svg').outerHTML + '<span>Choose photos</span>';
    else if (dockTarget) dockGo.innerHTML = $('go').innerHTML;
    dockGo.disabled = !home && $('go').disabled;
    dockGo.classList.toggle('ready', !home && $('go').classList.contains('ready'));
    const ready = !home && !!dockTarget && $('results').dataset.phase === 'clean' && $('go').classList.contains('ready');
    const head = home || ready;
    dock.classList.toggle('has-head', head);
    dock.classList.toggle('home-head', home && head);
    $('dock-head').setAttribute('aria-hidden', String(!head));
    if (head) {
        $('dock-lock').hidden = !home;
        $('dock-tick').hidden = home;
        // before a photo is picked the strip says what to do and what happens; after cleaning, that it's ready
        $('dock-title').textContent = home ? 'Choose a photo to clean' : $('r-title').textContent.replace(/\s*✓$/, '');
        $('dock-desc').hidden = !home;
        $('dock-sub').hidden = home;
        if (home && !$('dock-desc').childNodes.length) {
            const safe = document.createElement('b');
            safe.textContent = 'Nothing is uploaded.';
            $('dock-desc').append('See the location, phone and date hidden inside it, then take them out. ', safe);
        }
        if (!home) $('dock-sub').textContent = /^Download/.test($('go').textContent.trim()) ? 'Ready to download' : 'Ready to save';
    }
}

// the footer keeps room for the dock at whatever height it is right now (its header can be one line or three)
new ResizeObserver(() => document.body.style.setProperty('--dock-room', dock.offsetHeight + 'px')).observe(dock);

dockGo.addEventListener('click', () => (dockTarget === $('choose') ? $('picker').click() : $('go').click()));
dockSample.addEventListener('click', () => $('sample').click());

function reset() {
    clearTimeout(finishTimer);
    for (const it of items) { if (it.url) URL.revokeObjectURL(it.url); if (it.thumbUrl) URL.revokeObjectURL(it.thumbUrl); }
    items = [];
    usedNames = new Set();
    $('saved').textContent = '';
}

/** A plain phone-style name like IMG_4821.jpg, different for every file in a batch. */
function plainName(ext) {
    const r = new Uint32Array(1);
    let n;
    do {
        crypto.getRandomValues(r);
        n = `IMG_${1000 + (r[0] % 9000)}.${ext}`;
    } while (usedNames.has(n));
    usedNames.add(n);
    return n;
}

const plural = (n, one, many) => (n === 1 ? one : many);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

function noun(list) {
    const videos = list.filter((i) => i.video).length;
    if (videos === list.length) return plural(list.length, 'video', 'videos');
    if (videos === 0) return plural(list.length, 'photo', 'photos');
    return 'files';
}

function joinWords(list) {
    if (list.length < 2) return list[0] || '';
    return list.slice(0, -1).join(', ') + ' and ' + list.at(-1);
}

/* ---------- reading the files ---------- */

async function processFiles(list, sample = false) {
    const files = [...list].filter(Boolean);
    if (!files.length) return;
    reset();
    fromSample = sample;
    show('working');
    for (let i = 0; i < files.length; i++) {
        $('working-text').textContent = files.length > 1 ? `Reading ${i + 1} of ${files.length}…` : 'Reading…';
        const f = files[i];
        // the real work, timed: read what's inside, write the clean copy, read the clean copy again to check it
        const t0 = performance.now();
        const r = await cleanFile(f, f.name || '');
        const ms = performance.now() - t0;
        if (r.ok) {
            const file = new File([r.blob], plainName(r.ext), { type: r.type, lastModified: Date.now() });
            items.push({ ...r, ms, before: f.size, file, url: URL.createObjectURL(file), thumbUrl: r.thumb ? URL.createObjectURL(r.thumb) : '' });
        } else {
            items.push({ ok: false, reason: r.reason });
        }
    }
    const anything = items.some((i) => i.ok && i.removed.length);
    phase = anything ? 'found' : 'clean';
    render();
    show('results');
}

/* ---------- the found / clean screen ---------- */

function tickIcon() {
    return '<span class="tick" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="m7.4 12.4 3.1 3.1 6.1-6.6"/></svg></span>';
}

function render() {
    const results = $('results');
    const good = items.filter((i) => i.ok);
    const bad = items.filter((i) => !i.ok);
    const removed = new Set(good.flatMap((i) => i.removed));
    const kinds = Object.keys(LABELS).filter((k) => removed.has(k));
    const what = noun(good);
    const one = good.length === 1;
    const clean = phase !== 'found';
    const done = phase === 'clean';
    results.dataset.phase = phase;
    results.style.setProperty('--n', kinds.length);

    // title
    let title;
    if (!good.length) title = bad.length === 1 ? "Couldn't clean this one" : "Couldn't clean these";
    else if (!kinds.length) title = 'Already clean ✓';
    else if (!clean) title = one ? `Found in this ${what}` : `Found in ${good.length} ${what}`;
    else if (!done) title = 'Cleaning…';
    else title = one ? `${cap(what)} cleaned` : `${good.length} ${what} cleaned`;
    $('r-title').textContent = title;

    const sub = fromSample ? 'This sample photo was loaded with made-up hidden info, the kind phones really add.'
        : !kinds.length && good.length ? `Nothing hidden was found. Saving still gives ${plural(good.length, 'a copy', 'copies')} with a plain name.` : '';
    $('r-sub').textContent = sub;
    $('r-sub').hidden = !sub;

    // where it came from: iPhone, Android phone or camera, from the photo's own tags
    const sources = [...new Set(good.map((i) => i.source).filter(Boolean))].map((s) => SOURCES[s]);
    let sourceText = '';
    if (sources.length && !done) sourceText = `From ${joinWords(sources)}`;
    else if (sources.length && kinds.includes('camera')) sourceText = `Nothing in the clean ${plural(good.length, 'copy', 'copies')} says it came from ${joinWords(sources)}.`;
    $('source-text').textContent = sourceText;
    $('source').hidden = !sourceText;

    // the photos, wearing their stamps until they're cleaned
    const shots = $('shots');
    shots.replaceChildren();
    shots.className = 'shots ' + (one ? 'one' : 'many');
    for (const it of good) shots.append(shot(it, one));

    // tools: edit before cleaning, and after
    $('tools').hidden = !(one && !good[0].video);

    // the list: found (amber rings), then ticked
    $('checks-lead').textContent = !kinds.length ? '' : done
        ? plural(good.length, 'Removed from the clean copy:', 'Removed from the clean copies:')
        : plural(good.length, 'Hidden inside it:', 'Hidden inside them:');
    $('checks-lead').hidden = !kinds.length;
    // each row: what kind it is, then the real values read out of the file (as text, never as markup)
    $('checks').replaceChildren(...kinds.map((k, i) => {
        const li = document.createElement('li');
        li.style.setProperty('--i', i);
        li.innerHTML = tickIcon();
        const box = document.createElement('div');
        box.className = 'row-text';
        const label = document.createElement('span');
        label.className = 'row-label';
        label.textContent = LABELS[k];
        box.append(label);
        const values = one ? (good[0].details[k] || []) : [`In ${good.filter((g) => g.removed.includes(k)).length} of ${good.length} ${what}`];
        for (const v of values) {
            const line = document.createElement('span');
            line.className = 'row-value';
            line.textContent = v;
            box.append(line);
        }
        // where in the file it was hidden: the blocks it was found in
        const wheres = [...new Set(good.flatMap((g) => (g.where && g.where[k]) || []))];
        if (wheres.length) {
            const w = document.createElement('span');
            w.className = 'row-where';
            w.textContent = (clean ? 'Taken out of: ' : 'Hidden in: ') + wheres.join(', ');
            box.append(w);
        }
        if (one && k === 'thumbnail' && good[0].thumbUrl) {
            const img = document.createElement('img');
            img.className = 'row-thumb';
            img.src = good[0].thumbUrl;
            img.alt = 'The small copy that was hidden inside the file';
            box.append(img);
        }
        li.append(box);
        return li;
    }));
    $('checks').hidden = !kinds.length;
    $('privacy-note').hidden = !kinds.length;


    // the proof: how long the real clean took on this device, how much hidden info came out, and the re-read check
    const proof = $('proof');
    proof.hidden = !(phase === 'clean' && good.length && kinds.length);
    if (!proof.hidden) {
        const where = IOS || ANDROID ? 'this phone' : 'this computer';
        const ms = good.reduce((t, i) => t + (i.ms || 0), 0);
        const sized = !good.some((i) => i.edited || i.video);
        const bytes = sized ? good.reduce((t, i) => t + Math.max(0, (i.before || 0) - i.file.size), 0) : 0;
        const clear = !good.some((i) => i.leftover && i.leftover.length);
        let line = `Cleaned on ${where} in ${timeText(ms)}.`;
        line += one ? ' The clean copy was read again to check' : ' Every clean copy was read again to check';
        line += clear ? ': nothing left.' : '.';
        line += bytes > 0 ? ` ${sizeText(bytes)} of hidden info came out:` : ' What came out:';
        proof.lastChild.textContent = line;
    }
    // what came out, block by block: where it sat in the file, how big it was, what it held
    const list = $('proof-list');
    list.hidden = proof.hidden;
    if (!proof.hidden) list.replaceChildren(...whatCameOut(good, one));

    // anything that couldn't be cleaned, said plainly
    const problems = [];
    const leftovers = good.filter((i) => i.leftover.length);
    if (leftovers.length) {
        problems.push(`${leftovers.length === 1 ? 'One file still has' : leftovers.length + ' files still have'} location built into the video itself (a GoPro or drone style GPS track). That part can't be removed here.`);
    }
    for (const reason of new Set(bad.map((b) => b.reason))) {
        const n = bad.filter((b) => b.reason === reason).length;
        problems.push(`${n === 1 ? 'One file' : n + ' files'} couldn't be cleaned: ${REASONS[reason] || REASONS.unknown}`);
    }
    $('problems').replaceChildren(...problems.map((t) => { const p = document.createElement('p'); p.textContent = t; return p; }));

    // the one lit button: Clean, then Save
    const go = $('go');
    const files = good.map((i) => i.file);
    const canShare = files.length > 0 && !!navigator.canShare && safeCanShare(files);
    const iosShare = IOS && canShare;
    go.hidden = !files.length;
    go.disabled = phase === 'cleaning';
    let label;
    let icon = '';
    if (!clean) { label = one ? `Clean ${what}` : `Clean ${good.length} ${what}`; icon = ICON_CLEAN; }
    else if (phase === 'cleaning') label = 'Cleaning…';
    else {
        // say exactly what to do: save it to Photos, save it, or download it
        const count = one ? what : `${good.length} ${what}`;
        label = iosShare ? 'Save to Photos' : ANDROID || IOS ? `Save ${count}` : `Download ${count}`;
        icon = ICON_SAVE;
    }
    go.innerHTML = icon + '<span></span>';
    go.lastChild.textContent = label;
    // what's ready, then exactly what to press, in the button's own words (tap on a phone, click on a computer)
    const press = (IOS || ANDROID ? 'Tap ' : 'Click ') + $('go').textContent.trim() + plural(good.length, ' to keep it. ', ' to keep them. ');
    $('same').textContent = plural(good.length, 'Your clean copy is ready. ', 'Your clean copies are ready. ') + press + (good.some((i) => i.edited)
        ? 'Edited photos are saved fresh at high quality.'
        : plural(good.length, 'Same quality as the original.', 'Same quality as the originals.'));
    $('same').hidden = !(phase === 'clean' && good.length);
    // once it's clean, the glow breathes in twice and stays brighter: this is the next step
    go.classList.toggle('ready', phase === 'clean' && files.length > 0);

    const videos = good.filter((i) => i.video).length;
    const n = files.length;
    $('save-hint').textContent = n === 1
        ? (videos ? 'Then tap Save Video.' : 'Then tap Save Image.')
        : `Then tap Save ${n} ${videos === n ? 'Videos' : videos ? 'Items' : 'Images'}.`;
    $('save-hint').hidden = !(phase === 'clean' && iosShare);
    $('send').hidden = !(phase === 'clean' && canShare && !iosShare);
    $('again').textContent = phase === 'clean' ? 'Clean more' : 'Start over';
    $('again').hidden = phase === 'cleaning';
    if (!$('results').hidden) watchDock();
}

function shot(it, one) {
    const fig = document.createElement('figure');
    fig.className = 'shot';
    let media;
    if (it.video) {
        media = document.createElement('video');
        media.muted = true;
        media.playsInline = true;
        media.preload = 'auto';
        media.controls = one;
        // step a hair past the start so the first frame shows, not a black box
        media.addEventListener('loadedmetadata', () => { media.currentTime = Math.min(0.1, (media.duration || 1) / 2); }, { once: true });
        media.src = it.url;
        const chip = document.createElement('span');
        chip.className = 'vid-chip';
        chip.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>Video';
        fig.append(chip);
    } else {
        media = document.createElement('img');
        media.src = it.url;
        media.alt = phase === 'found' ? 'Your photo, before cleaning' : 'The clean copy';
    }
    fig.prepend(media);

    if (it.removed.length && phase !== 'clean') {
        if (one) {
            const stamps = document.createElement('div');
            stamps.className = 'stamps';
            stamps.setAttribute('aria-hidden', 'true');
            it.removed.forEach((k, i) => {
                const s = document.createElement('span');
                s.className = 'stamp';
                s.style.setProperty('--i', i);
                s.textContent = (it.stamps && it.stamps[k]) || (k === 'camera' && it.source === 'camera' ? 'CAMERA MODEL' : STAMPS[k]);
                stamps.append(s);
            });
            fig.append(stamps);
        } else {
            const badge = document.createElement('span');
            badge.className = 'found-badge';
            badge.textContent = `${it.removed.length} found`;
            fig.append(badge);
        }
        const sweep = document.createElement('span');
        sweep.className = 'sweep';
        sweep.setAttribute('aria-hidden', 'true');
        fig.append(sweep);
    } else if (!one && phase === 'clean' && it.removed.length) {
        const badge = document.createElement('span');
        badge.className = 'found-badge done';
        badge.textContent = 'Clean ✓';
        fig.append(badge);
    }

    if (!one && !it.video) {
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'edit-chip';
        edit.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>Edit';
        edit.setAttribute('aria-label', 'Edit this photo: crop, rotate or cover something');
        edit.addEventListener('click', () => editItem(it, 'cover'));
        fig.append(edit);
    }
    return fig;
}

/* ---------- cleaning: the stamps come off one by one as the list ticks ---------- */

const HELD = { location: 'location', date: 'date and time', camera: 'phone and camera details', thumbnail: 'a hidden small copy',
    extra: 'extra pictures or video', ai: 'AI labels', history: 'editing history', notes: 'text notes', other: 'app data', name: 'the date in the file name' };

function whatCameOut(good, one) {
    const merged = new Map();
    for (const g of good) for (const b of g.blocks || []) {
        const key = b.where + '|' + b.how;
        const m = merged.get(key) || { where: b.where, how: b.how, bytes: 0, kinds: new Set() };
        m.bytes += b.bytes;
        for (const k of b.kinds) m.kinds.add(k);
        merged.set(key, m);
    }
    const all = [...merged.values()];
    const held = (m) => Object.keys(LABELS).filter((k) => m.kinds.has(k)).map((k) => HELD[k]).join(', ');
    const size = (m) => (m.bytes ? sizeText(m.bytes) : '') + (m.how === 'blanked' ? (m.bytes ? ' blanked' : 'blanked') : '');
    const items = all.filter((m) => m.kinds.size).sort((x, y) => y.bytes - x.bytes).map((m) => proofItem(m.where, size(m), held(m)));
    if (good.some((g) => g.where && g.where.name)) items.push(proofItem('File name', 'renamed', one ? `the date in it; saved as ${good[0].file.name}` : 'the date in it'));
    const plain = all.filter((m) => !m.kinds.size && m.bytes > 0);
    if (plain.length) items.push(proofItem(plain.length === 1 ? plain[0].where : 'Format headers', sizeText(plain.reduce((t, m) => t + m.bytes, 0)), 'nothing personal in it'));
    return items;
}

function proofItem(where, size, held) {
    const li = document.createElement('li');
    const w = document.createElement('b');
    w.textContent = where;
    li.append(w);
    if (size) { const s = document.createElement('span'); s.className = 'pl-size'; s.textContent = size; li.append(s); }
    if (held) { const h = document.createElement('span'); h.className = 'pl-held'; h.textContent = held; li.append(h); }
    return li;
}

function timeText(ms) {
    if (ms < 1) return 'under 1 ms';
    if (ms < 1000) return `${Math.round(ms)} ms`;
    return `${(ms / 1000).toFixed(1)} seconds`;
}

function sizeText(n) {
    if (n < 1024) return `${n} bytes`;
    if (n < 1048576) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
    return `${(n / 1048576).toFixed(1)} MB`;
}

function startClean() {
    const kinds = $('checks').children.length;
    phase = 'cleaning';
    render();
    const total = still.matches ? 0 : kinds * STEP + 950;
    finishTimer = setTimeout(finishClean, total);
}

function finishClean() {
    clearTimeout(finishTimer);
    if (phase !== 'cleaning') return;
    phase = 'clean';
    render();
    $('r-title').focus({ preventScroll: true });
}

// a tap anywhere on the screen while it cleans skips to the end
document.addEventListener('pointerdown', (e) => {
    if (phase === 'cleaning' && e.target.id !== 'go') finishClean();
});

function safeCanShare(files) {
    try { return navigator.canShare({ files }); } catch { return false; }
}

async function save() {
    const files = items.filter((i) => i.ok).map((i) => i.file);
    if (!files.length) return;
    if (IOS && navigator.canShare && safeCanShare(files)) {
        try {
            await navigator.share({ files });
            $('saved').textContent = plural(files.length, 'Done ✓ The clean copy is the newest one in your Photos.', 'Done ✓ The clean copies are the newest ones in your Photos.');
        } catch (e) {
            if (e && e.name !== 'AbortError') { await download(files); savedLine(files.length); }
        }
        return;
    }
    await download(files);
    savedLine(files.length);
}

function savedLine(n) {
    const it = plural(n, "It's", "They're");
    $('saved').textContent = ANDROID
        ? `Saved ✓ ${it} in your Downloads, and in your gallery's Download album.`
        : IOS ? `Saved ✓ ${it} in the Files app, under Downloads.`
            : `Saved ✓ ${it} in your Downloads folder.`;
}

async function download(files) {
    for (let i = 0; i < files.length; i++) {
        const a = document.createElement('a');
        a.href = items.find((it) => it.file === files[i]).url;
        a.download = files[i].name;
        document.body.append(a);
        a.click();
        a.remove();
        if (i < files.length - 1) await new Promise((r) => setTimeout(r, 400));
    }
}

async function send() {
    const files = items.filter((i) => i.ok).map((i) => i.file);
    try { await navigator.share({ files }); } catch { /* closed the menu */ }
}

/* ---------- editing, before or after cleaning ---------- */

async function editItem(it, tool) {
    const blob = await openEditor(it, { tool });
    if (!blob) return;
    const t0 = performance.now();
    const r = await cleanFile(blob, '');
    if (!r.ok) return;
    it.ms = performance.now() - t0;
    it.leftover = r.leftover;
    URL.revokeObjectURL(it.url);
    const name = it.file.name.replace(/\.\w+$/, '.' + r.ext);
    it.file = new File([r.blob], name, { type: r.type, lastModified: Date.now() });
    it.url = URL.createObjectURL(it.file);
    it.format = r.format;
    it.ext = r.ext;
    it.edited = true;
    render();
}

for (const b of document.querySelectorAll('#tools [data-edit]')) {
    b.addEventListener('click', () => {
        const it = items.find((i) => i.ok);
        if (it) editItem(it, b.dataset.edit);
    });
}

/* ---------- the way in: picker, sample, drop, paste, share sheet ---------- */

$('picker').addEventListener('change', (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    processFiles(files);
});

$('sample').addEventListener('click', async () => {
    const { SAMPLE } = await import('./sample.js');
    const bytes = Uint8Array.from(atob(SAMPLE), (c) => c.charCodeAt(0));
    processFiles([new File([bytes], 'IMG_20251103_142233.jpg', { type: 'image/jpeg' })], true);
});

$('go').addEventListener('click', () => {
    if (phase === 'found') startClean();
    else if (phase === 'clean') save();
});
$('send').addEventListener('click', send);
$('again').addEventListener('click', () => { reset(); show('home'); $('home-title').focus({ preventScroll: true }); });

let dragDepth = 0;
const accepting = () => $('editor').hidden && $('working').hidden && phase !== 'cleaning';
document.addEventListener('dragenter', (e) => {
    if (!accepting() || !e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    dragDepth++;
    document.body.classList.add('dragging');
});
document.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove('dragging');
});
document.addEventListener('dragover', (e) => { if (accepting()) e.preventDefault(); });
document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    if (accepting() && e.dataTransfer?.files?.length) processFiles(e.dataTransfer.files);
});
document.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (accepting() && files.length) processFiles(files);
});

// Photos shared from the gallery (Android, once installed) wait in the page's own storage on this phone.
async function takeShared() {
    if (!new URLSearchParams(location.search).has('shared') || !('caches' in window)) return;
    history.replaceState(null, '', '/scrub/');
    const inbox = await caches.open('scrub-inbox');
    const files = [];
    for (const req of await inbox.keys()) {
        const res = await inbox.match(req);
        const blob = await res.blob();
        files.push(new File([blob], decodeURIComponent(res.headers.get('x-name') || ''), { type: blob.type }));
        await inbox.delete(req);
    }
    processFiles(files);
}

startTour();
watchDock();
takeShared();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/scrub/sw.js', { scope: '/scrub/' }).catch(() => {});
