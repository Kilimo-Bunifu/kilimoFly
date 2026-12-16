import {
    animateGauge,
    easeInOutCubic,
    easeOutBackSubtle,
    easeOutCubic,
    initMoistureRain,
    playDashboardEntrance,
    spinElementOnce,
    toggleThemeWithWipe,
    triggerDigitTick,
    triggerPacketPulse,
    triggerPeakPop,
    triggerPillPop,
    updateMoistureAtmosphere,
    updateTempAtmosphere,
} from './animations.js';
import {
    bindEnvelopeTooltip,
    bindSparklineTooltip,
    computeRateOfChange,
    initGaugeScales,
    initInteractiveZoneScales,
    renderSparkline,
    updateEnvelopePlot,
    updateEnvelopeTargetBox,
    updateGaugeThresholdGeometry,
    updateScaleLivePin,
} from './gauges.js';

const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsHost = (window.location.protocol === 'file:' || !window.location.host) ? 'localhost:8765' : window.location.host;
const WS_URL = `${wsProtocol}//${wsHost}/ws`;

let ws = null;
let reconnectAttempts = 0;
const maxReconnectAttempts = 20;

let currentMoistureAngle = -130;
let currentTempAngle = -90;
let isConnected = false;
let hasLiveMoisture = false;
let hasLiveTemp = false;
let splashDone = false;
let diagnosticStarted = false;
let diagnosticCancelled = false;

let thresholds = {
    moisture_min: 60,
    moisture_max: 70,
    temp_min: 27,
    temp_max: 33,
};

let moistureMin = null;
let moistureMax = null;
let tempMin = null;
let tempMax = null;
let lastMoistureVal = null;
let lastTempVal = null;
let lastPumpState = 'OFF';
let lastHeaterState = 'OFF';
let lastAlertState = 'OK';
let lastTelemetryAt = null;

// Session & runtime tracking
const sessionStartMs = Date.now();
let moistureSamples = [];
let tempSamples = [];
const envelopeTrail = [];
let moistureZoneTicks = { opt: 0, total: 0 };
let tempZoneTicks = { opt: 0, total: 0 };

const actuatorStats = {
    pump: { onSince: null, totalMs: 0, cycles: 0 },
    heater: { onSince: null, totalMs: 0, cycles: 0 },
};

let audioEnabled = false;
let notifyEnabled = false;
let audioCtx = null;
const telemetryLog = [];
const incidents = [];

// Playback state
let isPlaybackMode = false;
let playbackTimer = null;
let pendingOverride = null;

const el = {
    moistureCard: document.getElementById('moistureCard'),
    moistureValue: document.getElementById('moistureValue'),
    moistureNumBox: document.getElementById('moistureNumBox'),
    moistureDeltaLabel: document.getElementById('moistureDeltaLabel'),
    moisturePointer: document.getElementById('moisturePointer'),
    moistureZonePill: document.getElementById('moistureZonePill'),
    moistureMinMarker: document.getElementById('moistureMinMarker'),
    moistureMaxMarker: document.getElementById('moistureMaxMarker'),
    resetMoisturePeaks: document.getElementById('resetMoisturePeaks'),
    moisturePeakText: document.getElementById('moisturePeakText'),
    moistureBugMin: document.getElementById('moistureBugMin'),
    moistureBugMax: document.getElementById('moistureBugMax'),
    moistureRocChip: document.getElementById('moistureRocChip'),
    moistureZoneTimeChip: document.getElementById('moistureZoneTimeChip'),

    temperatureCard: document.getElementById('temperatureCard'),
    temperatureValue: document.getElementById('temperatureValue'),
    tempNumBox: document.getElementById('tempNumBox'),
    tempDeltaLabel: document.getElementById('tempDeltaLabel'),
    temperaturePointer: document.getElementById('temperaturePointer'),
    tempZonePill: document.getElementById('tempZonePill'),
    tempMinMarker: document.getElementById('tempMinMarker'),
    tempMaxMarker: document.getElementById('tempMaxMarker'),
    resetTempPeaks: document.getElementById('resetTempPeaks'),
    tempPeakText: document.getElementById('tempPeakText'),
    tempBugMin: document.getElementById('tempBugMin'),
    tempBugMax: document.getElementById('tempBugMax'),
    tempRocChip: document.getElementById('tempRocChip'),
    tempZoneTimeChip: document.getElementById('tempZoneTimeChip'),

    pumpCard: document.getElementById('pumpCard'),
    pumpBadge: document.getElementById('pumpBadge'),
    pumpRuntime: document.getElementById('pumpRuntime'),
    pumpOverrideBtn: document.getElementById('pumpOverrideBtn'),

    heaterCard: document.getElementById('heaterCard'),
    heaterBadge: document.getElementById('heaterBadge'),
    heaterRuntime: document.getElementById('heaterRuntime'),
    heaterOverrideBtn: document.getElementById('heaterOverrideBtn'),

    sessionStability: document.getElementById('sessionStability'),
    sessionUptime: document.getElementById('sessionUptime'),
    activeProfileBtn: document.getElementById('activeProfileBtn'),
    activeProfileLabel: document.getElementById('activeProfileLabel'),

    alertsCard: document.getElementById('alertsCard'),
    alertBadge: document.getElementById('alertBadge'),
    alertText: document.getElementById('alertText'),
    alertsIcon: document.getElementById('alertsIcon'),
    telemetryTimestamp: document.getElementById('telemetryTimestamp'),

    liveTag: document.getElementById('liveTag'),
    connectionDot: document.getElementById('connectionDot'),
    connectionText: document.getElementById('connectionText'),

    notifyToggle: document.getElementById('notifyToggle'),
    notifyIcon: document.getElementById('notifyIcon'),
    notifyLabel: document.getElementById('notifyLabel'),
    audioToggle: document.getElementById('audioToggle'),
    audioIcon: document.getElementById('audioIcon'),
    audioLabel: document.getElementById('audioLabel'),
    moreMenuBtn: document.getElementById('moreMenuBtn'),
    moreMenuPopover: document.getElementById('moreMenuPopover'),
    focusModeToggle: document.getElementById('focusModeToggle'),
    focusExitBtn: document.getElementById('focusExitBtn'),
    themeToggle: document.getElementById('themeToggle'),
    themeIcon: document.getElementById('themeIcon'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    exportBtn: document.getElementById('exportBtn'),
    loadingOverlay: document.getElementById('loadingOverlay'),
    splashConnDot: document.getElementById('splashConnDot'),
    splashConnText: document.getElementById('splashConnText'),
    splashSpinner: document.getElementById('splashSpinner'),
    splashActions: document.getElementById('splashActions'),
    startHardwareBtn: document.getElementById('startHardwareBtn'),
    startHardwareLabel: document.getElementById('startHardwareLabel'),
    splashFeedback: document.getElementById('splashFeedback'),
    splashFeedbackIcon: document.getElementById('splashFeedbackIcon'),
    splashStatusMsg: document.getElementById('splashStatusMsg'),
    skipSplashBtn: document.getElementById('skipSplashBtn'),
    dashboardStartHardwareBtn: document.getElementById('dashboardStartHardwareBtn'),
    dashboardStartHardwareLabel: document.getElementById('dashboardStartHardwareLabel'),
    dashboardStartHardwareStatus: document.getElementById('dashboardStartHardwareStatus'),
    dashboard: document.getElementById('dashboard'),
    exportWatermark: document.getElementById('exportWatermark'),

    drawerBackdrop: document.getElementById('drawerBackdrop'),
    settingsToggle: document.getElementById('settingsToggle'),
    settingsDrawer: document.getElementById('settingsDrawer'),
    closeSettingsDrawer: document.getElementById('closeSettingsDrawer'),
    inputMoistureMin: document.getElementById('inputMoistureMin'),
    inputMoistureMax: document.getElementById('inputMoistureMax'),
    inputTempMin: document.getElementById('inputTempMin'),
    inputTempMax: document.getElementById('inputTempMax'),
    rangeMoistureMin: document.getElementById('rangeMoistureMin'),
    rangeMoistureMax: document.getElementById('rangeMoistureMax'),
    rangeTempMin: document.getElementById('rangeTempMin'),
    rangeTempMax: document.getElementById('rangeTempMax'),
    moistureBandPreview: document.getElementById('moistureBandPreview'),
    tempBandPreview: document.getElementById('tempBandPreview'),
    moistureSegDry: document.getElementById('moistureSegDry'),
    moistureSegOpt: document.getElementById('moistureSegOpt'),
    moistureSegWet: document.getElementById('moistureSegWet'),
    tempSegCold: document.getElementById('tempSegCold'),
    tempSegOpt: document.getElementById('tempSegOpt'),
    tempSegHot: document.getElementById('tempSegHot'),
    moistureLiveMarker: document.getElementById('moistureLiveMarker'),
    tempLiveMarker: document.getElementById('tempLiveMarker'),
    resetThresholdsBtn: document.getElementById('resetThresholdsBtn'),
    saveThresholdsBtn: document.getElementById('saveThresholdsBtn'),
    thresholdStatusMsg: document.getElementById('thresholdStatusMsg'),

    incidentsToggle: document.getElementById('incidentsToggle'),
    incidentsDrawer: document.getElementById('incidentsDrawer'),
    closeIncidentsDrawer: document.getElementById('closeIncidentsDrawer'),
    incidentsList: document.getElementById('incidentsList'),

    overrideModal: document.getElementById('overrideModal'),
    overrideModalTitle: document.getElementById('overrideModalTitle'),
    overrideTransitionPill: document.getElementById('overrideTransitionPill'),
    overrideModalDesc: document.getElementById('overrideModalDesc'),
    overrideStatusMsg: document.getElementById('overrideStatusMsg'),
    cancelOverrideBtn: document.getElementById('cancelOverrideBtn'),
    confirmOverrideBtn: document.getElementById('confirmOverrideBtn'),

    envelopeWrap: document.getElementById('envelopeWrap'),
    envelopeModal: document.getElementById('envelopeModal'),
    closeEnvelopeModal: document.getElementById('closeEnvelopeModal'),

    playbackToggle: document.getElementById('playbackToggle'),
    playbackBar: document.getElementById('playbackBar'),
    playbackPlayBtn: document.getElementById('playbackPlayBtn'),
    playbackPlayIcon: document.getElementById('playbackPlayIcon'),
    playbackSlider: document.getElementById('playbackSlider'),
    playbackTime: document.getElementById('playbackTime'),
    playbackExitBtn: document.getElementById('playbackExitBtn'),
};

// Theme management with View Transitions circular wipe
function initTheme() {
    const savedTheme = localStorage.getItem('kilimofly-theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    el.themeIcon.className = savedTheme === 'dark' ? 'ph-bold ph-moon' : 'ph-bold ph-sun';
}

el.themeToggle.addEventListener('click', () => {
    toggleThemeWithWipe(el.themeToggle, () => {
        const currentTheme = document.documentElement.getAttribute('data-theme');
        const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', newTheme);
        localStorage.setItem('kilimofly-theme', newTheme);
        el.themeIcon.className = newTheme === 'dark' ? 'ph-bold ph-moon' : 'ph-bold ph-sun';
        spinElementOnce(el.themeToggle);
    });
});

// Overflow Menu & Focus Mode
function closeOverflowMenu() {
    el.moreMenuPopover?.classList.remove('open');
    el.moreMenuBtn?.setAttribute('aria-expanded', 'false');
}

el.moreMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = el.moreMenuPopover.classList.toggle('open');
    el.moreMenuBtn.setAttribute('aria-expanded', String(isOpen));
});

