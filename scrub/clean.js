/* Photo Scrubber: the cleaning engine.
 *
 * Takes a photo or video (a File or Blob) and hands back a clean copy.
 *
 * Photos (JPEG, PNG, WebP) use a keep-list: only the parts that draw the picture
 * and its colors survive, so hidden info nobody has a name for yet is dropped too.
 * The picture data itself is copied byte for byte, so the quality is identical.
 * A photo stored sideways keeps one tiny tag that says which way is up.
 *
 * Videos (MP4, MOV) keep their layout: the boxes that carry location, phone and
 * dates are renamed "free" and zeroed at the same size, so nothing shifts and
 * nothing is re-encoded. Only those small boxes are read; the video data itself
 * never has to fit in the phone's memory.
 *
 * Every clean copy is read again before it is offered, and anything still found
 * is reported back as leftover.
 */

/** The kinds of hidden info, in the order they're shown. */
export const KIND_ORDER = ['location', 'date', 'camera', 'thumbnail', 'extra', 'ai', 'history', 'notes', 'other', 'name'];

const DATE_IN_NAME = /(?:^|\D)(?:19|20)\d{2}[-_. ]?(?:0[1-9]|1[0-2])[-_. ]?(?:0[1-9]|[12]\d|3[01])(?:\D|$)/;

const FORMATS = {
    jpeg: { ext: 'jpg', type: 'image/jpeg' },
    png: { ext: 'png', type: 'image/png' },
    webp: { ext: 'webp', type: 'image/webp' },
    mp4: { ext: 'mp4', type: 'video/mp4', video: true },
    mov: { ext: 'mov', type: 'video/quicktime', video: true },
};

/* ---------- small byte helpers ---------- */

