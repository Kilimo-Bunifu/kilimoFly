// Gauge scale ticks, dynamic threshold arcs, target bugs, and sparklines

function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    return {
        x: cx + r * Math.cos(rad),
        y: cy + r * Math.sin(rad),
    };
}

function describeArc(cx, cy, r, startDeg, endDeg) {
    const start = polarToCartesian(cx, cy, r, startDeg);
    const end = polarToCartesian(cx, cy, r, endDeg);
    const largeArcFlag = endDeg - startDeg <= 180 ? '0' : '1';
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export function initGaugeScales() {
    const svgNS = 'http://www.w3.org/2000/svg';

    const moistureTicks = document.getElementById('moistureTicks');
    if (moistureTicks && !moistureTicks.hasChildNodes()) {
        const cx = 170, cy = 170, rOuter = 110;
        for (let i = 0; i <= 50; i++) {
            const deg = 140 + (i / 50) * 260;
            const rad = (deg * Math.PI) / 180;
            const isMajor = i % 10 === 0;
            const isMedium = !isMajor && i % 5 === 0;
            const rInner = isMajor ? 94 : (isMedium ? 99 : 104);

            const line = document.createElementNS(svgNS, 'line');
            line.setAttribute('x1', (cx + rInner * Math.cos(rad)).toFixed(2));
            line.setAttribute('y1', (cy + rInner * Math.sin(rad)).toFixed(2));
            line.setAttribute('x2', (cx + rOuter * Math.cos(rad)).toFixed(2));
            line.setAttribute('y2', (cy + rOuter * Math.sin(rad)).toFixed(2));
            line.setAttribute('class', isMajor ? 'gauge-tick major' : (isMedium ? 'gauge-tick medium' : 'gauge-tick minor'));
            moistureTicks.appendChild(line);
        }
    }

    const tempTicks = document.getElementById('tempTicks');
    if (tempTicks && !tempTicks.hasChildNodes()) {
        const cx = 170, cy = 185, rOuter = 110;
        for (let i = 0; i <= 40; i++) {
            const deg = 180 + (i / 40) * 180;
            const rad = (deg * Math.PI) / 180;
            const isMajor = i % 10 === 0;
            const isMedium = !isMajor && i % 2 === 0;
            const rInner = isMajor ? 94 : (isMedium ? 100 : 105);

            const line = document.createElementNS(svgNS, 'line');
            line.setAttribute('x1', (cx + rInner * Math.cos(rad)).toFixed(2));
            line.setAttribute('y1', (cy + rInner * Math.sin(rad)).toFixed(2));
            line.setAttribute('x2', (cx + rOuter * Math.cos(rad)).toFixed(2));
            line.setAttribute('y2', (cy + rOuter * Math.sin(rad)).toFixed(2));
            line.setAttribute('class', isMajor ? 'gauge-tick major' : (isMedium ? 'gauge-tick medium' : 'gauge-tick minor'));
            tempTicks.appendChild(line);
        }
    }
}

export function updateGaugeThresholdGeometry(thresholds) {
    const mMin = Number(thresholds.moisture_min);
    const mMax = Number(thresholds.moisture_max);
    const tMin = Number(thresholds.temp_min);
    const tMax = Number(thresholds.temp_max);

    // Moisture: 0..100% -> 140..400 deg
    const mMinDeg = 140 + (mMin / 100) * 260;
    const mMaxDeg = 140 + (mMax / 100) * 260;
    document.getElementById('moistureArcDry')?.setAttribute('d', describeArc(170, 170, 115, 140, mMinDeg));
    document.getElementById('moistureArcOpt')?.setAttribute('d', describeArc(170, 170, 115, mMinDeg, mMaxDeg));
    document.getElementById('moistureArcWet')?.setAttribute('d', describeArc(170, 170, 115, mMaxDeg, 400));

    // Target bugs (needle rotation system: -130..130 deg)
    document.getElementById('moistureBugMin')?.setAttribute('transform', `rotate(${(-130 + (mMin / 100) * 260).toFixed(2)})`);
    document.getElementById('moistureBugMax')?.setAttribute('transform', `rotate(${(-130 + (mMax / 100) * 260).toFixed(2)})`);

    // Temperature: 20..40°C -> 180..360 deg
    const tMinDeg = 180 + ((tMin - 20) / 20) * 180;
    const tMaxDeg = 180 + ((tMax - 20) / 20) * 180;
    document.getElementById('tempArcCold')?.setAttribute('d', describeArc(170, 185, 115, 180, tMinDeg));
    document.getElementById('tempArcOpt')?.setAttribute('d', describeArc(170, 185, 115, tMinDeg, tMaxDeg));
    document.getElementById('tempArcHot')?.setAttribute('d', describeArc(170, 185, 115, tMaxDeg, 360));

    document.getElementById('tempBugMin')?.setAttribute('transform', `rotate(${(-90 + ((tMin - 20) / 20) * 180).toFixed(2)})`);
    document.getElementById('tempBugMax')?.setAttribute('transform', `rotate(${(-90 + ((tMax - 20) / 20) * 180).toFixed(2)})`);

    // Labels
    const mTarget = document.getElementById('moistureTargetLabel');
    if (mTarget) mTarget.textContent = `TARGET ${mMin} - ${mMax}%`;
    const tTarget = document.getElementById('tempTargetLabel');
    if (tTarget) tTarget.textContent = `TARGET ${tMin} - ${tMax}°C`;

    const setTxt = (id, txt) => {
        const el = document.getElementById(id);
        if (el) el.textContent = txt;
    };
    setTxt('moistureLegendDry', `Dry <${mMin}%`);
    setTxt('moistureLegendOpt', `Optimal ${mMin}-${mMax}%`);
    setTxt('moistureLegendWet', `Wet >${mMax}%`);
    setTxt('tempLegendCold', `Cool <${tMin}°`);
    setTxt('tempLegendOpt', `Optimal ${tMin}-${tMax}°`);
    setTxt('tempLegendHot', `Warm >${tMax}°`);

    // Update interactive side color scale proportions & meanings
    const setSeg = (id, pct, meaning, colorVar) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.style.setProperty('--seg-pct', `${Math.max(4, pct).toFixed(1)}%`);
        el.dataset.meaning = meaning;
        el.dataset.color = colorVar;
        el.title = meaning;
        el.setAttribute('aria-label', meaning);
    };

    setSeg('moistureSegBtnDry', mMin, `Dry <${mMin}%`, 'var(--zone-dry)');
    setSeg('moistureSegBtnOpt', mMax - mMin, `Optimal ${mMin}–${mMax}%`, 'var(--zone-optimal)');
    setSeg('moistureSegBtnWet', 100 - mMax, `Wet >${mMax}%`, 'var(--zone-wet)');

    setSeg('tempSegBtnCold', ((tMin - 20) / 20) * 100, `Cool <${tMin}°C`, 'var(--temp-cold)');
    setSeg('tempSegBtnOpt', ((tMax - tMin) / 20) * 100, `Optimal ${tMin}–${tMax}°C`, 'var(--temp-optimal)');
    setSeg('tempSegBtnHot', ((40 - tMax) / 20) * 100, `Warm >${tMax}°C`, 'var(--temp-hot)');

    // Refresh active/default callout labels
    [
        ['moistureZoneScale', 'moistureScaleText', 'moistureScaleDot', 'moistureSegBtnOpt'],
        ['tempZoneScale', 'tempScaleText', 'tempScaleDot', 'tempSegBtnOpt'],
    ].forEach(([scaleId, textId, dotId, defaultSegId]) => {
        const scaleEl = document.getElementById(scaleId);
        const textEl = document.getElementById(textId);
        const dotEl = document.getElementById(dotId);
        if (!scaleEl || !textEl || !dotEl) return;
        const selected = scaleEl.querySelector('.zone-scale-seg.selected') || document.getElementById(defaultSegId);
        if (selected?.dataset.meaning) {
            textEl.textContent = selected.dataset.meaning;
            dotEl.style.background = selected.dataset.color || 'var(--zone-optimal)';
        }
    });
}