document.addEventListener('click', (e) => {
    if (!e.target.closest('.overflow-menu-wrap')) closeOverflowMenu();
});

function toggleFocusMode(forceState) {
    const next = typeof forceState === 'boolean' ? forceState : !document.body.classList.contains('focus-mode');
    document.body.classList.toggle('focus-mode', next);
    closeOverflowMenu();
}

el.focusModeToggle?.addEventListener('click', () => toggleFocusMode(true));
el.focusExitBtn?.addEventListener('click', () => toggleFocusMode(false));

// Notifications & Audio Chime
el.notifyToggle.addEventListener('click', async () => {
    if (!('Notification' in window)) return;
    if (!notifyEnabled) {
        const perm = await Notification.requestPermission();
        if (perm === 'granted') {
            notifyEnabled = true;
            el.notifyIcon.className = 'ph-bold ph-bell-ringing';
            if (el.notifyLabel) el.notifyLabel.textContent = 'Push Alerts: On';
        }
    } else {
        notifyEnabled = false;
        el.notifyIcon.className = 'ph-bold ph-bell-slash';
        if (el.notifyLabel) el.notifyLabel.textContent = 'Push Alerts: Off';
    }
});

function sendBrowserAlert(title, body) {
    if (!notifyEnabled || !('Notification' in window) || Notification.permission !== 'granted') return;
    try {
        new Notification(title, { body, icon: 'assets/flame.png' });
    } catch (_) {}
}

function playCautionChime(isUrgent) {
    if (!audioEnabled) return;
    try {
        if (!audioCtx) {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            audioCtx = new AudioCtx();
        }
        if (audioCtx.state === 'suspended') audioCtx.resume();

        const now = audioCtx.currentTime;
        const freqs = isUrgent ? [880, 660, 880] : [660, 520];
        freqs.forEach((freq, idx) => {
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, now + idx * 0.14);
            gain.gain.setValueAtTime(0.001, now + idx * 0.14);
            gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.14 + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.12);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(now + idx * 0.14);
            osc.stop(now + idx * 0.14 + 0.13);
        });
    } catch (e) {
        console.debug('Audio chime unavailable:', e);
    }
}

el.audioToggle.addEventListener('click', () => {
    audioEnabled = !audioEnabled;
    el.audioIcon.className = audioEnabled ? 'ph-bold ph-speaker-high' : 'ph-bold ph-speaker-slash';
    if (el.audioLabel) el.audioLabel.textContent = audioEnabled ? 'Caution Chime: On' : 'Caution Chime: Off';
});

// Checkmark feedback helper
function flashButtonSuccess(btn, label) {
    const orig = btn.innerHTML;
    btn.innerHTML = `<i class="ph-bold ph-check"></i><span>${label}</span>`;
    setTimeout(() => { btn.innerHTML = orig; }, 1400);
}

// Export CSV
el.exportCsvBtn.addEventListener('click', () => {
    if (!telemetryLog.length) {
        alert('No live telemetry recorded in this session yet.');
        return;
    }
    const header = 'timestamp,moisture_pct,temperature_c,pump,heater,alerts\n';
    const rows = telemetryLog.map(r =>
        `${r.timestamp},${r.moisture ?? ''},${r.temperature ?? ''},${r.pump},${r.heater},"${String(r.alerts).replace(/"/g, '""')}"`
    ).join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const ts = new Date().toISOString().slice(0, 19).replace(/[:-]/g, '').replace('T', '_');
    link.href = url;
    link.download = `KilimoFly-Session-${ts}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    flashButtonSuccess(el.exportCsvBtn, 'Saved');
});

// Clean PNG Export with .exporting watermark
el.exportBtn.addEventListener('click', async () => {
    el.exportBtn.disabled = true;
    const nowStr = new Date().toLocaleString();
    el.exportWatermark.textContent = `Kilimo Fly • ${nowStr} • Targets: ${el.activeProfileLabel.textContent} • ${el.connectionText.textContent}`;
    el.dashboard.classList.add('exporting');

    try {
        const canvas = await html2canvas(el.dashboard, {
            backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--bg-page').trim(),
            scale: 2,
            useCORS: true,
            logging: false,
        });
        const link = document.createElement('a');
        const ts = new Date().toISOString().slice(0, 19).replace(/[:-]/g, '').replace('T', '_');
        link.download = `KilimoFly-Snapshot-${ts}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
        flashButtonSuccess(el.exportBtn, 'Saved');
    } catch (err) {
        console.error('Export error:', err);
    } finally {
        el.dashboard.classList.remove('exporting');
        el.exportBtn.disabled = false;
    }
});

// Drawers & Modals with focus management
let lastFocusedEl = null;
let thresholdStatusTimer = null;

function closeAllDrawers() {
    el.drawerBackdrop.classList.remove('open');
    el.settingsDrawer.classList.remove('open');
    el.incidentsDrawer.classList.remove('open');
    el.overrideModal.classList.remove('open');
    el.envelopeModal?.classList.remove('open');
    if (lastFocusedEl && typeof lastFocusedEl.focus === 'function') {
        lastFocusedEl.focus();
        lastFocusedEl = null;
    }
}