async function readBytes(blob, start, end) {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

function ascii(b, start, len) {
    let s = '';
    const end = Math.min(b.length, start + len);
    for (let i = start; i < end; i++) s += String.fromCharCode(b[i]);
    return s;
}

/** The whole byte run as a string, one character per byte, for searching text inside binary. */
function latin(b) {
    let s = '';
    for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
    return s;
}

function startsWith(b, text, at = 0) {
    if (b.length < at + text.length) return false;
    for (let i = 0; i < text.length; i++) if (b[at + i] !== text.charCodeAt(i)) return false;
    return true;
}

const u16be = (b, o) => (b[o] << 8) | b[o + 1];
const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function putU32be(b, o, v) { b[o] = v >>> 24; b[o + 1] = (v >>> 16) & 255; b[o + 2] = (v >>> 8) & 255; b[o + 3] = v & 255; }
function putU32le(b, o, v) { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = v >>> 24; }

function concat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(b) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

/* ---------- which kind of file ---------- */

export function sniff(h) {
    if (h[0] === 0xFF && h[1] === 0xD8 && h[2] === 0xFF) return 'jpeg';
    if (h[0] === 0x89 && ascii(h, 1, 3) === 'PNG') return 'png';
    if (ascii(h, 0, 4) === 'RIFF' && ascii(h, 8, 4) === 'WEBP') return 'webp';
    if (ascii(h, 0, 4) === 'GIF8') return 'gif';
    const box = ascii(h, 4, 4);
    if (box === 'ftyp') {
        const brand = ascii(h, 8, 4);
        if (/^(heic|heix|heim|heis|hevc|hevx|mif1|mif2|msf1|avif|avis)$/.test(brand)) return 'heif';
        return brand === 'qt  ' ? 'mov' : 'mp4';
    }
    if (/^(moov|mdat|wide|free|skip|pnot)$/.test(box)) return 'mov';
    return 'unknown';
}

/* ---------- the real values, in plain words, shown only on the visitor's own screen ---------- */

const utf8 = new TextDecoder('utf-8');
const utf16le = new TextDecoder('utf-16le');
const tidy = (s) => String(s ?? '').replace(/\0[\s\S]*$/, '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
const clip = (s, n = 140) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const lab = (label, value) => (value ? `${label}: ${value}` : '');
const decodeXml = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");

/** Records a kind, with a readable line about exactly what's in it.
    No text (undefined/null) records the kind alone; an empty string means the value wasn't there, so nothing is recorded. */
function note(found, kind, text) {
    if (text === '') return;
    found.add(kind);
    const t = clip(tidy(text));
    if (!t) return;
    found.details ??= {};
    const list = (found.details[kind] ??= []);
    if (!list.includes(t) && list.length < 6) list.push(t);
}

/* ---------- what came out, block by block ---------- */

const AFTER_END = 'Extra data after the end of the picture';

/** The set the first read fills: besides the kinds, where each kind was found, and every block taken out (its name,
    its size, and whether it was cut out or blanked in place). The re-read of the clean copy uses a plain Set, so it
    never adds to this record. */
function tracked() {
    const s = new Set();
    const add = s.add.bind(s);
    s.where = {};
    s.blocks = [];
    s.ctx = '';
    s.add = (k) => { if (s.ctx) (s.where[k] ??= new Set()).add(s.ctx); return add(k); };
    return s;
}

/** Runs fn with every kind it finds marked as coming from `where`. */
function inside(found, where, fn) {
    const prev = found.ctx;
    found.ctx = where;
    try { return fn(); } finally { found.ctx = prev; }
}

/** Counts a block that came out: removed (cut from the file) or blanked (zeroed in place, as in videos). */
function cut(found, where, bytes, how = 'removed') {
    if (!found.blocks) return;
    const b = found.blocks.find((x) => x.where === where && x.how === how);
    if (b) { b.bytes += bytes; b.count++; } else found.blocks.push({ where, bytes, count: 1, how });
}

function jpegBlockName(m, body) {
    if (m === 0xE0) return 'JFIF header';
    if (m === 0xE1) return startsWith(body, 'Exif\0') ? 'EXIF' : startsWith(body, 'http://ns.adobe.com/x') ? 'XMP' : 'App data (APP1)';
    if (m === 0xE2) return startsWith(body, 'MPF\0') ? 'Index of extra pictures (MPF)' : 'App data (APP2)';
    if (m === 0xEB) return /c2pa|jumb/.test(latin(body.subarray(0, 4096))) ? 'Content credentials (C2PA)' : 'App data (APP11)';
    if (m === 0xEC) return 'Save for Web block';
    if (m === 0xED) return 'Photoshop and IPTC';
    if (m === 0xFE) return 'Comment';
    if (m >= 0xE0 && m <= 0xEF) return `App data (APP${m - 0xE0})`;
    return 'Other block';
}

function pngChunkName(type, data) {
    if (type === 'eXIf') return 'EXIF';
    if (type === 'iTXt' && startsWith(data, 'XML:com.adobe.xmp')) return 'XMP';
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') return 'Text notes';
    if (type === 'tIME') return 'Last-changed time';
    if (type === 'caBX') return 'Content credentials (C2PA)';
    if (type === 'iDOT') return 'Apple\'s decoding hint';
    return `${type} chunk`;
}

/** A phone model short enough for a stamp: no parentheses, whole words, 18 letters at most. */
function stampModel(m) {
    let out = '';
    for (const w of tidy(m).replace(/\s*\([^)]*\)\s*$/, '').toUpperCase().split(' ')) {
        if ((out + ' ' + w).trim().length > 18) break;
        out = (out + ' ' + w).trim();
    }
    return out || tidy(m).toUpperCase().slice(0, 18);
}

/** The short value printed on the photo's date stamp for a kind (first one found wins). */
function stamp(found, kind, text) {
    if (!text) return;
    found.stamps ??= {};
    found.stamps[kind] ??= text;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2025:11:03 14:22:33" (EXIF) or "2025-11-03T14:22:33" (XMP) → "Nov 3, 2025, 2:22:33 PM", and the stamp "’25 11 03". */
function readableDate(s) {
    const m = /(\d{4})[:-](\d{2})[:-](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s || '');
    if (!m) return null;
    const [, y, mo, d, h, mi, se] = m;
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
    let text = `${MONTHS[+mo - 1]} ${+d}, ${y}`;
    if (h !== undefined) text += `, ${+h % 12 || 12}:${mi}${se ? ':' + se : ''} ${+h < 12 ? 'AM' : 'PM'}`;
    return { text, stamp: `’${y.slice(2)} ${mo} ${d}` };
}

function coords(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const ns = lat < 0 ? 'S' : 'N';
    const ew = lon < 0 ? 'W' : 'E';
    return {
        text: `${Math.abs(lat).toFixed(4)}° ${ns}, ${Math.abs(lon).toFixed(4)}° ${ew}`,
        stamp: `${Math.abs(lat).toFixed(2)}${ns} ${Math.abs(lon).toFixed(2)}${ew}`,
    };
}

/** ISO 6709, the way phones write video locations: "+29.9511-090.0715+005.123/". */
function iso6709(s) {
    const m = /([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?/.exec(s || '');
    if (!m) return null;
    return { c: coords(+m[1], +m[2]), alt: m[3] !== undefined ? +m[3] : null };
}

const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
const sizeText = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** What the bytes after a picture's end look like. */
function trailerLine(t, png) {
    const head = latin(t.subarray(0, Math.min(t.length, 8192)));
    let what = 'extra data';
    if (head.includes('ftyp')) what = 'a short video (a motion photo)';
    else if (head.includes('\xFF\xD8\xFF')) what = 'another picture (an HDR layer or depth map)';
    else if (png && head.includes('IDAT')) what = 'leftovers of an older version of the image (a cropped screenshot can keep its uncropped part here)';
    return `${sizeText(t.length)} tacked on after the picture: ${what}`;
}

/** Who wrote a C2PA "content credentials" block, when it says. */
function c2paLine(b) {
    const s = latin(b.subarray(0, Math.min(b.length, 65536)));
    const m = /claim_generator(?:_info)?[\s\S]{0,12}?([A-Za-z][A-Za-z0-9 ._\-/]{2,60})/.exec(s);
    return m ? `Content credentials (C2PA) written by ${tidy(m[1])}` : 'Content credentials (C2PA)';
}

/** IPTC, the photo-agency fields Photoshop keeps: captions, bylines, even the city. */
const IPTC = {
    0x19: ['notes', 'Keyword'], 0x37: ['date', 'Created'], 0x50: ['notes', 'Byline'], 0x55: ['notes', 'Byline title'],
    0x5A: ['location', 'City'], 0x5C: ['location', 'Place'], 0x5F: ['location', 'State'], 0x65: ['location', 'Country'],
    0x69: ['notes', 'Headline'], 0x6E: ['notes', 'Credit'], 0x73: ['notes', 'Source'], 0x74: ['notes', 'Copyright'], 0x78: ['notes', 'Caption'],
};

function readIptc(b, found) {
    for (let i = 0; i + 5 <= b.length; i++) {
        if (b[i] !== 0x1C || b[i + 1] !== 0x02) continue;
        const ds = b[i + 2];
        const len = (b[i + 3] << 8) | b[i + 4];
        if (len & 0x8000 || i + 5 + len > b.length) continue;
        const m = IPTC[ds];
        if (m) {
            let v = tidy(utf8.decode(b.subarray(i + 5, i + 5 + len)));
            if (ds === 0x37) { const d = readableDate(v.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1:$2:$3')); if (d) v = d.text; }
            note(found, m[0], lab(m[1], v));
        }
        i += 4 + len;
    }
}

/* ---------- EXIF and XMP: what's inside ---------- */

const IFD0_KIND = new Map([
    [0x010F, 'camera'], [0x0110, 'camera'], [0x0131, 'camera'], [0x013C, 'camera'],
    [0x0132, 'date'],
    [0x010E, 'notes'], [0x013B, 'notes'], [0x8298, 'notes'], [0x9C9B, 'notes'], [0x9C9C, 'notes'],
    [0x9C9D, 'notes'], [0x9C9E, 'notes'], [0x9C9F, 'notes'], [0x4746, 'notes'], [0x4749, 'notes'],
    [0x02BC, 'history'], [0x83BB, 'history'],
]);
// Layout tags that say nothing about the person or the phone.
const IFD0_PLAIN = new Set([0x0100, 0x0101, 0x0102, 0x0103, 0x0106, 0x0111, 0x0115, 0x0116, 0x0117,
    0x011A, 0x011B, 0x011C, 0x0128, 0x0201, 0x0202, 0x0211, 0x0212, 0x0213, 0x0214, 0x8773]);
const EXIF_KIND = new Map([
    [0x9003, 'date'], [0x9004, 'date'], [0x9010, 'date'], [0x9011, 'date'], [0x9012, 'date'],
    [0x9290, 'date'], [0x9291, 'date'], [0x9292, 'date'],
    [0x9286, 'notes'], [0xA430, 'notes'], [0xA420, 'other'],
]);
const EXIF_PLAIN = new Set([0x9000, 0xA000, 0xA001, 0xA002, 0xA003, 0x9101, 0xA005]);

/* Where the photo came from, told from the maker its own tags name. Shown only on the visitor's own screen. */
const ANDROID_MAKERS = /samsung|google|oneplus|xiaomi|redmi|poco|motorola|oppo|vivo|huawei|honor|realme|nothing|lge|lg electronics|hmd|nokia|asus|zte|tcl|fairphone|nubia|infinix|tecno|meizu/i;

function noteSource(found, make, model = '') {
    if (!make || found.source) return;
    if (/apple/i.test(make)) found.source = /ipad/i.test(model) ? 'ipad' : 'iphone';
    else found.source = ANDROID_MAKERS.test(make) ? 'android' : 'camera';
}

/** Reads a TIFF-style EXIF block: notes each kind with the real values, reports the orientation tag, keeps the hidden small copy. */
function readExif(t, found, setOrientation = () => {}) {
    try {
        if (t.length < 8) { note(found, 'other', 'A broken EXIF block'); return; }
        const le = t[0] === 0x49;
        const g16 = (o) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
        const g32 = (o) => (le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16) | (t[o + 3] << 24))
            : ((t[o] << 24) | (t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3])) >>> 0;
        const ifd = (off) => {
            if (off < 8 || off + 2 > t.length) throw new Error('ifd');
            const n = g16(off);
            if (off + 2 + n * 12 > t.length) throw new Error('ifd');
            const list = [];
            for (let i = 0; i < n; i++) {
                const e = off + 2 + i * 12;
                list.push({ tag: g16(e), type: g16(e + 2), count: g32(e + 4), at: e + 8 });
            }
            const nextAt = off + 2 + n * 12;
            return { list, next: nextAt + 4 <= t.length ? g32(nextAt) : 0 };
        };
        const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 8: 2, 9: 4, 10: 8 };
        const where = (e) => {
            const n = (SIZE[e.type] || 1) * e.count;
            const at = n <= 4 ? e.at : g32(e.at);
            return at + n <= t.length ? { at, n } : null;
        };
        const str = (e) => { const w = e && where(e); return w ? tidy(utf8.decode(t.subarray(w.at, w.at + Math.min(w.n, 400)))) : ''; };
        const xp = (e) => { const w = e && where(e); return w ? tidy(utf16le.decode(t.subarray(w.at, w.at + w.n))) : ''; };
        const num = (e, i = 0) => {
            const w = e && where(e);
            if (!w) return NaN;
            if (e.type === 3) return g16(w.at + 2 * i);
            if (e.type === 4 || e.type === 9) return g32(w.at + 4 * i);
            if (e.type === 5 || e.type === 10) {
                const n = g32(w.at + 8 * i);
                const d = g32(w.at + 8 * i + 4);
                return d ? (e.type === 10 ? (n | 0) / (d | 0) : n / d) : NaN;
            }
            if (e.type === 1 || e.type === 7) return t[w.at + i];
            return NaN;
        };
        const comment = (e) => {
            const w = e && where(e);
            if (!w || w.n <= 8) return '';
            const body = t.subarray(w.at + 8, w.at + w.n);
            return tidy(/^UNICODE/.test(ascii(t, w.at, 8)) ? new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(body) : utf8.decode(body));
        };
        const get = (list, tag) => list.find((e) => e.tag === tag);

        const ifd0 = ifd(g32(4));
        const makeS = str(get(ifd0.list, 0x010F));
        const modelS = str(get(ifd0.list, 0x0110));
        if (makeS || modelS) {
            noteSource(found, makeS, modelS);
            note(found, 'camera', modelS.toLowerCase().startsWith(makeS.toLowerCase()) ? modelS : `${makeS} ${modelS}`);
            stamp(found, 'camera', stampModel(modelS || makeS));
        }
        let exifAt = 0;
        let gpsAt = 0;
        for (const e of ifd0.list) {
            switch (e.tag) {
                case 0x0112: setOrientation(e.type === 3 ? g16(e.at) : 1); break;
                case 0x8769: exifAt = g32(e.at); break;
                case 0x8825: gpsAt = g32(e.at); break;
                case 0x010F: case 0x0110: break;
                case 0x0131: note(found, 'camera', lab('Software', str(e))); break;
                case 0x013C: note(found, 'camera', lab('Made on', str(e))); break;
                case 0x0132: { const d = readableDate(str(e)); note(found, 'date', d && `Last changed ${d.text}`); break; }
                case 0x010E: note(found, 'notes', lab('Description', str(e))); break;
                case 0x013B: note(found, 'notes', lab('Artist', str(e))); break;
                case 0x8298: note(found, 'notes', lab('Copyright', str(e))); break;
                case 0x9C9B: note(found, 'notes', lab('Title', xp(e))); break;
                case 0x9C9C: note(found, 'notes', lab('Comment', xp(e))); break;
                case 0x9C9D: note(found, 'notes', lab('Author', xp(e))); break;
                case 0x9C9E: note(found, 'notes', lab('Tags', xp(e))); break;
                case 0x9C9F: note(found, 'notes', lab('Subject', xp(e))); break;
                case 0x4746: case 0x4749: note(found, 'notes', 'A star rating'); break;
                case 0x02BC: note(found, 'history', 'Editing notes (XMP) tucked inside the EXIF'); break;
                case 0x83BB: note(found, 'history', 'Photo-agency fields (IPTC) tucked inside the EXIF'); break;
                default: if (!IFD0_PLAIN.has(e.tag)) note(found, 'other');
            }
        }

        // the hidden small copy, pulled out so it can be shown
        if (ifd0.next) {
            try {
                const ifd1 = ifd(ifd0.next);
                if (ifd1.list.length) {
                    const o = num(get(ifd1.list, 0x0201));
                    const n = num(get(ifd1.list, 0x0202));
                    if (o > 0 && n > 0 && o + n <= t.length && t[o] === 0xFF && t[o + 1] === 0xD8) {
                        found.thumb ??= new Blob([t.slice(o, o + n)], { type: 'image/jpeg' });
                        note(found, 'thumbnail', `A small copy of the photo (${sizeText(n)}) saved inside the file`);
                    } else note(found, 'thumbnail', 'A small copy of the photo saved inside the file');
                }
            } catch { note(found, 'other'); }
        }

        if (exifAt) {
            const list = ifd(exifAt).list;
            const taken = get(list, 0x9003) || get(list, 0x9004);
            if (taken) {
                const d = readableDate(str(taken));
                const zone = str(get(list, 0x9011) || get(list, 0x9010));
                note(found, 'date', d && `Taken ${d.text}${zone ? ` (UTC${zone.replace('-', '−')})` : ''}`);
                if (d) stamp(found, 'date', d.stamp);
            }
            const lens = [...new Set([str(get(list, 0xA433)), str(get(list, 0xA434))].filter(Boolean))];
            if (lens.length) note(found, 'camera', `Lens: ${lens.join(' ')}`);
            const settings = [];
            const f = num(get(list, 0x829D));
            if (f > 0) settings.push(`f/${+f.toFixed(1)}`);
            const x = num(get(list, 0x829A));
            if (x > 0) settings.push(x >= 1 ? `${+x.toFixed(1)} s` : `1/${Math.round(1 / x)} s`);
            const iso = num(get(list, 0x8827));
            if (iso > 0) settings.push(`ISO ${iso}`);
            const fl = num(get(list, 0x920A));
            if (fl > 0) settings.push(`${+fl.toFixed(1)} mm`);
            if (settings.length) note(found, 'camera', `Settings: ${settings.join(', ')}`);
            note(found, 'camera', lab('Serial number', str(get(list, 0xA431))));
            note(found, 'camera', lab('Lens serial number', str(get(list, 0xA435))));
            const maker = get(list, 0x927C);
            if (maker) note(found, 'camera', `The maker's private notes (${sizeText(maker.count)})`);
            if (get(list, 0xA430)) note(found, 'notes', lab('Owner name', str(get(list, 0xA430))));
            if (get(list, 0x9286)) note(found, 'notes', lab('Comment', comment(get(list, 0x9286))));
            if (get(list, 0xA420)) note(found, 'other', lab('A unique ID for this photo', str(get(list, 0xA420))));
            for (const e of list) {
                if (EXIF_KIND.has(e.tag)) found.add(EXIF_KIND.get(e.tag));
                else if (!EXIF_PLAIN.has(e.tag)) found.add('camera');
            }
        }

        if (gpsAt) {
            const list = ifd(gpsAt).list;
            if (list.some((e) => e.tag !== 0x0000)) {
                const ref = (tag) => str(get(list, tag));
                const dms = (tag) => { const e = get(list, tag); return e ? num(e, 0) + num(e, 1) / 60 + num(e, 2) / 3600 : NaN; };
                let lat = dms(0x0002);
                let lon = dms(0x0004);
                if (/S/i.test(ref(0x0001))) lat = -lat;
                if (/W/i.test(ref(0x0003))) lon = -lon;
                const c = coords(lat, lon);
                note(found, 'location', c ? c.text : 'GPS tags');
                if (c) stamp(found, 'location', c.stamp);
                const alt = num(get(list, 0x0006));
                if (Number.isFinite(alt)) note(found, 'location', `${Math.round(alt)} m ${num(get(list, 0x0005)) === 1 ? 'below' : 'above'} sea level`);
                const dir = num(get(list, 0x0011));
                if (Number.isFinite(dir)) note(found, 'location', `Facing ${Math.round(dir)}° (${COMPASS[Math.round((((dir % 360) + 360) % 360) / 45) % 8]})`);
                const speed = num(get(list, 0x000D));
                if (speed > 0) note(found, 'location', `Moving at ${+speed.toFixed(1)} ${ref(0x000C) === 'M' ? 'mph' : ref(0x000C) === 'N' ? 'knots' : 'km/h'}`);
            }
        }
    } catch {
        note(found, 'other');
    }
}

/** "29,57.066N" (XMP's way of writing GPS) → 29.9511 */
function xmpGps(s) {
    const m = /^(\d+),(\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?))?([NSEW])$/.exec(s || '');
    if (!m) return NaN;
    const v = +m[1] + +m[2] / 60 + (m[3] ? +m[3] / 3600 : 0);
    return /[SW]/.test(m[4]) ? -v : v;
}

/** XMP is Adobe's XML notes block: editing history, sometimes GPS, captions, AI labels. */
function readXmp(s, found) {
    const before = found.size;
    const attr = (name) => { const m = new RegExp(`${name}(?:="|>)([^"<]{1,300})`).exec(s); return m ? tidy(decodeXml(m[1])) : ''; };
    const li = (name) => { const m = new RegExp(`<${name}>[\\s\\S]{0,200}?<rdf:li[^>]*>([^<]{1,300})<`).exec(s); return m ? tidy(decodeXml(m[1])) : attr(name); };
    const hit = (re, kind) => { if (re.test(s)) found.add(kind); };
    hit(/tiff:Make|tiff:Model|aux:Lens|aux:SerialNumber|exifEX:Lens|exifEX:BodySerial|exif:ExposureTime|exif:FNumber/, 'camera');
    hit(/xmp:CreateDate|photoshop:DateCreated|exif:DateTimeOriginal|xmp:ModifyDate/, 'date');
    hit(/dc:creator|dc:description|dc:title|dc:rights|photoshop:Credit/, 'notes');
    hit(/xmpMM:|stEvt:|xmp:CreatorTool|photoshop:|crs:|lr:/, 'history');

    const mk = attr('tiff:Make');
    const md = attr('tiff:Model');
    if (mk || md) { noteSource(found, mk, md); note(found, 'camera', md.toLowerCase().startsWith(mk.toLowerCase()) ? md : `${mk} ${md}`); }
    note(found, 'camera', lab('Lens', attr('aux:Lens') || attr('exifEX:LensModel')));
    note(found, 'camera', lab('Serial number', attr('aux:SerialNumber') || attr('exifEX:BodySerialNumber')));

    const c = coords(xmpGps(attr('exif:GPSLatitude')), xmpGps(attr('exif:GPSLongitude')));
    if (c) { note(found, 'location', c.text); stamp(found, 'location', c.stamp); }
    else if (/GPS(Latitude|Longitude|Altitude)|exif:GPS|drone-dji:(Gps|Flight)/i.test(s)) note(found, 'location', 'GPS tags');

    for (const [name, label] of [['exif:DateTimeOriginal', 'Taken'], ['photoshop:DateCreated', 'Taken'], ['xmp:CreateDate', 'Created'], ['xmp:ModifyDate', 'Last changed']]) {
        const d = readableDate(attr(name));
        if (d) { note(found, 'date', `${label} ${d.text}`); if (label !== 'Last changed') stamp(found, 'date', d.stamp); }
    }

    if (/trainedAlgorithmicMedia/i.test(s)) note(found, 'ai', 'Labeled as made with AI');
    if (/c2pa/i.test(s)) note(found, 'ai', 'A pointer to content credentials (C2PA)');
    if (/MicroVideo|MotionPhoto/.test(s)) note(found, 'extra', 'Marked as a motion photo, with a short video packed in');
    if (/hdrgm:|Container:Directory|GContainer/.test(s)) note(found, 'extra', 'A map of extra pictures packed inside');

    note(found, 'notes', lab('Author', li('dc:creator')));
    note(found, 'notes', lab('Title', li('dc:title')));
    note(found, 'notes', lab('Caption', li('dc:description')));
    note(found, 'notes', lab('Copyright', li('dc:rights')));

    const tool = attr('xmp:CreatorTool');
    if (tool) note(found, 'history', `Made with ${tool}`);
    const agents = [...new Set([...s.matchAll(/stEvt:softwareAgent(?:="|>)([^"<]{1,80})/g)].map((m) => tidy(decodeXml(m[1]))))];
    if (agents.length) note(found, 'history', `Edited in ${agents.slice(0, 3).join(', ')}`);
    const edits = (s.match(/stEvt:action/g) || []).length;
    if (edits) note(found, 'history', `${edits} ${edits === 1 ? 'edit' : 'edits'} recorded`);
    if (/crs:|lr:/.test(s)) note(found, 'history', 'Lightroom / Camera Raw edit settings');
    if (/xmpMM:History/.test(s) && !edits) note(found, 'history', 'A history of saves');
    if (found.size === before && !found.has('history')) note(found, 'history', 'Editing notes (XMP)');
}

/* ---------- JPEG ---------- */

/** A 36-byte EXIF block holding one tag: which way is up. */
function orientationApp1(o) {
    return new Uint8Array([
        0xFF, 0xE1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // APP1, length 34, "Exif\0\0"
        0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF, first list at 8
        0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, o, 0x00, 0x00, // one tag: Orientation = o
        0x00, 0x00, 0x00, 0x00, // no second list
    ]);
}

/** Decides one JPEG block: true keeps it (it draws the picture or its colors), false drops it and notes what it was. */
function keepJpegBlock(m, body, found, setOrientation) {
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC8) return true; // frame + Huffman/arithmetic tables
    if (m >= 0xDB && m <= 0xDF) return true; // quantization tables, restart interval, hierarchical
    if (m >= 0xF0 && m <= 0xFD) return true; // JPEG extensions (part of the picture)
    switch (m) {
        case 0xE0: // JFIF: only its optional small preview is personal
            if ((startsWith(body, 'JFIF\0') && body.length >= 14 && (body[12] || body[13])) || startsWith(body, 'JFXX\0')) note(found, 'thumbnail', 'A small copy of the photo in the JFIF header');
            return false;
        case 0xE1:
            if (startsWith(body, 'Exif\0')) readExif(body.subarray(6), found, setOrientation);
            else if (startsWith(body, 'http://ns.adobe.com/x')) readXmp(utf8.decode(body), found);
            else note(found, 'other', `Other app data (${sizeText(body.length)})`);
            return false;
        case 0xE2:
            if (startsWith(body, 'ICC_PROFILE\0')) return true; // the color profile keeps colors right
            if (startsWith(body, 'MPF\0')) note(found, 'extra', 'An index of extra pictures packed after this one');
            else note(found, 'other', `Other app data (${sizeText(body.length)})`);
            return false;
        case 0xEE:
            if (startsWith(body, 'Adobe')) return true; // color transform flag, needed for some JPEGs
            note(found, 'other', `Other app data (${sizeText(body.length)})`);
            return false;
        case 0xEB: // APP11: JUMBF boxes, where C2PA content credentials live
            if (/c2pa|jumb/.test(latin(body.subarray(0, 4096)))) note(found, 'ai', c2paLine(body));
            else note(found, 'other', `Other app data (${sizeText(body.length)})`);
            return false;
        case 0xEC: // "Save for Web"
            note(found, 'history', 'Saved with Photoshop\'s Save for Web');
            return false;
        case 0xED: // Photoshop / IPTC
            note(found, 'history', 'A Photoshop block');
            readIptc(body, found);
            return false;
        case 0xFE: // comment
            note(found, 'notes', lab('Comment', utf8.decode(body)));
            return false;
        default:
            note(found, 'other', `Other app data (${sizeText(body.length)})`);
            return false;
    }
}

