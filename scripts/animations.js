// Animation & ambient micro-interaction helpers

let moistureAnimId = null;
let tempAnimId = null;

export function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
}

// Damped spring overshoot for analog needle settle
export function easeOutBackSubtle(t) {
    const c1 = 0.85;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

export function animateGauge(type, fromAngle, toAngle, fromVal, toVal, durationMs, easeFn, onStep, onDone) {
    if (type === 'moisture' && moistureAnimId !== null) {
        cancelAnimationFrame(moistureAnimId);
        moistureAnimId = null;
    }
    if (type === 'temperature' && tempAnimId !== null) {
        cancelAnimationFrame(tempAnimId);
        tempAnimId = null;
    }

    const startTime = performance.now();
    function frame(now) {
        const elapsed = now - startTime;
        const t = Math.min(1, elapsed / durationMs);
        const eased = easeFn(t);
        const angle = fromAngle + (toAngle - fromAngle) * eased;
        const val = fromVal + (toVal - fromVal) * eased;

        onStep(angle, val);

        if (t < 1) {
            const id = requestAnimationFrame(frame);
            if (type === 'moisture') moistureAnimId = id;
            else tempAnimId = id;
        } else {
            if (type === 'moisture') moistureAnimId = null;
            else tempAnimId = null;
            if (onDone) onDone();
        }
    }

    const id = requestAnimationFrame(frame);
    if (type === 'moisture') moistureAnimId = id;
    else tempAnimId = id;
}

export function triggerDigitTick(el) {
    if (!el) return;
    el.classList.remove('digit-tick');
    void el.offsetWidth;
    el.classList.add('digit-tick');
}

export function triggerPacketPulse(dotEl) {
    if (!dotEl) return;
    dotEl.classList.remove('packet-pulse');
    void dotEl.offsetWidth;
    dotEl.classList.add('packet-pulse');
}

export function triggerPeakPop(markerEl) {
    if (!markerEl) return;
    markerEl.classList.remove('pop');
    void markerEl.offsetWidth;
    markerEl.classList.add('pop');
}

export function spinElementOnce(el) {
    if (!el) return;
    el.classList.remove('spinning');
    void el.offsetWidth;
    el.classList.add('spinning');
}

export function toggleThemeWithWipe(triggerEl, applyThemeFn) {
    const rect = triggerEl?.getBoundingClientRect();
    if (rect) {
        document.documentElement.style.setProperty('--wipe-x', `${rect.left + rect.width / 2}px`);
        document.documentElement.style.setProperty('--wipe-y', `${rect.top + rect.height / 2}px`);
    }
    if (document.startViewTransition) {
        document.startViewTransition(() => applyThemeFn());
    } else {
        applyThemeFn();
    }
}

export function updateMoistureAtmosphere(cardEl, clamped, pumpState, minT, maxT) {
    if (!cardEl) return;
    cardEl.classList.remove('rain-light', 'rain-steady', 'rain-heavy');
    if (pumpState === 'ON' || clamped > maxT) {
        cardEl.classList.add('rain-heavy');
    } else if (clamped >= minT) {
        cardEl.classList.add('rain-steady');
    } else {
        cardEl.classList.add('rain-light');
    }
}

export function updateTempAtmosphere(cardEl, clamped, heaterState, minT, maxT) {
    if (!cardEl) return;
    cardEl.classList.remove('flame-cool', 'flame-optimal', 'flame-hot');
    if (heaterState === 'ON' || clamped > maxT) {
        cardEl.classList.add('flame-hot');
    } else if (clamped >= minT) {
        cardEl.classList.add('flame-optimal');
    } else {
        cardEl.classList.add('flame-cool');
    }
}

export function initMoistureRain() {
    const card = document.getElementById('moistureCard');
    const shadowsContainer = document.getElementById('moistureRainShadows');
    const dropsContainer = document.getElementById('moistureRainDrops');
    if (!card || !shadowsContainer || !dropsContainer) return;

    const updateRainTravel = () => {
        card.style.setProperty('--rain-travel', `${card.clientHeight || 420}px`);
    };
    updateRainTravel();
    if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(updateRainTravel).observe(card);
    } else {
        window.addEventListener('resize', updateRainTravel);
    }

    const dropCount = 90;
    const shadowFrag = document.createDocumentFragment();
    const dropFrag = document.createDocumentFragment();

    for (let i = 0; i < dropCount; i++) {
        const x = Math.random();
        const y = Math.random();
        const dropSize = 3 + Math.floor(Math.random() * 12) + 1;
        const dropTime = 5 + Math.floor(Math.random() * 24) + 1;
        const dropWidth = dropSize;
        const dropStretch = (3 * dropSize) / dropTime;
        const dropDuration = (Math.random() * 50) + 1;
        const dropDelay = -(Math.random() * dropDuration);
        const dropHeight = dropWidth + dropStretch;

        const drop = document.createElement('div');
        drop.className = 'rain-drop';
        drop.style.left = `${(x * 100).toFixed(2)}%`;
        drop.style.top = `${(y * 100).toFixed(2)}%`;
        drop.style.width = `${dropWidth}px`;
        drop.style.height = `${dropHeight.toFixed(2)}px`;
        drop.style.backgroundSize = `${dropWidth}px ${dropHeight.toFixed(2)}px`;
        drop.style.backgroundPosition = `${(x * 100).toFixed(2)}% ${(y * 100).toFixed(2)}%`;
        drop.style.animation = `${dropDuration.toFixed(2)}s streaking infinite linear`;
        drop.style.animationDelay = `${dropDelay.toFixed(2)}s`;

        const shadow = document.createElement('div');
        shadow.className = 'rain-shadow';
        shadow.style.left = `${(x * 100).toFixed(2)}%`;
        shadow.style.top = `${(y * 100).toFixed(2)}%`;
        shadow.style.width = `${Math.max(1, dropWidth - 4)}px`;
        shadow.style.height = `${Math.max(2, dropHeight - 1).toFixed(2)}px`;
        shadow.style.animation = `${dropDuration.toFixed(2)}s streaking infinite linear`;
        shadow.style.animationDelay = `${dropDelay.toFixed(2)}s`;

        shadowFrag.appendChild(shadow);
        dropFrag.appendChild(drop);
    }

    shadowsContainer.appendChild(shadowFrag);
    dropsContainer.appendChild(dropFrag);
}

export function triggerPillPop(pillEl) {
    if (!pillEl) return;
    pillEl.classList.remove('pill-pop');
    void pillEl.offsetWidth;
    pillEl.classList.add('pill-pop');
}

export function playDashboardEntrance() {
    if (typeof window === 'undefined') return;
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof window.gsap === 'undefined') return;

    const tl = window.gsap.timeline({ defaults: { ease: 'power3.out', clearProps: 'transform,opacity' } });
    tl.from('.header', { y: -10, opacity: 0, duration: 0.34 })
      .from('.actuators-strip > *', { y: 12, opacity: 0, duration: 0.36, stagger: 0.06 }, '-=0.2')
      .from('.gauge-card', { y: 16, scale: 0.985, opacity: 0, duration: 0.42, stagger: 0.08 }, '-=0.22')
      .from('.footer-status', { y: 8, opacity: 0, duration: 0.3 }, '-=0.2');
}
