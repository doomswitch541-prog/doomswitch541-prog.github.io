// Day or night, picked before the first paint: the choice saved by the switch, or else the phone's own setting.
(function () {
    var t = null;
    try { t = localStorage.getItem('scrub-theme'); } catch (e) {}
    if (t !== 'day' && t !== 'night') t = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day';
    document.documentElement.setAttribute('data-theme', t);
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', t === 'night' ? '#0b1220' : '#ebeae6');
})();