el.drawerBackdrop.addEventListener('click', closeAllDrawers);
el.closeSettingsDrawer.addEventListener('click', closeAllDrawers);
el.closeIncidentsDrawer.addEventListener('click', closeAllDrawers);
el.cancelOverrideBtn.addEventListener('click', closeAllDrawers);
el.closeEnvelopeModal?.addEventListener('click', closeAllDrawers);

el.envelopeWrap?.addEventListener('click', () => {
    const prevFocus = document.activeElement;
    closeAllDrawers();
    lastFocusedEl = prevFocus;
    updateEnvelopeTargetBox(thresholds);
    updateEnvelopePlot(envelopeTrail, lastMoistureVal, lastTempVal, thresholds);
    el.drawerBackdrop.classList.add('open');
    el.envelopeModal?.classList.add('open');
    setTimeout(() => el.closeEnvelopeModal?.focus(), 60);
});

function openSettingsDrawer() {
    const prevFocus = document.activeElement;
    closeAllDrawers();
    lastFocusedEl = prevFocus;
    updateThresholdEditorVisuals();
    el.drawerBackdrop.classList.add('open');
    el.settingsDrawer.classList.add('open');
    setTimeout(() => el.inputMoistureMin?.focus(), 60);
}

el.settingsToggle.addEventListener('click', openSettingsDrawer);
el.activeProfileBtn.addEventListener('click', openSettingsDrawer);

el.incidentsToggle.addEventListener('click', () => {
    const prevFocus = document.activeElement;
    closeAllDrawers();
    lastFocusedEl = prevFocus;
    el.drawerBackdrop.classList.add('open');
    el.incidentsDrawer.classList.add('open');
    setTimeout(() => el.closeIncidentsDrawer?.focus(), 60);
});

function updateThresholdEditorVisuals() {
    const mMin = parseFloat(el.inputMoistureMin.value);
    const mMax = parseFloat(el.inputMoistureMax.value);
    const tMin = parseFloat(el.inputTempMin.value);
    const tMax = parseFloat(el.inputTempMax.value);

    const mValid = !isNaN(mMin) && !isNaN(mMax) && mMin >= 0 && mMax <= 100 && mMin < mMax;
    const tValid = !isNaN(tMin) && !isNaN(tMax) && tMin >= 20 && tMax <= 40 && tMin < tMax;

    if (mValid) {
        if (el.rangeMoistureMin) el.rangeMoistureMin.value = mMin;
        if (el.rangeMoistureMax) el.rangeMoistureMax.value = mMax;
        if (el.moistureBandPreview) el.moistureBandPreview.textContent = `${mMin}–${mMax}%`;
        if (el.moistureSegDry) el.moistureSegDry.style.width = `${mMin}%`;
        if (el.moistureSegOpt) el.moistureSegOpt.style.width = `${mMax - mMin}%`;
        if (el.moistureSegWet) el.moistureSegWet.style.width = `${100 - mMax}%`;
    }

    if (tValid) {
        if (el.rangeTempMin) el.rangeTempMin.value = tMin;
        if (el.rangeTempMax) el.rangeTempMax.value = tMax;
        if (el.tempBandPreview) el.tempBandPreview.textContent = `${tMin}–${tMax}°C`;
        const coldPct = ((tMin - 20) / 20) * 100;
        const optPct = ((tMax - tMin) / 20) * 100;
        const hotPct = ((40 - tMax) / 20) * 100;
        if (el.tempSegCold) el.tempSegCold.style.width = `${coldPct}%`;
        if (el.tempSegOpt) el.tempSegOpt.style.width = `${optPct}%`;
        if (el.tempSegHot) el.tempSegHot.style.width = `${hotPct}%`;
    }

    if (el.moistureLiveMarker) {
        if (lastMoistureVal !== null) {
            el.moistureLiveMarker.style.display = 'block';
            el.moistureLiveMarker.style.left = `${Math.max(0, Math.min(100, lastMoistureVal))}%`;
        } else {
            el.moistureLiveMarker.style.display = 'none';
        }
    }

    if (el.tempLiveMarker) {
        if (lastTempVal !== null) {
            el.tempLiveMarker.style.display = 'block';
            el.tempLiveMarker.style.left = `${Math.max(0, Math.min(100, ((lastTempVal - 20) / 20) * 100))}%`;
        } else {
            el.tempLiveMarker.style.display = 'none';
        }
    }

    const allValid = mValid && tValid;
    el.saveThresholdsBtn.disabled = !allValid;
    if (!allValid) {
        setThresholdStatus('Min must be below Max within 0–100% and 20–40°C.', true);
    } else if (el.thresholdStatusMsg.classList.contains('error')) {
        setThresholdStatus('', false);
    }
}

function bindThresholdBandControls() {
    el.rangeMoistureMin?.addEventListener('input', () => {
        const val = Math.min(parseFloat(el.rangeMoistureMin.value), parseFloat(el.rangeMoistureMax.value) - 1);
        el.rangeMoistureMin.value = val;
        el.inputMoistureMin.value = val;
        updateThresholdEditorVisuals();
    });
    el.rangeMoistureMax?.addEventListener('input', () => {
        const val = Math.max(parseFloat(el.rangeMoistureMax.value), parseFloat(el.rangeMoistureMin.value) + 1);
        el.rangeMoistureMax.value = val;
        el.inputMoistureMax.value = val;
        updateThresholdEditorVisuals();
    });
    el.rangeTempMin?.addEventListener('input', () => {
        const val = Math.min(parseFloat(el.rangeTempMin.value), parseFloat(el.rangeTempMax.value) - 0.5);
        el.rangeTempMin.value = val;
        el.inputTempMin.value = val;
        updateThresholdEditorVisuals();
    });
    el.rangeTempMax?.addEventListener('input', () => {
        const val = Math.max(parseFloat(el.rangeTempMax.value), parseFloat(el.rangeTempMin.value) + 0.5);
        el.rangeTempMax.value = val;
        el.inputTempMax.value = val;
        updateThresholdEditorVisuals();
    });

    [el.inputMoistureMin, el.inputMoistureMax, el.inputTempMin, el.inputTempMax].forEach((inp) => {
        inp?.addEventListener('input', updateThresholdEditorVisuals);
    });

    el.resetThresholdsBtn?.addEventListener('click', () => {
        el.inputMoistureMin.value = 60;
        el.inputMoistureMax.value = 70;
        el.inputTempMin.value = 27;
        el.inputTempMax.value = 33;
        updateThresholdEditorVisuals();
        setThresholdStatus('Defaults loaded — click Apply & Sync to save.', false);
    });
}

// Threshold Sync
function applyThresholdsUI(cfg) {
    thresholds = { ...thresholds, ...cfg };
    updateGaugeThresholdGeometry(thresholds);
    updateEnvelopeTargetBox(thresholds);

    el.inputMoistureMin.value = thresholds.moisture_min;
    el.inputMoistureMax.value = thresholds.moisture_max;
    el.inputTempMin.value = thresholds.temp_min;
    el.inputTempMax.value = thresholds.temp_max;
    updateThresholdEditorVisuals();

    el.activeProfileLabel.textContent = `${thresholds.moisture_min}–${thresholds.moisture_max}% • ${thresholds.temp_min}–${thresholds.temp_max}°C`;

    if (lastMoistureVal !== null) evaluateMoistureZone(lastMoistureVal);
    if (lastTempVal !== null) evaluateTempZone(lastTempVal);
    updateEnvelopePlot(envelopeTrail, lastMoistureVal, lastTempVal, thresholds);
}

function setThresholdStatus(msg, isError = false) {
    if (thresholdStatusTimer) clearTimeout(thresholdStatusTimer);
    el.thresholdStatusMsg.textContent = msg;
    el.thresholdStatusMsg.classList.toggle('error', isError);
    if (msg) {
        thresholdStatusTimer = setTimeout(() => {
            el.thresholdStatusMsg.textContent = '';
            el.thresholdStatusMsg.classList.remove('error');
        }, 4000);
    }
}

