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

/** Reads a TIFF-style EXIF block. Adds the kinds it holds; reports the orientation tag. */
function readExif(t, found, setOrientation = () => {}) {
    try {
        if (t.length < 8) { found.add('other'); return; }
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
        const ifd0 = ifd(g32(4));
        const text = (e) => {
            if (e.type !== 2 || !e.count) return '';
            const at = e.count <= 4 ? e.at : g32(e.at);
            return ascii(t, at, Math.min(e.count, 64)).replace(/\0[\s\S]*$/, '').trim();
        };
        const make = ifd0.list.find((e) => e.tag === 0x010F);
        const model = ifd0.list.find((e) => e.tag === 0x0110);
        if (make) noteSource(found, text(make), model ? text(model) : '');
        let exifAt = 0;
        let gpsAt = 0;
        for (const e of ifd0.list) {
            if (e.tag === 0x0112) setOrientation(e.type === 3 ? g16(e.at) : 1);
            else if (e.tag === 0x8769) exifAt = g32(e.at);
            else if (e.tag === 0x8825) gpsAt = g32(e.at);
            else if (IFD0_KIND.has(e.tag)) found.add(IFD0_KIND.get(e.tag));
            else if (!IFD0_PLAIN.has(e.tag)) found.add('other');
        }
        if (ifd0.next) {
            try { if (ifd(ifd0.next).list.length) found.add('thumbnail'); } catch { found.add('other'); }
        }
        if (exifAt) {
            for (const e of ifd(exifAt).list) {
                if (EXIF_KIND.has(e.tag)) found.add(EXIF_KIND.get(e.tag));
                else if (!EXIF_PLAIN.has(e.tag)) found.add('camera');
            }
        }
        if (gpsAt && ifd(gpsAt).list.some((e) => e.tag !== 0x0000)) found.add('location');
    } catch {
        found.add('other');
    }
}

/** XMP is Adobe's XML notes block; sorts what it carries into kinds. Anything else counts as editing history. */
function readXmp(s, found) {
    const before = found.size;
    const make = /tiff:Make(?:="|>)([^"<]{1,40})/.exec(s);
    if (make) noteSource(found, make[1], (/tiff:Model(?:="|>)([^"<]{1,40})/.exec(s) || [])[1]);
    const hit = (re, kind) => { if (re.test(s)) found.add(kind); };
    hit(/GPS(Latitude|Longitude|Altitude)|exif:GPS|drone-dji:(Gps|Flight)/i, 'location');
    hit(/tiff:Make|tiff:Model|aux:Lens|aux:SerialNumber|exifEX:Lens|exifEX:BodySerial|exif:ExposureTime|exif:FNumber/, 'camera');
    hit(/xmp:CreateDate|photoshop:DateCreated|exif:DateTimeOriginal|xmp:ModifyDate/, 'date');
    hit(/c2pa|trainedAlgorithmicMedia|DigitalSourceType/i, 'ai');
    hit(/MicroVideo|MotionPhoto|Container:Directory|GContainer|hdrgm:/, 'extra');
    hit(/dc:creator|dc:description|dc:title|dc:rights|photoshop:Credit/, 'notes');
    hit(/xmpMM:|stEvt:|xmp:CreatorTool|photoshop:|crs:|lr:/, 'history');
    if (found.size === before && !found.has('history')) found.add('history');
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
            if ((startsWith(body, 'JFIF\0') && body.length >= 14 && (body[12] || body[13])) || startsWith(body, 'JFXX\0')) found.add('thumbnail');
            return false;
        case 0xE1:
            if (startsWith(body, 'Exif\0')) readExif(body.subarray(6), found, setOrientation);
            else if (startsWith(body, 'http://ns.adobe.com/x')) readXmp(latin(body), found);
            else found.add('other');
            return false;
        case 0xE2:
            if (startsWith(body, 'ICC_PROFILE\0')) return true; // the color profile keeps colors right
            found.add(startsWith(body, 'MPF\0') ? 'extra' : 'other');
            return false;
        case 0xEE:
            if (startsWith(body, 'Adobe')) return true; // color transform flag, needed for some JPEGs
            found.add('other');
            return false;
        case 0xEB: { // APP11: JUMBF boxes, where C2PA content credentials live
            const s = latin(body.subarray(0, 4096));
            found.add(/c2pa|jumb/.test(s) ? 'ai' : 'other');
            return false;
        }
        case 0xEC: case 0xED: // "Save for Web" and Photoshop/IPTC blocks
            found.add('history');
            return false;
        case 0xFE: // comment
            found.add('notes');
            return false;
        default:
            found.add('other');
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
        if (keepJpegBlock(m, b.subarray(pos + 2, pos + len), found, (o) => { orientation = o; })) parts.push(b.subarray(pos - 2, pos + len));
        pos += len;
    }
    if (ended && pos < b.length) found.add('extra'); // motion-photo video, HDR layer, leftovers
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
    if (word === 'XML:com.adobe.xmp') {
        if (type === 'iTXt' && data[k + 1] === 0) readXmp(latin(data.subarray(k)), found);
        else found.add('history');
    } else if (PNG_AI_WORDS.test(word)) found.add('ai');
    else if (word === 'Comment' && /steps|sampler|prompt|seed/i.test(latin(data.subarray(k, k + 4096)))) found.add('ai');
    else if (word === 'Creation Time') found.add('date');
    else if (word === 'Software') found.add('history');
    else if (/^Raw profile type/i.test(word)) found.add('other');
    else found.add('notes');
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
        } else if (type === 'eXIf') {
            readExif(startsWith(data, 'Exif\0') ? data.subarray(6) : data, found, (o) => { orientation = o; });
        } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
            readPngText(type, data, found);
        } else if (type === 'tIME') found.add('date');
        else if (type === 'caBX') found.add('ai');
        else if (type !== 'iDOT') found.add('other'); // iDOT is Apple's decoding hint: nothing personal
        pos = end;
        if (type === 'IEND') { ended = true; break; }
    }
    if (!ended) throw new Error('broken png');
    if (pos < b.length) found.add('extra'); // bytes after the end, like a cropped screenshot's old tail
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
        } else if (type === 'EXIF') readExif(startsWith(data, 'Exif\0') ? data.subarray(6) : data, found);
        else if (type === 'XMP ') readXmp(latin(data), found);
        else if (type === 'C2PA') found.add('ai');
        else found.add('other');
        pos += 8 + len + (len & 1);
    }
    if (b.length > 8 + u32le(b, 4)) found.add('extra');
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

