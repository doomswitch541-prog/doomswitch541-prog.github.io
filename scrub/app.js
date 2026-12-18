/* Photo Scrubber: the screens.
   Pick photos → each one is cleaned right here in the browser → save or send the clean copies.
   Nothing is uploaded anywhere: the page's own rules (connect-src 'none') block every connection. */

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

const REASONS = {
    heif: "HEIC photos can't be cleaned here yet.",
    gif: "GIFs can't be cleaned here yet.",
    unknown: "this kind of file can't be cleaned here.",
    broken: 'it looks damaged, so it was left alone.',
};

const ua = navigator.userAgent;
const IOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const ANDROID = /Android/.test(ua);

const $ = (id) => document.getElementById(id);
const screens = ['home', 'working', 'results'];

let items = [];
let usedNames = new Set();
let fromSample = false;

/* ---------- screens ---------- */

function show(id) {
    for (const s of screens) $(s).hidden = s !== id;
    window.scrollTo(0, 0);
    const title = $(id).querySelector('h1');
    if (title && id !== 'home') title.focus({ preventScroll: true });
}

function reset() {
    for (const it of items) if (it.url) URL.revokeObjectURL(it.url);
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

/* ---------- cleaning ---------- */

async function processFiles(list, sample = false) {
    const files = [...list].filter(Boolean);
    if (!files.length) return;
    reset();
    fromSample = sample;
    show('working');
    for (let i = 0; i < files.length; i++) {
        $('working-text').textContent = files.length > 1 ? `Cleaning ${i + 1} of ${files.length}…` : 'Cleaning…';
        const f = files[i];
        const r = await cleanFile(f, f.name || '');
        if (r.ok) {
            const file = new File([r.blob], plainName(r.ext), { type: r.type, lastModified: Date.now() });
            items.push({ ...r, file, url: URL.createObjectURL(file) });
        } else {
            items.push({ ok: false, reason: r.reason });
        }
    }
    renderResults();
    show('results');
}

/* ---------- results ---------- */

function plural(n, one, many) { return n === 1 ? one : many; }

function noun(list) {
    const videos = list.filter((i) => i.video).length;
    if (videos === list.length) return plural(list.length, 'video', 'videos');
    if (videos === 0) return plural(list.length, 'photo', 'photos');
    return 'files';
}

function renderResults() {
    const good = items.filter((i) => i.ok);
    const bad = items.filter((i) => !i.ok);
    const removed = new Set(good.flatMap((i) => i.removed));
    const kinds = Object.keys(LABELS).filter((k) => removed.has(k));
    const what = noun(good);

    let title;
    let sub;
    if (!good.length) {
        title = bad.length === 1 ? "Couldn't clean this one" : "Couldn't clean these";
        sub = '';
    } else if (!kinds.length) {
        title = 'Already clean ✓';
        sub = `Nothing hidden was found in ${good.length === 1 ? 'this ' + what : 'these ' + what}. Saving still gives a copy with a plain name.`;
    } else {
        title = good.length === 1 ? `${what[0].toUpperCase() + what.slice(1)} cleaned` : `${good.length} ${what} cleaned`;
        sub = '';
    }
    if (fromSample) sub = 'This sample photo was loaded with made-up hidden info, the kind phones really add.';
    $('r-title').textContent = title;
    $('r-sub').textContent = sub;
    $('r-sub').hidden = !sub;
    $('checks-lead').textContent = plural(good.length, 'Removed from the clean copy:', 'Removed from the clean copies:');
    $('checks-lead').hidden = !kinds.length;

    // the clean copies
    const shots = $('shots');
    shots.replaceChildren();
    shots.className = 'shots ' + (good.length === 1 ? 'one' : 'many');
    for (const it of good) {
        const fig = document.createElement('figure');
        fig.className = 'shot';
        let media;
        if (it.video) {
            media = document.createElement('video');
            media.muted = true;
            media.playsInline = true;
            media.preload = 'auto';
            media.controls = good.length === 1;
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
            media.alt = good.length === 1 ? 'The clean copy' : 'A clean copy';
        }
        fig.append(media);
        if (!it.video) {
            const edit = document.createElement('button');
            edit.type = 'button';
            edit.className = 'edit-chip';
            edit.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>Edit';
            edit.setAttribute('aria-label', 'Edit this photo: crop, rotate or cover something');
            edit.addEventListener('click', () => editItem(it));
            fig.append(edit);
        }
        shots.append(fig);
    }

    // what came out
    const checks = $('checks');
    checks.replaceChildren(...kinds.map((k) => {
        const li = document.createElement('li');
        li.textContent = LABELS[k];
        return li;
    }));
    $('same').textContent = !good.length ? '' : good.some((i) => i.edited)
        ? 'Edited photos are saved fresh at high quality.'
        : plural(good.length, 'Same quality as the original.', 'Same quality as the originals.');
    $('same').hidden = !good.length;

    // anything that couldn't be cleaned, said plainly
    const problems = [];
    const leftovers = good.filter((i) => i.leftover.length);
    if (leftovers.length) {
        problems.push(`${leftovers.length === 1 ? 'One file still has' : leftovers.length + ' files still have'} location built into the video itself (a GoPro or drone style GPS track). That part can't be removed here.`);
    }
    for (const reason of new Set(bad.map((b) => b.reason))) {
        const n = bad.filter((b) => b.reason === reason).length;
        const msg = REASONS[reason] || REASONS.unknown;
        problems.push(`${n === 1 ? 'One file' : n + ' files'} couldn't be cleaned: ${msg}`);
    }
    $('problems').replaceChildren(...problems.map((t) => { const p = document.createElement('p'); p.textContent = t; return p; }));

    // saving
    const files = good.map((i) => i.file);
    const canShare = files.length > 0 && !!navigator.canShare && safeCanShare(files);
    const iosShare = IOS && canShare;
    $('save').hidden = !files.length;
    $('save').textContent = iosShare ? 'Save to Photos' : ANDROID || IOS ? 'Save' : 'Download';
    $('save-hint').hidden = !iosShare;
    const videos = good.filter((i) => i.video).length;
    const n = files.length;
    $('save-hint').textContent = n === 1
        ? (videos ? 'Then tap Save Video.' : 'Then tap Save Image.')
        : `Then tap Save ${n} ${videos === n ? 'Videos' : videos ? 'Items' : 'Images'}.`;
    $('send').hidden = iosShare || !canShare;
    $('saved').textContent = '';
}

function safeCanShare(files) {
    try { return navigator.canShare({ files }); } catch { return false; }
}

async function save() {
    const good = items.filter((i) => i.ok);
    const files = good.map((i) => i.file);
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

/* ---------- editing ---------- */

async function editItem(it) {
    const blob = await openEditor(it);
    if (!blob) return;
    const r = await cleanFile(blob, '');
    if (!r.ok) return;
    URL.revokeObjectURL(it.url);
    const name = it.file.name.replace(/\.\w+$/, '.' + r.ext);
    it.file = new File([r.blob], name, { type: r.type, lastModified: Date.now() });
    it.url = URL.createObjectURL(it.file);
    it.format = r.format;
    it.ext = r.ext;
    it.edited = true;
    renderResults();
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

$('save').addEventListener('click', save);
$('send').addEventListener('click', send);
$('again').addEventListener('click', () => { reset(); show('home'); $('home-title').focus({ preventScroll: true }); });

let dragDepth = 0;
const accepting = () => $('editor').hidden && $('working').hidden;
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
takeShared();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/scrub/sw.js', { scope: '/scrub/' }).catch(() => {});