export function initInteractiveZoneScales(onOpenThresholds) {
    const clearCallbacks = [];

    const setupScale = (scaleId, dialSvgId, textId, dotId) => {
        const scaleEl = document.getElementById(scaleId);
        const dialSvg = document.getElementById(dialSvgId);
        const textEl = document.getElementById(textId);
        const dotEl = document.getElementById(dotId);
        const calloutBtn = scaleEl?.querySelector('.zone-scale-callout');
        if (!scaleEl || !dialSvg || !textEl || !dotEl || !calloutBtn) return;

        const buttons = Array.from(scaleEl.querySelectorAll('.zone-scale-seg'));
        const clearHighlight = () => {
            buttons.forEach(b => {
                b.classList.remove('selected');
                b.setAttribute('aria-pressed', 'false');
            });
            dialSvg.classList.remove('has-zone-focus');
            dialSvg.querySelectorAll('.is-highlighted').forEach(a => a.classList.remove('is-highlighted'));
            calloutBtn.classList.remove('visible');
        };
        clearCallbacks.push({ scaleEl, clearHighlight });

        buttons.forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const wasSelected = btn.classList.contains('selected');
                clearCallbacks.forEach(c => c.clearHighlight());
                if (!wasSelected) {
                    btn.classList.add('selected');
                    btn.setAttribute('aria-pressed', 'true');
                    textEl.textContent = btn.dataset.meaning || '';
                    dotEl.style.background = btn.dataset.color || 'var(--zone-optimal)';
                    calloutBtn.classList.add('visible');
                    const arcEl = document.getElementById(btn.dataset.arc);
                    if (arcEl) {
                        dialSvg.classList.add('has-zone-focus');
                        arcEl.classList.add('is-highlighted');
                    }
                }
            });
        });

        calloutBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            clearHighlight();
            if (typeof onOpenThresholds === 'function') onOpenThresholds();
        });
    };

    setupScale('moistureZoneScale', 'moistureDialSvg', 'moistureScaleText', 'moistureScaleDot');
    setupScale('tempZoneScale', 'tempDialSvg', 'tempScaleText', 'tempScaleDot');

    document.addEventListener('click', (e) => {
        clearCallbacks.forEach(({ scaleEl, clearHighlight }) => {
            if (!scaleEl.contains(e.target)) {
                clearHighlight();
            }
        });
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            clearCallbacks.forEach(c => c.clearHighlight());
        }
    });
}

