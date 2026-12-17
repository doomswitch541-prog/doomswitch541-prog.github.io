// === RG HQ: the shared menu, on a page that keeps its own look ===
// Pages with the top pill get the menu from js/site.js. A page that has no pill (SlamViz) loads js/site-nav.js
// and then this file: it builds the same corner button and drawer from the same list, and if the page's own row
// of links asks for it (<nav class="sitenav" data-menu>), the button joins that row as its first pill.
document.addEventListener('DOMContentLoaded', () => {
    if (typeof SiteNavigation === 'undefined' || document.querySelector('.nav-menu-btn')) return;
    const path = location.pathname.replace(/(index)?\.html$/, '').replace(/\/$/, '') || '/';
    SiteNavigation.buildDrawer(path);
    const row = document.querySelector('.sitenav[data-menu]'), button = document.querySelector('.nav-menu-btn');
    if (row && button) row.prepend(button);
});