el.saveThresholdsBtn.addEventListener('click', async () => {
    const payload = {
        moisture_min: parseFloat(el.inputMoistureMin.value),
        moisture_max: parseFloat(el.inputMoistureMax.value),
        temp_min: parseFloat(el.inputTempMin.value),
        temp_max: parseFloat(el.inputTempMax.value),
    };
    const origText = el.saveThresholdsBtn.textContent;
    el.saveThresholdsBtn.disabled = true;
    el.saveThresholdsBtn.textContent = 'Syncing...';
    try {
        const res = await fetch('/api/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (res.ok && data.thresholds) {
            applyThresholdsUI(data.thresholds);
            setThresholdStatus('Thresholds synced across active sessions.', false);
        } else {
            setThresholdStatus(data.error || 'Invalid threshold bounds.', true);
        }
    } catch (err) {
        setThresholdStatus('Error saving thresholds.', true);
    } finally {
        el.saveThresholdsBtn.disabled = false;
        el.saveThresholdsBtn.textContent = origText;
    }
});

// Guarded Manual Actuator Override
function openOverrideModal(target) {
    const current = target === 'pump' ? lastPumpState : lastHeaterState;
    const next = current === 'ON' ? 'OFF' : 'ON';
    pendingOverride = { actuator: target, state: next };
    const label = target === 'pump' ? 'Water Pump' : 'Canopy Heater';
    const maxOnTime = target === 'pump' ? '15 seconds' : '90 seconds';
    el.overrideModalTitle.textContent = `${label} Override`;
    if (el.overrideTransitionPill) {
        el.overrideTransitionPill.textContent = `${current} → ${next}`;
        el.overrideTransitionPill.className = `override-transition ${next === 'ON' ? 'to-on' : 'to-off'}`;
    }
    el.overrideModalDesc.textContent = `Publish manual command to switch ${label} from ${current} to ${next}? ON is automatically limited to ${maxOnTime}. Automatic correction may also change it during a run.`;
    el.overrideStatusMsg.style.display = 'none';
    const prevFocus = document.activeElement;
    closeAllDrawers();
    lastFocusedEl = prevFocus;
    el.drawerBackdrop.classList.add('open');
    el.overrideModal.classList.add('open');
    setTimeout(() => el.cancelOverrideBtn?.focus(), 60);
}

el.pumpOverrideBtn.addEventListener('click', () => openOverrideModal('pump'));
el.heaterOverrideBtn.addEventListener('click', () => openOverrideModal('heater'));

el.confirmOverrideBtn.addEventListener('click', async () => {
    if (!pendingOverride) return;
    const origText = el.confirmOverrideBtn.textContent;
    el.confirmOverrideBtn.disabled = true;
    el.confirmOverrideBtn.textContent = 'Sending...';
    try {
        const res = await fetch('/api/actuator', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(pendingOverride),
        });
        const data = await res.json();
        if (res.ok) {
            closeAllDrawers();
        } else {
            el.overrideStatusMsg.textContent = data.message || data.error || 'Override unavailable.';
            el.overrideStatusMsg.style.display = 'block';
        }
    } catch (err) {
        el.overrideStatusMsg.textContent = 'Network error dispatching override.';
        el.overrideStatusMsg.style.display = 'block';
    } finally {
        el.confirmOverrideBtn.disabled = false;
        el.confirmOverrideBtn.textContent = origText;
    }
});

// Important Logs Rendering
function renderIncidents() {
    if (!incidents.length) {
        el.incidentsList.innerHTML = '<div style="font-size:13px;color:var(--text-muted);">No important events recorded yet.</div>';
        return;
    }
    el.incidentsList.innerHTML = incidents.slice(0, 40).map(item => {
        const ts = new Date(item.timestamp).toLocaleTimeString([], { hour12: false });
        const isOk = item.state === 'OK';
        const color = isOk ? 'var(--primary)' : 'var(--temp-hot)';
        return `
            <div class="incident-item">
                <div class="incident-top">
                    <span style="color:${color};">${item.state}</span>
                    <span style="font-size:11px;color:var(--text-muted);">${ts}</span>
                </div>
                <div class="incident-meta">
                    <span>Moisture: ${item.moisture}%</span>
                    <span>Temp: ${item.temperature}°C</span>
                </div>
            </div>
        `;
    }).join('');
}

// Peaks & Reset
function updateMoisturePeaks(clamped) {
    let changed = false;
    if (moistureMin === null || clamped < moistureMin) {
        moistureMin = clamped;
        changed = true;
        triggerPeakPop(el.moistureMinMarker);
    }
    if (moistureMax === null || clamped > moistureMax) {
        moistureMax = clamped;
        changed = true;
        triggerPeakPop(el.moistureMaxMarker);
    }
    const minAngle = -130 + (moistureMin / 100) * 260;
    const maxAngle = -130 + (moistureMax / 100) * 260;
    el.moistureMinMarker.setAttribute('transform', `rotate(${minAngle})`);
    el.moistureMaxMarker.setAttribute('transform', `rotate(${maxAngle})`);
    el.moistureMinMarker.style.display = 'block';
    el.moistureMaxMarker.style.display = 'block';
    if (changed) {
        el.moisturePeakText.textContent = `${moistureMin.toFixed(0)}–${moistureMax.toFixed(0)}%`;
        el.resetMoisturePeaks.style.display = 'inline-flex';
    }
}

function updateTempPeaks(clamped) {
    let changed = false;
    if (tempMin === null || clamped < tempMin) {
        tempMin = clamped;
        changed = true;
        triggerPeakPop(el.tempMinMarker);
    }
    if (tempMax === null || clamped > tempMax) {
        tempMax = clamped;
        changed = true;
        triggerPeakPop(el.tempMaxMarker);
    }
    const minAngle = -90 + ((tempMin - 20) / 20) * 180;
    const maxAngle = -90 + ((tempMax - 20) / 20) * 180;
    el.tempMinMarker.setAttribute('transform', `rotate(${minAngle})`);
    el.tempMaxMarker.setAttribute('transform', `rotate(${maxAngle})`);
    el.tempMinMarker.style.display = 'block';
    el.tempMaxMarker.style.display = 'block';
    if (changed) {
        el.tempPeakText.textContent = `${tempMin.toFixed(1)}–${tempMax.toFixed(1)}°`;
        el.resetTempPeaks.style.display = 'inline-flex';
    }
}

el.resetMoisturePeaks.addEventListener('click', () => {
    spinElementOnce(el.resetMoisturePeaks);
    moistureMin = lastMoistureVal;
    moistureMax = lastMoistureVal;
    if (lastMoistureVal !== null) updateMoisturePeaks(lastMoistureVal);
});

el.resetTempPeaks.addEventListener('click', () => {
    spinElementOnce(el.resetTempPeaks);
    tempMin = lastTempVal;
    tempMax = lastTempVal;
    if (lastTempVal !== null) updateTempPeaks(lastTempVal);
});

// Zone Evaluations & Dynamic Framing + Dual-Row OLED Deviation
function evaluateMoistureZone(clamped, isCached = false) {
    const prevZoneText = el.moistureZonePill.textContent;
    el.moistureCard.classList.remove('zone-optimal-glow', 'zone-warn-glow', 'zone-alert-glow');
    const inOpt = clamped >= thresholds.moisture_min && clamped <= thresholds.moisture_max;
    el.moistureBugMin?.classList.toggle('locked', inOpt);
    el.moistureBugMax?.classList.toggle('locked', inOpt);

    if (clamped < thresholds.moisture_min) {
        const diff = (thresholds.moisture_min - clamped).toFixed(1);
        el.moistureZonePill.className = 'status-pill warn';
        el.moistureZonePill.textContent = 'Low Moisture';
        el.moistureCard.classList.add('zone-warn-glow');
        el.moistureDeltaLabel.className = `dial-delta ${isCached ? 'cached' : 'below'}`;
        el.moistureDeltaLabel.textContent = isCached ? `CACHED • -${diff}% BELOW` : `-${diff}% BELOW TARGET`;
    } else if (clamped <= thresholds.moisture_max) {
        el.moistureZonePill.className = 'status-pill optimal';
        el.moistureZonePill.textContent = 'Optimal Range';
        el.moistureCard.classList.add('zone-optimal-glow');
        el.moistureDeltaLabel.className = `dial-delta ${isCached ? 'cached' : 'in-band'}`;
        el.moistureDeltaLabel.textContent = isCached ? 'CACHED • IN BAND' : 'IN BAND';
    } else {
        const diff = (clamped - thresholds.moisture_max).toFixed(1);
        el.moistureZonePill.className = 'status-pill alert';
        el.moistureZonePill.textContent = 'High Moisture';
        el.moistureCard.classList.add('zone-alert-glow');
        el.moistureDeltaLabel.className = `dial-delta ${isCached ? 'cached' : 'above'}`;
        el.moistureDeltaLabel.textContent = isCached ? `CACHED • +${diff}% ABOVE` : `+${diff}% ABOVE TARGET`;
    }
    if (prevZoneText !== el.moistureZonePill.textContent) {
        triggerPillPop(el.moistureZonePill);
    }
}

