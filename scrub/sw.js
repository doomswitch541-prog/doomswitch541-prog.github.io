/* Photo Scrubber: keeps a copy of the page on the phone so it works with no connection,
   and takes in photos shared from the gallery (Android, once installed).
   Shared photos are put straight into the page's own storage on the phone and handed to the
   page; nothing is sent anywhere. Scope: /scrub/ only, the rest of RG HQ is untouched. */

const VERSION = 'scrub-20261219b';
const FILES = [
    '/scrub/',
    '/scrub/help/',
    '/scrub/scrub.css',
    '/scrub/app.js',
    '/scrub/theme-boot.js',
    '/scrub/theme.js',
    '/scrub/clean.js',
    '/scrub/editor.js',
    '/scrub/tour.js',
    '/scrub/vendor/augmented-ui/augmented-ui.min.css',
    '/scrub/sample.js',
    '/scrub/art/sea.jpg',
    '/scrub/fonts/manrope.woff2',
    '/scrub/fonts/cormorant-italic-600.woff2',
    '/scrub/manifest.webmanifest',
    '/scrub/icons/scrub-32.png',
    '/scrub/icons/scrub-180.png',
    '/scrub/icons/scrub-192.png',
    '/scrub/icons/scrub-512.png',
    '/scrub/icons/scrub-maskable-512.png',
];

self.addEventListener('install', (e) => {
    e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
    e.waitUntil(caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith('scrub-') && k !== VERSION && k !== 'scrub-inbox').map((k) => caches.delete(k))))
        .then(() => self.clients.claim()));
});

async function receiveShare(request) {
    const form = await request.formData();
    const inbox = await caches.open('scrub-inbox');
    for (const old of await inbox.keys()) await inbox.delete(old);
    let i = 0;
    for (const f of form.getAll('media')) {
        if (!(f instanceof File)) continue;
        await inbox.put(`/scrub/inbox/${i++}`, new Response(f, {
            headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || '') },
        }));
    }
    return Response.redirect('/scrub/?shared=1', 303);
}

self.addEventListener('fetch', (e) => {
    const url = new URL(e.request.url);
    if (url.origin !== self.location.origin || !url.pathname.startsWith('/scrub/')) return;
    if (e.request.method === 'POST' && url.pathname === '/scrub/share-target') {
        e.respondWith(receiveShare(e.request));
        return;
    }
    if (e.request.method !== 'GET') return;
    e.respondWith(caches.open(VERSION)
        .then((c) => c.match(e.request, { ignoreSearch: true }))
        .then((hit) => hit || fetch(e.request)));
});