export function updateScaleLivePin(type, value) {
    if (value === null || value === undefined || isNaN(value)) return;
    if (type === 'moisture') {
        const pin = document.getElementById('moistureScalePin');
        if (!pin) return;
        const pct = Math.max(0, Math.min(100, Number(value)));
        pin.style.display = 'block';
        pin.style.setProperty('--pin-pct', `${pct.toFixed(1)}%`);
    } else if (type === 'temperature') {
        const pin = document.getElementById('tempScalePin');
        if (!pin) return;
        const pct = Math.max(0, Math.min(100, ((Number(value) - 20) / 20) * 100));
        pin.style.display = 'block';
        pin.style.setProperty('--pin-pct', `${pct.toFixed(1)}%`);
    }
}

export function renderSparkline(pathId, areaId, samples, minDomain, maxDomain) {
    const pathEl = document.getElementById(pathId);
    const areaEl = document.getElementById(areaId);
    if (!pathEl || !areaEl || samples.length < 2) return;

    const width = 110;
    const height = 26;
    const pad = 2;
    const slice = samples.slice(-30);
    const vals = slice.map(s => s.v);
    const lo = Math.min(minDomain, ...vals);
    const hi = Math.max(maxDomain, ...vals);
    const span = Math.max(0.5, hi - lo);

    const pts = slice.map((s, idx) => {
        const x = (idx / (slice.length - 1)) * width;
        const y = height - pad - ((s.v - lo) / span) * (height - pad * 2);
        return [x, y];
    });

    const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    const areaD = `${d} L ${width} ${height} L 0 ${height} Z`;
    pathEl.setAttribute('d', d);
    areaEl.setAttribute('d', areaD);
}