function evaluateTempZone(clamped, isCached = false) {
    const prevZoneText = el.tempZonePill.textContent;
    el.temperatureCard.classList.remove('zone-optimal-glow', 'zone-cold-glow', 'zone-alert-glow');
    const inOpt = clamped >= thresholds.temp_min && clamped <= thresholds.temp_max;
    el.tempBugMin?.classList.toggle('locked', inOpt);
    el.tempBugMax?.classList.toggle('locked', inOpt);

    if (clamped < thresholds.temp_min) {
        const diff = (thresholds.temp_min - clamped).toFixed(1);
        el.tempZonePill.className = 'status-pill cold';
        el.tempZonePill.textContent = 'Cool';
        el.temperatureCard.classList.add('zone-cold-glow');
        el.tempDeltaLabel.className = `dial-delta ${isCached ? 'cached' : 'below'}`;
        el.tempDeltaLabel.textContent = isCached ? `CACHED • -${diff}° BELOW` : `-${diff}° BELOW TARGET`;
    } else if (clamped <= thresholds.temp_max) {
        el.tempZonePill.className = 'status-pill optimal';
        el.tempZonePill.textContent = 'Optimal Range';
        el.temperatureCard.classList.add('zone-optimal-glow');
        el.tempDeltaLabel.className = `dial-delta ${isCached ? 'cached' : 'in-band'}`;
        el.tempDeltaLabel.textContent = isCached ? 'CACHED • IN BAND' : 'IN BAND';
    } else {
        const diff = (clamped - thresholds.temp_max).toFixed(1);
        el.tempZonePill.className = 'status-pill alert';
        el.tempZonePill.textContent = 'High Heat';
        el.temperatureCard.classList.add('zone-alert-glow');
        el.tempDeltaLabel.className = `dial-delta ${isCached ? 'cached' : 'above'}`;
        el.tempDeltaLabel.textContent = isCached ? `CACHED • +${diff}° ABOVE` : `+${diff}° ABOVE TARGET`;
    }
    if (prevZoneText !== el.tempZonePill.textContent) {
        triggerPillPop(el.tempZonePill);
    }
}

function updateStabilitySummary() {
    const total = moistureZoneTicks.total + tempZoneTicks.total;
    if (!total) return;
    const opt = moistureZoneTicks.opt + tempZoneTicks.opt;
    el.sessionStability.textContent = `${Math.round((opt / total) * 100)}%`;
}

// Gauge Updaters
function updateMoisture(value, fromPlayback = false) {
    const val = parseFloat(value);
    if (isNaN(val)) return;
    hasLiveMoisture = true;
    diagnosticCancelled = true;
    const clamped = Math.max(0, Math.min(100, val));
    lastMoistureVal = clamped;

    el.moistureValue.textContent = clamped.toFixed(1);
    triggerDigitTick(el.moistureNumBox);

    const targetAngle = -130 + (clamped / 100) * 260;
    animateGauge(
        'moisture',
        currentMoistureAngle,
        targetAngle,
        clamped,
        clamped,
        fromPlayback ? 260 : 920,
        fromPlayback ? easeOutCubic : easeOutBackSubtle,
        (angle) => {
            currentMoistureAngle = angle;
            el.moisturePointer.setAttribute('transform', `rotate(${angle})`);
        }
    );

    updateMoistureAtmosphere(el.moistureCard, clamped, lastPumpState, thresholds.moisture_min, thresholds.moisture_max);
    updateMoisturePeaks(clamped);
    evaluateMoistureZone(clamped);
    updateScaleLivePin('moisture', clamped);

    if (!fromPlayback) {
        moistureSamples.push({ t: Date.now(), v: clamped });
        if (moistureSamples.length > 80) moistureSamples.shift();
        renderSparkline('moistureSparkPath', 'moistureSparkArea', moistureSamples, 0, 100);
        const roc = computeRateOfChange(moistureSamples, '%');
        el.moistureRocChip.textContent = roc.text;
        el.moistureRocChip.className = `metric-chip ${roc.cls}`;

        moistureZoneTicks.total++;
        if (clamped >= thresholds.moisture_min && clamped <= thresholds.moisture_max) moistureZoneTicks.opt++;
        el.moistureZoneTimeChip.textContent = `Opt ${Math.round((moistureZoneTicks.opt / moistureZoneTicks.total) * 100)}%`;
        updateStabilitySummary();

        if (lastTempVal !== null) {
            envelopeTrail.push({ m: clamped, t: lastTempVal });
            if (envelopeTrail.length > 30) envelopeTrail.shift();
            updateEnvelopePlot(envelopeTrail, clamped, lastTempVal, thresholds);
        }
        try {
            localStorage.setItem('kilimofly-last-cache', JSON.stringify({ moisture: clamped, temperature: lastTempVal, ts: Date.now() }));
        } catch (_) {}
    }
}

function updateTemperature(value, fromPlayback = false) {
    const val = parseFloat(value);
    if (isNaN(val)) return;
    hasLiveTemp = true;
    diagnosticCancelled = true;
    const clamped = Math.max(20, Math.min(40, val));
    lastTempVal = clamped;

    el.temperatureValue.textContent = clamped.toFixed(1);
    triggerDigitTick(el.tempNumBox);

    const targetAngle = -90 + ((clamped - 20) / 20) * 180;
    animateGauge(
        'temperature',
        currentTempAngle,
        targetAngle,
        clamped,
        clamped,
        fromPlayback ? 260 : 920,
        fromPlayback ? easeOutCubic : easeOutBackSubtle,
        (angle) => {
            currentTempAngle = angle;
            el.temperaturePointer.setAttribute('transform', `rotate(${angle})`);
        }
    );

    updateTempAtmosphere(el.temperatureCard, clamped, lastHeaterState, thresholds.temp_min, thresholds.temp_max);
    updateTempPeaks(clamped);
    evaluateTempZone(clamped);
    updateScaleLivePin('temperature', clamped);

    if (!fromPlayback) {
        tempSamples.push({ t: Date.now(), v: clamped });
        if (tempSamples.length > 80) tempSamples.shift();
        renderSparkline('tempSparkPath', 'tempSparkArea', tempSamples, 20, 40);
        const roc = computeRateOfChange(tempSamples, '°');
        el.tempRocChip.textContent = roc.text;
        el.tempRocChip.className = `metric-chip ${roc.cls}`;

        tempZoneTicks.total++;
        if (clamped >= thresholds.temp_min && clamped <= thresholds.temp_max) tempZoneTicks.opt++;
        el.tempZoneTimeChip.textContent = `Opt ${Math.round((tempZoneTicks.opt / tempZoneTicks.total) * 100)}%`;
        updateStabilitySummary();

        if (lastMoistureVal !== null) {
            envelopeTrail.push({ m: lastMoistureVal, t: clamped });
            if (envelopeTrail.length > 30) envelopeTrail.shift();
            updateEnvelopePlot(envelopeTrail, lastMoistureVal, clamped, thresholds);
        }
        try {
            localStorage.setItem('kilimofly-last-cache', JSON.stringify({ moisture: lastMoistureVal, temperature: clamped, ts: Date.now() }));
        } catch (_) {}
    }
}

function updateActuatorStats(key, isOn) {
    const stat = actuatorStats[key];
    const now = Date.now();
    if (isOn && stat.onSince === null) {
        stat.onSince = now;
        stat.cycles++;
    } else if (!isOn && stat.onSince !== null) {
        stat.totalMs += now - stat.onSince;
        stat.onSince = null;
    }
}