/** Sorts the contents of a metadata box into kinds. */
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
    if (/xmpmeta|<rdf:/.test(s)) readXmp(s, found);
    if (/c2pa|jumb/.test(s)) found.add('ai');
    if (found.size === before) found.add('other');
}

/** Renames a box to "free" and fills it with zeros, keeping its size so nothing after it moves. */
function blankBox(b, p, box) {
    b[p + 4] = 0x66; b[p + 5] = 0x72; b[p + 6] = 0x65; b[p + 7] = 0x65; // "free"
    b.fill(0, p + box.head, p + box.size);
}

/** Zeroes the created/modified times in mvhd, tkhd and mdhd. */
function zeroTimes(b, at, found) {
    const v1 = b[at] === 1;
    const from = at + 4;
    const to = from + (v1 ? 16 : 8);
    for (let i = from; i < to && i < b.length; i++) {
        if (b[i]) { found.add('date'); b.fill(0, from, Math.min(to, b.length)); break; }
    }
}

/** Walks moov: blanks metadata boxes, zeroes times, and notes tracks that carry location in the video data itself. */
function walkMoov(b, start, end, depth, found, leftover) {
    let p = start;
    while (p < end) {
        const box = boxAt(b, p, end);
        if (!box) break;
        const t = box.type;
        if (t === 'mvhd' || t === 'tkhd' || t === 'mdhd') zeroTimes(b, p + box.head, found);
        else if (t === 'udta' || t === 'meta' || t === 'XMP_'
            || (t === 'uuid' && (depth === 0 || XMP_UUID.every((v, i) => b[p + box.head + i] === v)))) {
            readVideoNotes(b.subarray(p + box.head, p + box.size), found);
            blankBox(b, p, box);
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
            if (sawMoov && pos > 0) { found.add('extra'); break; } // junk tacked on after the video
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
            readVideoNotes(b.subarray(box.head), found);
            blankBox(b, 0, box);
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
    const removed = new Set();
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
    if (DATE_IN_NAME.test(name)) removed.add('name');
    const order = (set) => KIND_ORDER.filter((k) => set.has(k));
    return { ok: true, format, blob, ext: info.ext, type: info.type, video: !!info.video, removed: order(removed), leftover: order(leftover), source: removed.source || null };
}

const CLEANERS = { jpeg: cleanJpeg, png: cleanPng, webp: cleanWebp };