export function computeRateOfChange(samples, unit) {
    if (samples.length < 2) return { text: `0.0${unit}/m`, cls: 'steady' };
    const latest = samples[samples.length - 1];
    const ref = samples[Math.max(0, samples.length - 6)];
    const dtMin = Math.max(0.1, (latest.t - ref.t) / 60000);
    const rate = (latest.v - ref.v) / dtMin;
    if (Math.abs(rate) < 0.05) return { text: `0.0${unit}/m`, cls: 'steady' };
    if (rate > 0) return { text: `▲ +${rate.toFixed(1)}${unit}/m`, cls: 'rising' };
    return { text: `▼ ${rate.toFixed(1)}${unit}/m`, cls: 'falling' };
}


export function updateEnvelopeTargetBox(thresholds) {
    const box = document.getElementById('envelopeTargetBox');
    if (box) {
        const x1 = 20 + (thresholds.moisture_min / 100) * 80;
        const x2 = 20 + (thresholds.moisture_max / 100) * 80;
        const yTop = 44 - ((thresholds.temp_max - 20) / 20) * 40;
        const yBot = 44 - ((thresholds.temp_min - 20) / 20) * 40;
        box.setAttribute('x', x1.toFixed(1));
        box.setAttribute('y', yTop.toFixed(1));
        box.setAttribute('width', Math.max(2, x2 - x1).toFixed(1));
        box.setAttribute('height', Math.max(2, yBot - yTop).toFixed(1));
    }

    const largeBox = document.getElementById('envelopeLargeTargetBox');
    if (largeBox) {
        const lx1 = 58 + (thresholds.moisture_min / 100) * 320;
        const lx2 = 58 + (thresholds.moisture_max / 100) * 320;
        const lyTop = 190 - ((thresholds.temp_max - 20) / 20) * 176;
        const lyBot = 190 - ((thresholds.temp_min - 20) / 20) * 176;
        largeBox.setAttribute('x', lx1.toFixed(1));
        largeBox.setAttribute('y', lyTop.toFixed(1));
        largeBox.setAttribute('width', Math.max(4, lx2 - lx1).toFixed(1));
        largeBox.setAttribute('height', Math.max(4, lyBot - lyTop).toFixed(1));
    }

    const targetEl = document.getElementById('envelopeModalTarget');
    if (targetEl) {
        targetEl.textContent = `Target: ${thresholds.moisture_min}–${thresholds.moisture_max}% • ${thresholds.temp_min}–${thresholds.temp_max}°C`;
    }
}

export function updateEnvelopePlot(trailPoints, moisture, temp, thresholds) {
    const dot = document.getElementById('envelopeDot');
    const trail = document.getElementById('envelopeTrail');
    const largeDot = document.getElementById('envelopeLargeDot');
    const largeTrail = document.getElementById('envelopeLargeTrail');
    const readoutEl = document.getElementById('envelopeModalReadout');

    if (moisture === null || temp === null) return;

    const inBand = moisture >= thresholds.moisture_min && moisture <= thresholds.moisture_max
        && temp >= thresholds.temp_min && temp <= thresholds.temp_max;

    if (dot && trail) {
        const toXY = (m, t) => {
            const x = Math.max(22, Math.min(98, 20 + (m / 100) * 80));
            const y = Math.max(6, Math.min(42, 44 - ((t - 20) / 20) * 40));
            return [x, y];
        };
        const [cx, cy] = toXY(moisture, temp);
        dot.setAttribute('cx', cx.toFixed(1));
        dot.setAttribute('cy', cy.toFixed(1));
        dot.classList.toggle('out-of-band', !inBand);

        if (trailPoints.length >= 2) {
            const d = trailPoints.slice(-24).map((p, idx) => {
                const [px, py] = toXY(p.m, p.t);
                return `${idx === 0 ? 'M' : 'L'} ${px.toFixed(1)} ${py.toFixed(1)}`;
            }).join(' ');
            trail.setAttribute('d', d);
        }
    }

    if (largeDot && largeTrail) {
        const toLargeXY = (m, t) => {
            const x = Math.max(63, Math.min(373, 58 + (m / 100) * 320));
            const y = Math.max(19, Math.min(185, 190 - ((t - 20) / 20) * 176));
            return [x, y];
        };
        const [lcx, lcy] = toLargeXY(moisture, temp);
        largeDot.setAttribute('cx', lcx.toFixed(1));
        largeDot.setAttribute('cy', lcy.toFixed(1));
        largeDot.classList.toggle('out-of-band', !inBand);

        if (trailPoints.length >= 2) {
            const ld = trailPoints.map((p, idx) => {
                const [px, py] = toLargeXY(p.m, p.t);
                return `${idx === 0 ? 'M' : 'L'} ${px.toFixed(1)} ${py.toFixed(1)}`;
            }).join(' ');
            largeTrail.setAttribute('d', ld);
        }
    }

    if (readoutEl) {
        readoutEl.textContent = `${moisture.toFixed(1)}% • ${temp.toFixed(1)}°C (${inBand ? 'In Band' : 'Out of Band'})`;
        readoutEl.className = `envelope-live-pill ${inBand ? 'in-band' : 'out-of-band'}`;
    }
}