function formatDuration(ms) {
    const totalSec = Math.floor(ms / 1000);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}m ${String(s).padStart(2, '0')}s`;
}

function refreshRuntimes() {
    const now = Date.now();
    const pumpMs = actuatorStats.pump.totalMs + (actuatorStats.pump.onSince ? now - actuatorStats.pump.onSince : 0);
    const heaterMs = actuatorStats.heater.totalMs + (actuatorStats.heater.onSince ? now - actuatorStats.heater.onSince : 0);
    el.pumpRuntime.textContent = `${formatDuration(pumpMs)} • ${actuatorStats.pump.cycles} cycles`;
    el.heaterRuntime.textContent = `${formatDuration(heaterMs)} • ${actuatorStats.heater.cycles} cycles`;

    const upSec = Math.floor((now - sessionStartMs) / 1000);
    const uh = String(Math.floor(upSec / 60)).padStart(2, '0');
    const us = String(upSec % 60).padStart(2, '0');
    el.sessionUptime.textContent = `${uh}:${us}`;
}

function updatePumpStatus(status) {
    const isOn = String(status).trim().toUpperCase() === 'ON';
    const changed = lastPumpState !== (isOn ? 'ON' : 'OFF');
    lastPumpState = isOn ? 'ON' : 'OFF';
    updateActuatorStats('pump', isOn);
    el.pumpCard.classList.toggle('active', isOn);
    el.pumpBadge.className = isOn ? 'switch-pill on' : 'switch-pill';
    el.pumpBadge.querySelector('.badge-text').textContent = isOn ? 'Running' : 'Off';
    if (changed) triggerPillPop(el.pumpBadge);
    if (lastMoistureVal !== null) {
        updateMoistureAtmosphere(el.moistureCard, lastMoistureVal, lastPumpState, thresholds.moisture_min, thresholds.moisture_max);
    }
}

function updateHeaterStatus(status) {
    const isOn = String(status).trim().toUpperCase() === 'ON';
    const changed = lastHeaterState !== (isOn ? 'ON' : 'OFF');
    lastHeaterState = isOn ? 'ON' : 'OFF';
    updateActuatorStats('heater', isOn);
    el.heaterCard.classList.toggle('active', isOn);
    el.heaterBadge.className = isOn ? 'switch-pill on' : 'switch-pill';
    el.heaterBadge.querySelector('.badge-text').textContent = isOn ? 'Active' : 'Off';
    if (changed) triggerPillPop(el.heaterBadge);
    if (lastTempVal !== null) {
        updateTempAtmosphere(el.temperatureCard, lastTempVal, lastHeaterState, thresholds.temp_min, thresholds.temp_max);
    }
}

function updateAlerts(status) {
    const s = (status || '').trim().toUpperCase();
    let pillClass = '';
    let message = 'All systems normal';

    el.moistureCard.classList.remove('caution-warn', 'caution-alert');
    el.temperatureCard.classList.remove('caution-warn', 'caution-alert');

    if (s === 'OK' || !s) {
        pillClass = '';
        message = 'All systems normal';
    } else if (s.includes('LOW MOISTURE')) {
        pillClass = 'warn';
        message = 'Notice: Soil moisture is low';
        el.moistureCard.classList.add('caution-warn');
    } else if (s.includes('HIGH MOISTURE')) {
        pillClass = 'alert';
        message = 'Alert: Soil moisture is high';
        el.moistureCard.classList.add('caution-alert');
    } else if (s.includes('LOW TEMP')) {
        pillClass = 'warn';
        message = 'Notice: Temperature is below target';
        el.temperatureCard.classList.add('caution-warn');
    } else if (s.includes('HIGH TEMP')) {
        pillClass = 'alert';
        message = 'Alert: Temperature is above target';
        el.temperatureCard.classList.add('caution-alert');
    }

    const isEscalated = Boolean(s && s !== 'OK');
    el.alertsCard.classList.toggle('escalated', isEscalated);
    el.alertBadge.className = `system-badge ${pillClass} ${isEscalated ? 'escalated' : ''}`.trim();
    el.alertText.textContent = message;

    if (isEscalated && s !== lastAlertState) {
        playCautionChime(pillClass === 'alert');
        sendBrowserAlert('Kilimo Fly Alert', message);
    }
    lastAlertState = s || 'OK';
}

// Historical Playback
function syncPlaybackSlider() {
    el.playbackSlider.max = Math.max(0, telemetryLog.length - 1);
    if (!isPlaybackMode) el.playbackSlider.value = el.playbackSlider.max;
}

function renderPlaybackFrame(idx) {
    const sample = telemetryLog[idx];
    if (!sample) return;
    el.playbackTime.textContent = new Date(sample.timestamp).toLocaleTimeString([], { hour12: false });
    if (sample.moisture) updateMoisture(sample.moisture, true);
    if (sample.temperature) updateTemperature(sample.temperature, true);
    if (sample.pump) updatePumpStatus(sample.pump);
    if (sample.heater) updateHeaterStatus(sample.heater);
    if (sample.alerts) updateAlerts(sample.alerts);
}

el.playbackToggle.addEventListener('click', () => {
    closeOverflowMenu();
    if (!telemetryLog.length) return;
    isPlaybackMode = !isPlaybackMode;
    el.playbackBar.classList.toggle('active', isPlaybackMode);
    syncPlaybackSlider();
    if (!isPlaybackMode && playbackTimer) {
        clearInterval(playbackTimer);
        playbackTimer = null;
        el.playbackPlayIcon.className = 'ph-bold ph-play';
    }
});

el.playbackExitBtn.addEventListener('click', () => {
    isPlaybackMode = false;
    el.playbackBar.classList.remove('active');
    if (playbackTimer) {
        clearInterval(playbackTimer);
        playbackTimer = null;
        el.playbackPlayIcon.className = 'ph-bold ph-play';
    }
    if (telemetryLog.length) renderPlaybackFrame(telemetryLog.length - 1);
});

el.playbackSlider.addEventListener('input', () => {
    renderPlaybackFrame(Number(el.playbackSlider.value));
});

el.playbackPlayBtn.addEventListener('click', () => {
    if (playbackTimer) {
        clearInterval(playbackTimer);
        playbackTimer = null;
        el.playbackPlayIcon.className = 'ph-bold ph-play';
        return;
    }
    el.playbackPlayIcon.className = 'ph-bold ph-pause';
    playbackTimer = setInterval(() => {
        let next = Number(el.playbackSlider.value) + 1;
        if (next >= telemetryLog.length) next = 0;
        el.playbackSlider.value = next;
        renderPlaybackFrame(next);
    }, 350);
});

function recordTelemetrySample(isoTs) {
    lastTelemetryAt = isoTs ? new Date(isoTs) : new Date();
    updateTimestampDisplay();
    telemetryLog.push({
        timestamp: lastTelemetryAt.toISOString(),
        moisture: lastMoistureVal !== null ? lastMoistureVal.toFixed(1) : '',
        temperature: lastTempVal !== null ? lastTempVal.toFixed(1) : '',
        pump: lastPumpState,
        heater: lastHeaterState,
        alerts: lastAlertState,
    });
    if (telemetryLog.length > 5000) telemetryLog.shift();
    syncPlaybackSlider();
}

function updateTimestampDisplay() {
    if (!lastTelemetryAt) return;
    const timeStr = lastTelemetryAt.toLocaleTimeString([], { hour12: false });
    const ageSec = (Date.now() - lastTelemetryAt.getTime()) / 1000;
    if (ageSec > 30) {
        el.telemetryTimestamp.textContent = `Stale (${timeStr})`;
        el.telemetryTimestamp.classList.add('stale');
        el.liveTag.classList.add('stale');
        if (isConnected) el.connectionText.textContent = 'Stale Signal';
    } else {
        el.telemetryTimestamp.textContent = `Last update: ${timeStr}`;
        el.telemetryTimestamp.classList.remove('stale');
        el.liveTag.classList.remove('stale');
        if (isConnected) el.connectionText.textContent = 'Connected';
    }
}

// Wake Diagnostic Sweeps
function sweepMoistureOnce(onDone) {
    if (hasLiveMoisture || diagnosticCancelled) {
        if (onDone) onDone();
        return;
    }
    el.moistureZonePill.className = 'status-pill';
    el.moistureZonePill.textContent = 'Diagnostic Check';
    animateGauge('moisture', -130, 130, 0, 100, 750, easeInOutCubic, (angle, val) => {
        if (hasLiveMoisture || diagnosticCancelled) return;
        currentMoistureAngle = angle;
        el.moisturePointer.setAttribute('transform', `rotate(${angle})`);
        el.moistureValue.textContent = val.toFixed(1);
    }, () => {
        if (hasLiveMoisture || diagnosticCancelled) { if (onDone) onDone(); return; }
        setTimeout(() => {
            if (hasLiveMoisture || diagnosticCancelled) { if (onDone) onDone(); return; }
            animateGauge('moisture', 130, -130, 100, 0, 650, easeOutCubic, (angle, val) => {
                if (hasLiveMoisture || diagnosticCancelled) return;
                currentMoistureAngle = angle;
                el.moisturePointer.setAttribute('transform', `rotate(${angle})`);
                el.moistureValue.textContent = val.toFixed(1);
            }, onDone);
        }, 80);
    });
}

function sweepTempOnce(onDone) {
    if (hasLiveTemp || diagnosticCancelled) {
        if (onDone) onDone();
        return;
    }
    el.tempZonePill.className = 'status-pill';
    el.tempZonePill.textContent = 'Diagnostic Check';
    animateGauge('temperature', -90, 90, 20, 40, 750, easeInOutCubic, (angle, val) => {
        if (hasLiveTemp || diagnosticCancelled) return;
        currentTempAngle = angle;
        el.temperaturePointer.setAttribute('transform', `rotate(${angle})`);
        el.temperatureValue.textContent = val.toFixed(1);
    }, () => {
        if (hasLiveTemp || diagnosticCancelled) { if (onDone) onDone(); return; }
        setTimeout(() => {
            if (hasLiveTemp || diagnosticCancelled) { if (onDone) onDone(); return; }
            animateGauge('temperature', 90, -90, 40, 20, 650, easeOutCubic, (angle, val) => {
                if (hasLiveTemp || diagnosticCancelled) return;
                currentTempAngle = angle;
                el.temperaturePointer.setAttribute('transform', `rotate(${angle})`);
                el.temperatureValue.textContent = val.toFixed(1);
            }, onDone);
        }, 80);
    });
}

function runWakeDiagnostic() {
    if (!splashDone || diagnosticStarted || diagnosticCancelled) return;
    if (hasLiveMoisture && hasLiveTemp) return;
    diagnosticStarted = true;
    sweepMoistureOnce(() => {
        if (diagnosticCancelled) return;
        sweepTempOnce(() => {
            if (diagnosticCancelled) return;
            let remaining = 2;
            const finishBoth = () => {
                remaining--;
                if (remaining > 0) return;
                if (!hasLiveMoisture) {
                    currentMoistureAngle = -130;
                    el.moisturePointer.setAttribute('transform', 'rotate(-130)');
                    el.moistureValue.textContent = '--';
                    el.moistureZonePill.className = 'status-pill';
                    el.moistureZonePill.textContent = isConnected ? 'Waiting for data' : 'Offline';
                }
                if (!hasLiveTemp) {
                    currentTempAngle = -90;
                    el.temperaturePointer.setAttribute('transform', 'rotate(-90)');
                    el.temperatureValue.textContent = '--';
                    el.tempZonePill.className = 'status-pill';
                    el.tempZonePill.textContent = isConnected ? 'Waiting for data' : 'Offline';
                }
            };
            sweepMoistureOnce(finishBoth);
            sweepTempOnce(finishBoth);
        });
    });
}

// WebSocket Connection
function setConnectionStatus(connected) {
    isConnected = connected;
    if (connected) {
        el.connectionDot.classList.add('connected');
        el.connectionText.textContent = 'Connected';
        reconnectAttempts = 0;
    } else {
        el.connectionDot.classList.remove('connected');
        el.connectionText.textContent = 'Disconnected';
        runWakeDiagnostic();
    }
    if (el.splashConnDot) el.splashConnDot.classList.toggle('connected', connected);
    if (el.splashConnText && el.splashActions?.style.display !== 'none') {
        el.splashConnText.textContent = connected
            ? 'Link Ready • Awaiting Sensor Packets'
            : 'Hardware Telemetry Offline';
    }
}

function connectWebSocket() {
    try {
        ws = new WebSocket(WS_URL);
        ws.onopen = () => setConnectionStatus(true);
        ws.onclose = () => {
            setConnectionStatus(false);
            if (reconnectAttempts < maxReconnectAttempts) {
                reconnectAttempts++;
                const delay = Math.min(1000 * Math.pow(1.5, reconnectAttempts), 20000);
                setTimeout(connectWebSocket, delay);
            }
        };
        ws.onerror = () => setConnectionStatus(false);
        ws.onmessage = (event) => {
            try {
                handleIncomingData(JSON.parse(event.data));
            } catch (e) {
                console.error('Payload parse error:', e);
            }
        };
    } catch (_) {
        setConnectionStatus(false);
    }
}

function handleIncomingData(data) {
    if (data.type === 'init' && data.data) {
        if (data.thresholds) applyThresholdsUI(data.thresholds);
        if (Array.isArray(data.incidents)) {
            incidents.splice(0, incidents.length, ...data.incidents);
            renderIncidents();
        }
        const d = data.data;
        let receivedAny = false;
        if (d.moisture !== undefined && d.moisture !== '--') {
            updateMoisture(d.moisture);
            receivedAny = true;
        }
        if (d.temperature !== undefined && d.temperature !== '--') {
            updateTemperature(d.temperature);
            receivedAny = true;
        }
        if (d.pump !== undefined) updatePumpStatus(d.pump);
        if (d.heater !== undefined) updateHeaterStatus(d.heater);
        if (d.alerts !== undefined) updateAlerts(d.alerts);
        if (receivedAny) recordTelemetrySample(data.last_mqtt_at);
        return;
    }

    if (data.type === 'config' && data.data) {
        applyThresholdsUI(data.data);
        return;
    }

    if (data.type === 'incident' && data.data) {
        incidents.unshift(data.data);
        if (incidents.length > 200) incidents.pop();
        renderIncidents();
        return;
    }

    if (isPlaybackMode) return;
    triggerPacketPulse(el.connectionDot);

    switch (data.topic) {
        case 'moisture':
            updateMoisture(data.value);
            recordTelemetrySample(data.timestamp);
            break;
        case 'temperature':
            updateTemperature(data.value);
            recordTelemetrySample(data.timestamp);
            break;
        case 'pump':
            updatePumpStatus(data.value);
            recordTelemetrySample(data.timestamp);
            break;
        case 'heater':
            updateHeaterStatus(data.value);
            recordTelemetrySample(data.timestamp);
            break;
        case 'alerts':
            updateAlerts(data.value);
            recordTelemetrySample(data.timestamp);
            break;
    }
}

function hydrateCachedTelemetry() {
    try {
        const raw = localStorage.getItem('kilimofly-last-cache');
        if (!raw) return;
        const cached = JSON.parse(raw);
        if (cached.moisture !== null && cached.moisture !== undefined) {
            el.moistureValue.textContent = Number(cached.moisture).toFixed(1);
            const ang = -130 + (Number(cached.moisture) / 100) * 260;
            currentMoistureAngle = ang;
            el.moisturePointer.setAttribute('transform', `rotate(${ang})`);
            evaluateMoistureZone(Number(cached.moisture), true);
        }
        if (cached.temperature !== null && cached.temperature !== undefined) {
            el.temperatureValue.textContent = Number(cached.temperature).toFixed(1);
            const ang = -90 + ((Number(cached.temperature) - 20) / 20) * 180;
            currentTempAngle = ang;
            el.temperaturePointer.setAttribute('transform', `rotate(${ang})`);
            evaluateTempZone(Number(cached.temperature), true);
        }
    } catch (_) {}
}

document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initGaugeScales();
    updateGaugeThresholdGeometry(thresholds);
    updateEnvelopeTargetBox(thresholds);
    initInteractiveZoneScales(openSettingsDrawer);
    bindThresholdBandControls();
    updateThresholdEditorVisuals();
    initMoistureRain();
    hydrateCachedTelemetry();

    bindEnvelopeTooltip(() => ({
        moisture: lastMoistureVal,
        temp: lastTempVal,
        thresholds,
    }));
    bindSparklineTooltip('moistureSparkline', 'moistureSparkHoverDot', 'moistureSparkTooltip', () => moistureSamples, 0, 100, '%');
    bindSparklineTooltip('tempSparkline', 'tempSparkHoverDot', 'tempSparkTooltip', () => tempSamples, 20, 40, '°C');

    // Clickable Target Bugs -> Open Thresholds & focus matching input
    [
        [el.moistureBugMin, el.inputMoistureMin],
        [el.moistureBugMax, el.inputMoistureMax],
        [el.tempBugMin, el.inputTempMin],
        [el.tempBugMax, el.inputTempMax],
    ].forEach(([bugEl, inputEl]) => {
        bugEl?.addEventListener('click', () => {
            openSettingsDrawer();
            setTimeout(() => inputEl?.focus(), 220);
        });
    });

    // Keyboard Shortcuts (T: Theme, R: Replay, L: Logs, F: Focus Mode, Esc: Exit)
    document.addEventListener('keydown', (e) => {
        if (!el.loadingOverlay.classList.contains('hidden')) {
            if (e.key === 'Escape' && el.splashActions?.style.display !== 'none') {
                el.skipSplashBtn?.click();
            }
            return;
        }
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
        const k = e.key.toLowerCase();
        if (k === 't') el.themeToggle?.click();
        else if (k === 'r') el.playbackToggle?.click();
        else if (k === 'l') el.incidentsToggle?.click();
        else if (k === 'f') toggleFocusMode();
        else if (e.key === 'Escape') {
            closeAllDrawers();
            closeOverflowMenu();
            if (document.body.classList.contains('focus-mode')) toggleFocusMode(false);
        }
    });

    connectWebSocket();

    if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    setInterval(updateTimestampDisplay, 5000);
    setInterval(refreshRuntimes, 1000);

    let splashDismissed = false;
    let isStartingHardware = false;
    let isDashboardStartingHardware = false;
    let hardwareAttempts = 0;
    let lastHardwareAttemptMs = null;

    function formatElapsedWait(ms) {
        const totalSec = Math.max(1, Math.round(ms / 1000));
        if (totalSec < 60) return `${totalSec}s`;
        const m = Math.floor(totalSec / 60);
        const s = totalSec % 60;
        return `${m}m ${String(s).padStart(2, '0')}s`;
    }

    function enterDashboard() {
        if (splashDismissed) return;
        splashDismissed = true;
        el.loadingOverlay.classList.add('hidden');
        playDashboardEntrance();
        setTimeout(() => {
            splashDone = true;
            if (!hasLiveMoisture && !hasLiveTemp) {
                runWakeDiagnostic();
            }
        }, 350);
    }

    async function checkHardwareSending() {
        if (hasLiveMoisture || hasLiveTemp) return true;
        try {
            const res = await fetch('/api/logs?limit=1');
            if (!res.ok) return false;
            const data = await res.json();
            const vals = data.current_values || {};
            const hasValues = (vals.moisture && vals.moisture !== '--') || (vals.temperature && vals.temperature !== '--');
            const freshMqtt = data.last_mqtt_at ? ((Date.now() - new Date(data.last_mqtt_at).getTime()) / 1000) <= 45 : false;
            return Boolean(data.mqtt_connected && hasValues && freshMqtt);
        } catch (_) {
            return false;
        }
    }

    function setSplashFeedback(msg, tone = 'info') {
        if (!el.splashFeedback || !el.splashStatusMsg) return;
        if (!msg) {
            el.splashFeedback.hidden = true;
            el.splashStatusMsg.textContent = '';
            return;
        }
        el.splashFeedback.hidden = false;
        el.splashFeedback.classList.toggle('is-warn', tone === 'warn');
        if (el.splashFeedbackIcon) {
            el.splashFeedbackIcon.className = tone === 'warn'
                ? 'ph-bold ph-warning-circle'
                : 'ph-bold ph-info';
        }
        el.splashStatusMsg.textContent = msg;
    }

    function showSplashPrompt() {
        if (splashDismissed) return;
        if (el.splashSpinner) el.splashSpinner.style.display = 'none';
        if (el.splashActions) el.splashActions.style.display = 'flex';
        if (el.splashConnDot) el.splashConnDot.classList.toggle('connected', isConnected);
        if (el.splashConnText) {
            el.splashConnText.textContent = isConnected
                ? 'Link Ready • Awaiting Sensor Packets'
                : 'Hardware Telemetry Offline';
        }
        setTimeout(() => el.startHardwareBtn?.focus(), 40);
    }

    el.startHardwareBtn?.addEventListener('click', async () => {
        if (isStartingHardware) {
            setSplashFeedback('Be patient — the message will be received, the mail pigeons are working round the clock.', 'info');
            return;
        }

        isStartingHardware = true;
        el.startHardwareBtn.classList.add('is-loading');
        el.startHardwareBtn.setAttribute('aria-busy', 'true');
        if (el.startHardwareLabel) el.startHardwareLabel.textContent = 'Starting Hardware…';

        if (hardwareAttempts >= 1 && lastHardwareAttemptMs) {
            const elapsedStr = formatElapsedWait(Date.now() - lastHardwareAttemptMs);
            setSplashFeedback(`Oh, you again? Ok, let's see if they are back after ${elapsedStr}...`, 'info');
        } else {
            setSplashFeedback('Signaling hardware to wake up…', 'info');
        }

        hardwareAttempts++;
        lastHardwareAttemptMs = Date.now();

        if (!isConnected) {
            connectWebSocket();
        }

        try {
            const response = await fetch('/api/hardware/start', { method: 'POST' });
            const result = await response.json();
            if (!response.ok || result.status !== 'ok') {
                throw new Error(result.message || 'Hardware startup was not confirmed.');
            }
            setSplashFeedback('Hardware online — opening dashboard.', 'info');
            enterDashboard();
        } catch (error) {
            if (el.startHardwareLabel) el.startHardwareLabel.textContent = 'Start Hardware';
            setSplashFeedback(`Hardware startup failed: ${error.message}`, 'warn');
        } finally {
            isStartingHardware = false;
            el.startHardwareBtn.classList.remove('is-loading');
            el.startHardwareBtn.setAttribute('aria-busy', 'false');
        }
    });

    el.dashboardStartHardwareBtn?.addEventListener('click', async () => {
        if (isDashboardStartingHardware) return;

        isDashboardStartingHardware = true;
        const button = el.dashboardStartHardwareBtn;
        const label = el.dashboardStartHardwareLabel;
        button.disabled = true;
        button.classList.remove('is-error', 'is-success');
        button.classList.add('is-loading');
        button.setAttribute('aria-busy', 'true');
        if (label) label.textContent = 'Starting…';
        if (el.dashboardStartHardwareStatus) {
            el.dashboardStartHardwareStatus.textContent = 'Sending run to kilimofly slash cmd.';
        }

        try {
            const response = await fetch('/api/hardware/start', { method: 'POST' });
            const result = await response.json();
            if (!response.ok || result.status !== 'ok') {
                throw new Error(result.message || 'Hardware startup was not confirmed.');
            }

            button.classList.add('is-success');
            if (label) label.textContent = 'Hardware Started';
            if (el.dashboardStartHardwareStatus) {
                el.dashboardStartHardwareStatus.textContent = 'Hardware startup confirmed.';
            }
            window.setTimeout(() => {
                if (!isDashboardStartingHardware) {
                    button.classList.remove('is-success');
                    if (label) label.textContent = 'Start Hardware';
                }
            }, 2500);
        } catch (error) {
            button.classList.add('is-error');
            if (label) label.textContent = 'Retry Hardware';
            if (el.dashboardStartHardwareStatus) {
                el.dashboardStartHardwareStatus.textContent = `Hardware startup failed: ${error.message}`;
            }
        } finally {
            isDashboardStartingHardware = false;
            button.disabled = false;
            button.classList.remove('is-loading');
            button.setAttribute('aria-busy', 'false');
        }
    });

    el.skipSplashBtn?.addEventListener('click', () => {
        if (el.skipSplashBtn) el.skipSplashBtn.disabled = true;
        if (el.startHardwareBtn) el.startHardwareBtn.disabled = true;
        setSplashFeedback('Someone is in a hurry 🤭', 'info');
        setTimeout(() => {
            enterDashboard();
        }, 900);
    });

    setTimeout(async () => {
        const active = await checkHardwareSending();
        if (active || hasLiveMoisture || hasLiveTemp) {
            enterDashboard();
        } else {
            showSplashPrompt();
        }
    }, 850);
});