function cleanJpeg(b, found) {
    const parts = [b.subarray(0, 2)];
    let orientation = 1;
    let pos = 2;
    let ended = false;
    while (pos < b.length) {
        if (b[pos] !== 0xFF) throw new Error('broken jpeg');
        while (pos < b.length && b[pos] === 0xFF) pos++;
        if (pos >= b.length) break;
        const m = b[pos++];
        if (m === 0xD9) { parts.push(new Uint8Array([0xFF, 0xD9])); ended = true; break; }
        if (m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { parts.push(new Uint8Array([0xFF, m])); continue; }
        if (pos + 2 > b.length) throw new Error('broken jpeg');
        const len = u16be(b, pos);
        if (len < 2 || pos + len > b.length) throw new Error('broken jpeg');
        if (m === 0xDA) {
            // Start of scan: the picture data runs until the next real marker.
            let p = pos + len;
            while (p < b.length) {
                if (b[p] === 0xFF && p + 1 < b.length) {
                    const n = b[p + 1];
                    if (n === 0x00 || (n >= 0xD0 && n <= 0xD7)) { p += 2; continue; }
                    if (n === 0xFF) { p += 1; continue; }
                    break;
                }
                p++;
            }
            parts.push(b.subarray(pos - 2, p));
            pos = p;
            continue;
        }
        const body = b.subarray(pos + 2, pos + len);
        const where = jpegBlockName(m, body);
        if (inside(found, where, () => keepJpegBlock(m, body, found, (o) => { orientation = o; }))) parts.push(b.subarray(pos - 2, pos + len));
        else cut(found, where, len + 2);
        pos += len;
    }
    if (ended && pos < b.length) { // motion-photo video, HDR layer, leftovers
        inside(found, AFTER_END, () => note(found, 'extra', trailerLine(b.subarray(pos), false)));
        cut(found, AFTER_END, b.length - pos);
    }
    if (!ended) parts.push(new Uint8Array([0xFF, 0xD9])); // a cut-short file still gets a proper end
    if (orientation > 1 && orientation <= 8) parts.splice(1, 0, orientationApp1(orientation));
    return concat(parts);
}

/* ---------- PNG ---------- */

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB',
    'cICP', 'mDCV', 'mDCv', 'cLLI', 'cLLi', 'pHYs', 'bKGD', 'acTL', 'fcTL', 'fdAT']);