export function bindEnvelopeTooltip(getState) {
    const wrap = document.getElementById('envelopeWrap');
    const tooltip = document.getElementById('envelopeTooltip');
    if (!wrap || !tooltip) return;

    const show = () => {
        const { moisture, temp, thresholds } = getState();
        if (moisture === null || temp === null) {
            tooltip.textContent = `Target: ${thresholds.moisture_min}–${thresholds.moisture_max}% • ${thresholds.temp_min}–${thresholds.temp_max}°C`;
        } else {
            const inBand = moisture >= thresholds.moisture_min && moisture <= thresholds.moisture_max
                && temp >= thresholds.temp_min && temp <= thresholds.temp_max;
            tooltip.textContent = `${moisture.toFixed(1)}% • ${temp.toFixed(1)}°C (${inBand ? 'In Band' : 'Out of Band'})`;
        }
        tooltip.classList.add('visible');
    };

    const hide = () => tooltip.classList.remove('visible');

    wrap.addEventListener('pointerenter', show);
    wrap.addEventListener('pointerdown', show);
    wrap.addEventListener('pointerleave', hide);
    wrap.addEventListener('pointercancel', hide);
}

export function bindSparklineTooltip(svgId, hoverDotId, tooltipId, getSamples, minDomain, maxDomain, unit) {
    const svg = document.getElementById(svgId);
    const hoverDot = document.getElementById(hoverDotId);
    const tooltip = document.getElementById(tooltipId);
    if (!svg || !hoverDot || !tooltip) return;

    const showAtClientX = (clientX) => {
        const samples = getSamples().slice(-30);
        if (samples.length < 2) return;
        const rect = svg.getBoundingClientRect();
        if (!rect.width) return;
        const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const idx = Math.round(relX * (samples.length - 1));
        const sample = samples[idx];
        if (!sample) return;

        const vals = samples.map(s => s.v);
        const lo = Math.min(minDomain, ...vals);
        const hi = Math.max(maxDomain, ...vals);
        const span = Math.max(0.5, hi - lo);
        const x = (idx / (samples.length - 1)) * 110;
        const y = 26 - 2 - ((sample.v - lo) / span) * 22;

        hoverDot.setAttribute('cx', x.toFixed(1));
        hoverDot.setAttribute('cy', y.toFixed(1));
        hoverDot.style.opacity = '1';

        const timeStr = new Date(sample.t).toLocaleTimeString([], { hour12: false });
        tooltip.textContent = `${sample.v.toFixed(1)}${unit} @ ${timeStr}`;
        tooltip.classList.add('visible');
    };

    const hideTooltip = () => {
        hoverDot.style.opacity = '0';
        tooltip.classList.remove('visible');
    };

    svg.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'touch') {
            svg.setPointerCapture?.(e.pointerId);
        }
        showAtClientX(e.clientX);
    });

    svg.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'mouse' || e.buttons > 0 || e.pressure > 0) {
            showAtClientX(e.clientX);
        }
    });

    svg.addEventListener('pointerup', hideTooltip);
    svg.addEventListener('pointercancel', hideTooltip);
    svg.addEventListener('pointerleave', hideTooltip);
}
