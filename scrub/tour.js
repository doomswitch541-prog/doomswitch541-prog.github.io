/* Photo Scrubber: the cards on the front page that show what it cleans.
   The swipe is the browser's own scroll-snap; this adds the dots, the arrows and the arrow keys.
   It only moves when a finger, a click or a key moves it. */

export function startTour() {
    const track = document.getElementById('tour');
    if (!track) return;
    const cards = [...track.querySelectorAll('.tour-card')];
    const dots = document.getElementById('tour-dots');
    const prev = document.getElementById('tour-prev');
    const next = document.getElementById('tour-next');
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    let current = 0;

    const leftOf = (i) => cards[i].offsetLeft - cards[0].offsetLeft;

    function go(i) {
        const to = Math.max(0, Math.min(cards.length - 1, i));
        track.scrollTo({ left: leftOf(to), behavior: still.matches ? 'auto' : 'smooth' });
    }

    const dotButtons = cards.map((card, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tour-dot';
        b.setAttribute('aria-label', `Card ${i + 1} of ${cards.length}: ${card.querySelector('h3').textContent}`);
        b.addEventListener('click', () => go(i));
        dots.append(b);
        return b;
    });

    function update() {
        const max = track.scrollWidth - track.clientWidth;
        let i = 0;
        if (track.scrollLeft >= max - 2) i = cards.length - 1;
        else {
            let best = Infinity;
            cards.forEach((_, k) => {
                const d = Math.abs(leftOf(k) - track.scrollLeft);
                if (d < best) { best = d; i = k; }
            });
        }
        current = i;
        dotButtons.forEach((b, k) => b.setAttribute('aria-current', String(k === i)));
        prev.disabled = i === 0;
        next.disabled = i === cards.length - 1;
    }

    let frame = 0;
    track.addEventListener('scroll', () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(update);
    }, { passive: true });
    prev.addEventListener('click', () => go(current - 1));
    next.addEventListener('click', () => go(current + 1));
    track.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); go(current + 1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); go(current - 1); }
    });
    // the arrows ride the photo's sides, centered on it at any width
    const stage = track.parentElement;
    function placeArrows() {
        const photo = cards[0].querySelector('.card-photo');
        if (!photo) return;
        const top = photo.getBoundingClientRect().top - stage.getBoundingClientRect().top + photo.offsetHeight / 2 - prev.offsetHeight / 2;
        stage.style.setProperty('--arrow-top', `${Math.round(top)}px`);
    }

    addEventListener('resize', () => { update(); placeArrows(); });
    update();
    placeArrows();
}