const PNG_AI_WORDS = /^(parameters|prompt|workflow|Dream|sd-metadata|invokeai_metadata|generation_data|negative_prompt)$/i;

function pngChunk(type, data) {
    const out = new Uint8Array(12 + data.length);
    putU32be(out, 0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    putU32be(out, 8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
}

function readPngText(type, data, found) {
    let k = 0;
    while (k < data.length && k < 80 && data[k] !== 0) k++;
    const word = ascii(data, 0, k);
    let text = '';
    if (type === 'tEXt') text = latin(data.subarray(k + 1));
    else if (type === 'iTXt' && data[k + 1] === 0) {
        let p = k + 3;
        while (p < data.length && data[p] !== 0) p++;
        p++;
        while (p < data.length && data[p] !== 0) p++;
        text = utf8.decode(data.subarray(p + 1));
    }
    if (word === 'XML:com.adobe.xmp') { if (text) readXmp(text, found); else note(found, 'history', 'Editing notes (XMP), compressed'); return; }
    if (/^parameters$/i.test(word)) {
        note(found, 'ai', text ? `Prompt: ${text.split(/\n/)[0]}` : 'An AI prompt');
        const steps = /Steps: [^\n]{0,120}/.exec(text);
        if (steps) note(found, 'ai', `AI settings: ${steps[0]}`);
        return;
    }
    if (/^(prompt|workflow)$/i.test(word)) { note(found, 'ai', `A ComfyUI ${word.toLowerCase()} saved inside (${sizeText(data.length)})`); return; }
    if (PNG_AI_WORDS.test(word)) { note(found, 'ai', text ? `${word}: ${text}` : word); return; }
    if (word === 'Comment' && /steps|sampler|prompt|seed/i.test(text)) { note(found, 'ai', `AI settings: ${text}`); return; }
    if (word === 'Creation Time') { const d = readableDate(text); note(found, 'date', `Created ${d ? d.text : text}`); return; }
    if (word === 'Software') { note(found, 'history', `Made with ${text}`); return; }
    if (/^Raw profile type/i.test(word)) { note(found, 'other', `Hidden ${word.replace(/^Raw profile type /i, '').toUpperCase()} data`); return; }
    note(found, 'notes', text ? `${word}: ${text}` : word);
}

function cleanPng(b, found) {
    const parts = [b.subarray(0, 8)];
    let orientation = 1;
    let afterHeader = 1;
    let pos = 8;
    let ended = false;
    while (pos + 12 <= b.length) {
        const len = u32be(b, pos);
        const type = ascii(b, pos + 4, 4);
        const end = pos + 12 + len;
        if (end > b.length) throw new Error('broken png');
        const data = b.subarray(pos + 8, pos + 8 + len);
        const critical = (type.charCodeAt(0) & 0x20) === 0; // unknown must-read chunks stay
        if (PNG_KEEP.has(type) || (critical && type !== 'CgBI')) {
            parts.push(b.subarray(pos, end));
            if (type === 'IHDR') afterHeader = parts.length;
        } else inside(found, pngChunkName(type, data), () => { cut(found, pngChunkName(type, data), 12 + len); if (type === 'eXIf') {
            readExif(startsWith(data, 'Exif\0') ? data.subarray(6) : data, found, (o) => { orientation = o; });
        } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
            readPngText(type, data, found);
        } else if (type === 'tIME' && len === 7) {
            const d = readableDate(`${u16be(data, 0)}:${String(data[2]).padStart(2, '0')}:${String(data[3]).padStart(2, '0')} ${String(data[4]).padStart(2, '0')}:${String(data[5]).padStart(2, '0')}:${String(data[6]).padStart(2, '0')}`);
            note(found, 'date', d && `Last changed ${d.text}`);
        } else if (type === 'caBX') note(found, 'ai', c2paLine(data));
        else if (type !== 'iDOT') note(found, 'other', `Other app data (${sizeText(len)})`); }); // iDOT is Apple's decoding hint: nothing personal
        pos = end;
        if (type === 'IEND') { ended = true; break; }
    }
    if (!ended) throw new Error('broken png');
    if (pos < b.length) { // bytes after the end, like a cropped screenshot's old tail
        inside(found, AFTER_END, () => note(found, 'extra', trailerLine(b.subarray(pos), true)));
        cut(found, AFTER_END, b.length - pos);
    }
    if (orientation > 1 && orientation <= 8) {
        const tiff = new Uint8Array([0x4D, 0x4D, 0x00, 0x2A, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
        parts.splice(afterHeader, 0, pngChunk('eXIf', tiff));
    }
    return concat(parts);
}

/* ---------- WebP ---------- */

const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

function cleanWebp(b, found) {
    const riffEnd = Math.min(b.length, 8 + u32le(b, 4));
    const parts = [];
    let pos = 12;
    while (pos + 8 <= riffEnd) {
        const type = ascii(b, pos, 4);
        const len = u32le(b, pos + 4);
        if (pos + 8 + len > b.length) throw new Error('broken webp');
        const data = b.subarray(pos + 8, pos + 8 + len);
        if (WEBP_KEEP.has(type)) {
            const chunk = new Uint8Array(8 + len + (len & 1));
            chunk.set(b.subarray(pos, pos + 8 + len));
            if (type === 'VP8X') chunk[8] &= ~0x0C; // the header no longer promises EXIF or XMP
            parts.push(chunk);
        } else {
            const where = type === 'EXIF' ? 'EXIF' : type === 'XMP ' ? 'XMP' : type === 'C2PA' ? 'Content credentials (C2PA)' : `${type.trim()} chunk`;
            inside(found, where, () => {
                if (type === 'EXIF') readExif(startsWith(data, 'Exif\0') ? data.subarray(6) : data, found);
                else if (type === 'XMP ') readXmp(utf8.decode(data), found);
                else if (type === 'C2PA') note(found, 'ai', c2paLine(data));
                else note(found, 'other', `Other app data (${sizeText(len)})`);
            });
            cut(found, where, 8 + len + (len & 1));
        }
        pos += 8 + len + (len & 1);
    }
    if (b.length > 8 + u32le(b, 4)) {
        inside(found, AFTER_END, () => note(found, 'extra', trailerLine(b.subarray(8 + u32le(b, 4)), false)));
        cut(found, AFTER_END, b.length - 8 - u32le(b, 4));
    }
    const body = concat(parts);
    const out = new Uint8Array(12 + body.length);
    out.set(b.subarray(0, 12));
    putU32le(out, 4, 4 + body.length);
    out.set(body, 12);
    return out;
}

/* ---------- MP4 / MOV ---------- */

const XMP_UUID = [0xBE, 0x7A, 0xCF, 0xCB, 0x97, 0xA9, 0x42, 0xE8, 0x9C, 0x71, 0x99, 0x94, 0x91, 0xE3, 0xAF, 0xAC];

function boxAt(b, p, end) {
    if (p + 8 > end) return null;
    let size = u32be(b, p);
    let head = 8;
    if (size === 1) {
        if (p + 16 > end) return null;
        size = u32be(b, p + 8) * 2 ** 32 + u32be(b, p + 12);
        head = 16;
    } else if (size === 0) size = end - p;
    if (size < head || p + size > end) return null;
    return { type: ascii(b, p + 4, 4), size, head };
}

/** Apple's video tags: a "keys" list and an "ilst" of values in the same order. */
function appleKeys(b) {
    const out = {};
    const find = (tag) => { for (let i = 4; i + 4 <= b.length; i++) if (b[i] === tag.charCodeAt(0) && ascii(b, i, 4) === tag) return i; return -1; };
    const ki = find('keys');
    const ii = find('ilst');
    if (ki < 4 || ii < 4) return out;
    const keysEnd = Math.min(b.length, ki - 4 + u32be(b, ki - 4));
    // keys: size, "keys", version + flags, how many, then each [size]["mdta"][name]
    const count = u32be(b, ki + 8);
    let p = ki + 12;
    const names = [];
    for (let i = 0; i < count && p + 8 <= keysEnd; i++) {
        const sz = u32be(b, p);
        if (sz < 8) break;
        names.push(ascii(b, p + 8, sz - 8));
        p += sz;
    }
    const ilstEnd = Math.min(b.length, ii - 4 + u32be(b, ii - 4));
    p = ii + 4;
    while (p + 16 <= ilstEnd) {
        const sz = u32be(b, p);
        if (sz < 8) break;
        const idx = u32be(b, p + 4);
        const d = p + 8;
        if (ascii(b, d + 4, 4) === 'data' && names[idx - 1]) out[names[idx - 1]] = tidy(utf8.decode(b.subarray(d + 16, Math.min(d + u32be(b, d), p + sz))));
        p += sz;
    }
    return out;
}

/** A QuickTime-style text tag (©mak, ©xyz…): either length + language + text, or a "data" box. */
function videoText(b, tag) {
    for (let i = 4; i + 8 <= b.length; i++) {
        if (b[i] !== tag.charCodeAt(0) || ascii(b, i, 4) !== tag) continue;
        const end = Math.min(b.length, i - 4 + u32be(b, i - 4));
        if (ascii(b, i + 8, 4) === 'data') return tidy(utf8.decode(b.subarray(i + 20, end)));
        const len = u16be(b, i + 4);
        if (len > 0 && i + 8 + len <= b.length) return tidy(utf8.decode(b.subarray(i + 8, i + 8 + len)));
    }
    return '';
}

/** Sorts the contents of a metadata box into kinds, with the real values. */
function readVideoNotes(bytes, found) {
    let any = false;
    for (let i = 0; i < bytes.length; i++) if (bytes[i]) { any = true; break; }
    if (!any) return;
    const s = latin(bytes);
    const before = found.size;
    if (/com\.apple\.quicktime/.test(s)) noteSource(found, 'Apple');
    else if (/com\.android\./.test(s)) noteSource(found, 'Google');
    if (/\xA9xyz|loci|location\.ISO6709|quicktime\.location/.test(s)) found.add('location');
    if (/\xA9mak|\xA9mod|\xA9swr|quicktime\.make|quicktime\.model|quicktime\.software|smta/.test(s)) found.add('camera');
    if (/quicktime\.creationdate|\xA9day|yrrc/.test(s)) found.add('date');
    if (/\xA9nam|\xA9cmt|\xA9des|\xA9ART|auth|titl|dscp/.test(s)) found.add('notes');
    if (/xmpmeta|<rdf:/.test(s)) readXmp(utf8.decode(bytes), found);
    if (/c2pa|jumb/.test(s)) note(found, 'ai', c2paLine(bytes));

    const keys = appleKeys(bytes);
    const place = iso6709(keys['com.apple.quicktime.location.ISO6709'] || videoText(bytes, '\xA9xyz'));
    if (place && place.c) {
        note(found, 'location', place.c.text);
        stamp(found, 'location', place.c.stamp);
        if (place.alt !== null && place.alt !== 0) note(found, 'location', `${Math.round(Math.abs(place.alt))} m ${place.alt < 0 ? 'below' : 'above'} sea level`);
    }
    if (!place || !place.c) {
        // 3GPP "loci": version, language, a place name, role, then longitude / latitude / altitude in 16.16 fixed point
        for (let i = 4; i + 24 <= bytes.length; i++) {
            if (bytes[i] !== 0x6C || ascii(bytes, i, 4) !== 'loci') continue;
            let p = i + 10;
            const nameStart = p;
            while (p < bytes.length && bytes[p] !== 0) p++;
            const placeName = tidy(utf8.decode(bytes.subarray(nameStart, p)));
            p += 2;
            if (p + 12 > bytes.length) break;
            const fixed = (o) => (((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) | 0) / 65536;
            const c = coords(fixed(p + 4), fixed(p));
            if (c) { note(found, 'location', c.text); stamp(found, 'location', c.stamp); }
            note(found, 'location', lab('Place name', placeName));
            break;
        }
    }
    const make = keys['com.apple.quicktime.make'] || videoText(bytes, '\xA9mak');
    const model = keys['com.apple.quicktime.model'] || videoText(bytes, '\xA9mod');
    if (make || model) { note(found, 'camera', model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`); stamp(found, 'camera', stampModel(model || make)); }
    note(found, 'camera', lab('Software', keys['com.apple.quicktime.software'] || videoText(bytes, '\xA9swr')));
    if (keys['com.android.version']) note(found, 'camera', `Android ${keys['com.android.version']}`);
    const made = readableDate(keys['com.apple.quicktime.creationdate'] || videoText(bytes, '\xA9day'));
    if (made) { note(found, 'date', `Recorded ${made.text}`); stamp(found, 'date', made.stamp); }
    const tool = videoText(bytes, '\xA9too');
    if (tool) note(found, 'history', `Made with ${tool}`);
    note(found, 'notes', lab('Title', keys['com.apple.quicktime.title'] || videoText(bytes, '\xA9nam')));
    note(found, 'notes', lab('Comment', keys['com.apple.quicktime.comment'] || videoText(bytes, '\xA9cmt')));
    note(found, 'notes', lab('Author', keys['com.apple.quicktime.author'] || videoText(bytes, '\xA9ART')));
    if (found.size === before) note(found, 'other', `Other app data (${sizeText(bytes.length)})`);
}

/** Renames a box to "free" and fills it with zeros, keeping its size so nothing after it moves. */
function blankBox(b, p, box) {
    b[p + 4] = 0x66; b[p + 5] = 0x72; b[p + 6] = 0x65; b[p + 7] = 0x65; // "free"
    b.fill(0, p + box.head, p + box.size);
}

/** Zeroes the created/modified times in mvhd, tkhd and mdhd. */
function zeroTimes(b, at, found, movie = false) {
    const v1 = b[at] === 1;
    const from = at + 4;
    const to = from + (v1 ? 16 : 8);
    for (let i = from; i < to && i < b.length; i++) {
        if (!b[i]) continue;
        if (movie) {
            // seconds since 1904, in UTC
            const secs = v1 ? u32be(b, from) * 2 ** 32 + u32be(b, from + 4) : u32be(b, from);
            const when = new Date((secs - 2082844800) * 1000);
            if (secs > 2082844800 && !Number.isNaN(when.getTime())) {
                const d = readableDate(when.toISOString());
                if (d) { note(found, 'date', `Recorded ${d.text} (UTC)`); stamp(found, 'date', d.stamp); }
            }
        }
        found.add('date');
        b.fill(0, from, Math.min(to, b.length));
        break;
    }
}

/** Walks moov: blanks metadata boxes, zeroes times, and notes tracks that carry location in the video data itself. */
function walkMoov(b, start, end, depth, found, leftover) {
    let p = start;
    while (p < end) {
        const box = boxAt(b, p, end);
        if (!box) break;
        const t = box.type;
        if (t === 'mvhd' || t === 'tkhd' || t === 'mdhd') { inside(found, 'Recording times', () => zeroTimes(b, p + box.head, found, t === 'mvhd')); cut(found, 'Recording times', 0, 'blanked'); }
        else if (t === 'udta' || t === 'meta' || t === 'XMP_'
            || (t === 'uuid' && (depth === 0 || XMP_UUID.every((v, i) => b[p + box.head + i] === v)))) {
            const where = t === 'XMP_' || t === 'uuid' ? 'XMP' : 'Video tags';
            inside(found, where, () => readVideoNotes(b.subarray(p + box.head, p + box.size), found));
            blankBox(b, p, box);
            cut(found, where, box.size, 'blanked');
        } else if (t === 'trak' || t === 'mdia' || t === 'minf' || t === 'stbl') {
            walkMoov(b, p + box.head, p + box.size, depth + 1, found, leftover);
        } else if (t === 'stsd') {
            // A GoPro/360 camera motion track, or Apple timed location, keeps GPS in the video data itself.
            const entry = ascii(b, p + box.head + 12, 4);
            if (entry === 'gpmd' || entry === 'camm') leftover.add('location');
            if (entry === 'mebx' && /ISO6709|location/.test(latin(b.subarray(p, p + box.size)))) leftover.add('location');
        }
        p += box.size;
    }
}

/** Reads a top-level box header from its first 16 bytes; `room` is how much of the file is left. */
function topBox(h, room) {
    if (h.length < 8) return null;
    let size = u32be(h, 0);
    let head = 8;
    if (size === 1) {
        if (h.length < 16) return null;
        size = u32be(h, 8) * 2 ** 32 + u32be(h, 12);
        head = 16;
    } else if (size === 0) size = room;
    if (size < head || size > room) return null;
    return { type: ascii(h, 4, 4), size, head };
}

async function cleanVideo(file, found, leftover, type) {
    const size = file.size;
    const parts = [];
    let pos = 0;
    let sawMoov = false;
    while (pos < size) {
        const box = topBox(await readBytes(file, pos, Math.min(size, pos + 16)), size - pos);
        if (!box || !/^[\x20-\x7E\xA9]{4}$/.test(box.type)) {
            if (sawMoov && pos > 0) { inside(found, AFTER_END, () => found.add('extra')); cut(found, AFTER_END, size - pos); break; } // junk tacked on after the video
            throw new Error('broken video');
        }
        if (box.type === 'moov') {
            sawMoov = true;
            const b = await readBytes(file, pos, pos + box.size);
            walkMoov(b, box.head, box.size, 0, found, leftover);
            parts.push(b);
        } else if (box.type === 'udta' || box.type === 'meta' || box.type === 'uuid' || box.type === 'XMP_') {
            if (box.size > 64 * 2 ** 20) throw new Error('too big');
            const b = await readBytes(file, pos, pos + box.size);
            const where = box.type === 'XMP_' || box.type === 'uuid' ? 'XMP' : 'Video tags';
            inside(found, where, () => readVideoNotes(b.subarray(box.head), found));
            blankBox(b, 0, box);
            cut(found, where, box.size, 'blanked');
            parts.push(b);
        } else {
            parts.push(file.slice(pos, pos + box.size));
        }
        pos += box.size;
    }
    if (!sawMoov) throw new Error('broken video');
    return new Blob(parts, { type });
}

/* ---------- the one call the page uses ---------- */

/**
 * Cleans one file. Returns
 *   { ok: true, format, blob, ext, type, video, removed: [...kinds], leftover: [...kinds] }
 * or { ok: false, format, reason } when the file can't be cleaned here.
 */
export async function cleanFile(file, name = '') {
    const format = sniff(await readBytes(file, 0, 32));
    const info = FORMATS[format];
    if (!info) return { ok: false, format, reason: format };
    const removed = tracked();
    const leftover = new Set();
    let blob;
    try {
        if (info.video) blob = await cleanVideo(file, removed, leftover, info.type);
        else blob = new Blob([CLEANERS[format](new Uint8Array(await file.arrayBuffer()), removed)], { type: info.type });
        // Read the clean copy again: anything still found is leftover.
        const again = new Set();
        if (info.video) await cleanVideo(blob, again, again, info.type);
        else CLEANERS[format](new Uint8Array(await blob.arrayBuffer()), again);
        for (const k of again) leftover.add(k);
    } catch {
        return { ok: false, format, reason: 'broken' };
    }
    if (DATE_IN_NAME.test(name)) inside(removed, 'File name', () => note(removed, 'name', name));
    const order = (set) => KIND_ORDER.filter((k) => set.has(k));
    return { ok: true, format, blob, ext: info.ext, type: info.type, video: !!info.video, removed: order(removed), leftover: order(leftover), source: removed.source || null,
        details: removed.details || {}, stamps: removed.stamps || {}, thumb: removed.thumb || null,
        // what came out, block by block, and where each kind was hidden
        blocks: removed.blocks.map((b) => ({ ...b, kinds: KIND_ORDER.filter((k) => removed.where[k] && removed.where[k].has(b.where)) })),
        where: Object.fromEntries(KIND_ORDER.filter((k) => removed.where[k]).map((k) => [k, [...removed.where[k]]])) };
}

const CLEANERS = { jpeg: cleanJpeg, png: cleanPng, webp: cleanWebp };
