// === RG HQ: shared navigation ===
// The one list of where everything is, and the corner menu button + slide-out drawer built from it.
// Loaded ahead of js/site.js on the pages that use the top pill, and on its own by pages that bring
// their own look (the screensaver), which call SiteNavigation.buildDrawer(path) themselves.
// Colours and spacing come from CSS variables, so each page tints the drawer its own way.

// === Shared Navigation ===
const SiteNavigation = {
    // Categories mirror the rgpages split. A group with `href` makes its label a
    // tap target for that category's gallery landing; the links under it go
    // straight to the pieces. Weather and the screensaver are visuals too.
    groups: [
        // A third entry marks a link that doesn't go anywhere now: it shows greyed with that note.
        { label: 'HQ', links: [
            ['/', 'Home'],
            ['/365', '365', 'private repo now'],
            ['/directory', 'Directory'],
            ['/4os-castle/', "4o's castle"],
        ]},
        { label: 'Visuals', href: '/visuals', links: [
            ['/rgmeteo/', 'Weather'],
            ['/screensaver', 'Screensaver'],
            ['/observatory', 'Observatory'],
            ['/refusal-art', 'Refusal art'],
            ['/visuals', 'Gallery'],
        ]},
        { label: 'Archive', href: '/archive', links: [
            ['/archive/books', 'Books'],
            ['/archive', 'Collections'],
        ]},
        { label: 'Listen', href: '/music', links: [
            ['/music/broadcast', 'RG Broadcast'],
        ]},
        { label: 'TBP', href: '/tbp', links: [
            ['/tbp/lahey', 'The Liquor Weather Report'],
            ['/tbp/rickyisms', 'Rickyisms'],
        ]},
        { label: 'Tools', links: [
            ['/scrub/', 'Photo Scrubber'],
        ]},
    ],

    init() {
        const path = location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';

        // Theme menu lives in the pill's right side (unchanged).
        const navRight = document.querySelector('.nav-right');
        if (navRight && document.getElementById('theme-switch') && !document.getElementById('theme-menu')) {
            const themeMenu = document.createElement('div');
            themeMenu.id = 'theme-menu';
            themeMenu.className = 'theme-menu';
            themeMenu.innerHTML = renderThemeButtons();
            navRight.appendChild(themeMenu);
        }

        // The pill stays as it is (RG + theme). Navigation now lives in a
        // corner button that opens a slide-out drawer.
        if (document.querySelector('.navbar') && !document.querySelector('.nav-menu-btn')) {
            this.buildDrawer(path);
        }
    },

    buildDrawer(path) {
        const btn = document.createElement('button');
        btn.className = 'nav-menu-btn';
        btn.setAttribute('aria-label', 'Open menu');
        btn.setAttribute('aria-expanded', 'false');
        btn.innerHTML = '<span class="bars"><span></span><span></span><span></span></span>';

        const scrim = document.createElement('div');
        scrim.className = 'nav-scrim';

        // Each category is a collapsing accordion: a header row that toggles its
        // submenu open. Keeps the drawer to a short stack of headers until you
        // pick one. The group holding the current page starts open.
        const drawer = document.createElement('aside');
        drawer.className = 'nav-drawer';
        drawer.setAttribute('aria-hidden', 'true');
        drawer.innerHTML =
            '<div class="nav-drawer-head">' +
                '<span class="nav-drawer-brand">RG&nbsp;HQ</span>' +
                '<button class="nav-drawer-close" aria-label="Close menu">&times;</button>' +
            '</div>' +
            '<nav class="nav-drawer-links">' +
                this.groups.map((group, groupIndex) => {
                    const subId = `nav-sub-${groupIndex}`;
                    const isOpen = (group.href && path === group.href) ||
                                   group.links.some(([href]) => href === path);
                    return `<section class="nav-drawer-group${isOpen ? ' is-open' : ''}">` +
                        `<button class="nav-drawer-cat" style="--i:${groupIndex}" aria-expanded="${isOpen}" aria-controls="${subId}">` +
                            `<span class="nav-drawer-cat-label">${group.label}</span>` +
                            '<span class="nav-drawer-cat-rule" aria-hidden="true"></span>' +
                            '<span class="nav-drawer-cat-chevron" aria-hidden="true">&rsaquo;</span>' +
                        '</button>' +
                        `<div class="nav-drawer-sub${isOpen ? ' open' : ''}" id="${subId}">` +
                            '<div class="nav-drawer-sub-inner">' +
                            group.links.map(([href, label, note]) => note
                                ? `<span class="nav-drawer-private" aria-disabled="true" title="${label} is a ${note}">` +
                                  `<span class="nav-drawer-label">${label}</span><span class="private-note">${note}</span></span>`
                                : `<a href="${href}"${path === href ? ' aria-current="page"' : ''}>` +
                                  `<span class="nav-drawer-label">${label}</span><span class="nav-drawer-arrow">&rsaquo;</span></a>`
                            ).join('') +
                            '</div>' +
                        '</div>' +
                    '</section>';
                }).join('') +
            '</nav>';

        document.body.append(scrim, drawer, btn);

        // iOS-safe accordion: each header owns its own click handler, toggling
        // only its own submenu. No hover-open, no document-level race.
        drawer.querySelectorAll('.nav-drawer-cat').forEach((cat) => {
            cat.addEventListener('click', () => {
                const willOpen = cat.getAttribute('aria-expanded') !== 'true';
                cat.setAttribute('aria-expanded', String(willOpen));
                const sub = document.getElementById(cat.getAttribute('aria-controls'));
                if (sub) sub.classList.toggle('open', willOpen);
                cat.closest('.nav-drawer-group').classList.toggle('is-open', willOpen);
            });
        });

        // iOS-safe open/close: real <button> + a real scrim element each own their
        // own click handler. No document-level click race, no CSS :hover opening —
        // both of which were why the tap-to-open failed on iPhone.
        const open = () => {
            document.body.classList.add('nav-open');
            btn.setAttribute('aria-expanded', 'true');
            drawer.setAttribute('aria-hidden', 'false');
        };
        const close = () => {
            document.body.classList.remove('nav-open');
            btn.setAttribute('aria-expanded', 'false');
            drawer.setAttribute('aria-hidden', 'true');
        };
        btn.addEventListener('click', () =>
            document.body.classList.contains('nav-open') ? close() : open());
        scrim.addEventListener('click', close);
        drawer.querySelector('.nav-drawer-close').addEventListener('click', close);
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    },
};
