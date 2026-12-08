/*
 * GPS Sign Logger - web app shell.
 *
 * Position source: navigator.geolocation (phone GNSS). All processing and
 * storage stay client-side; KML/CSV/summary/dashboard are generated at export
 * time from the raw fix + event layer kept in IndexedDB.
 */

import {
  SIGN_GROUPS, SPEED_VALUES, APP_VERSION, signValueOf,
  adasText, reportVerdict, signColorHex, analyzeMismatches, haversineM,
  formatLength, computeStats, classifyAccuracy, POSITION_LABELS,
  segmentInfoByMarker, segmentTag, markerVerdict, applyMarkerEdit,
  signLabelOf, parseDesktopEventsJsonl, parseNmeaRawLog,
  buildKml, buildMarkersCsv, buildSummary,
  buildRawJsonl, parseRawJsonl, fmtLocal, fmtUtc, fmtClock, fmtDate,
  sessionNameFor,
} from './core.js?v=1.3.3';
import { store, replayMarkers, deriveTrack } from './storage.js?v=1.3.3';
import { buildDashboardHtml } from './dashboard.js?v=1.3.3';
import { makeZip } from './zip.js?v=1.3.3';

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];
const params = new URLSearchParams(location.search);
const NO_TILES = params.get('notiles') === '1';

/* ------------------------------------------------------------------ state */

const SIGN_INDEX = new Map();
for (const group of SIGN_GROUPS) {
  for (const button of group.buttons) {
    SIGN_INDEX.set(button.sign, { ...button, category: group.category });
  }
}

const state = {
  session: null,
  fixes: [],
  events: [],
  markers: [],
  track: [],
  fixSeq: 1,
  eventSeq: 1,
  distanceM: 0,

  watchId: null,
  geoError: null,
  lastFix: null,
  lastAccepted: null,
  speedKmh: null,
  derivedSpeeds: [],
  fixState: 'waiting',

  liveMap: null,
  mapTrack: null,
  mapSegments: null,
  mapMarkers: null,
  markerLayers: new Map(),
  posMarker: null,
  accCircle: null,
  follow: true,
  mapFitted: false,
  derivedTimer: 0,

  captureFix: null,
  pendingSign: null,
  keyBuffer: '',
  keyTimer: null,
  openSheet: null,
  confirmCb: null,
  renameTarget: null,
  editTarget: null,
  editSign: '',
  editAdasVal: null,
  editVerdict: null,

  demoTimer: null,
  demoRoute: null,
  demoIndex: 0,

  review: null,
  reviewFilter: 'all',
  reviewMap: null,
  reviewLayers: new Map(),

  wakeLock: null,
  storageWarned: false,
  tileErrorShown: false,
  geoWatchdog: null,
  mediaKeepAlive: true,
  accWindow: [],
  positionSource: null,
};

/* ---------------------------------------------------------------- helpers */

function div(className, text) {
  const el = document.createElement('div');
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function vibrate(pattern) {
  try { navigator.vibrate?.(pattern); } catch { /* unsupported */ }
}

function toast(message, type = '', ms = 2600) {
  const el = div('toast' + (type ? ' ' + type : ''), message);
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 250);
  }, ms);
  return el;
}

function storageError(err) {
  console.error('Storage write failed', err);
  if (!state.storageWarned) {
    state.storageWarned = true;
    toast('Storage write failed - data may not survive a reload. Export soon.', 'warn', 6000);
  }
}

function markerColor(m) {
  return signColorHex(m.sign)
    || { no_sign: '#333333', autobahn: '#ff6600', remark: '#00aa00' }[m.category]
    || '#0b6bcb';
}

function verdictOf(m) {
  return markerVerdict(m);   // honours manual overrides
}

function nowForSession() {
  if (state.session?.demo && state.lastFix) return state.lastFix.t;
  return Date.now();
}

const isLive = () => !!state.session && state.session.status === 'active';

function speedKmhOf(fix) {
  if (fix && fix.speed !== null && fix.speed !== undefined && Number.isFinite(fix.speed)) {
    return fix.speed * 3.6;
  }
  return state.speedKmh;
}

function captureLine(fix) {
  const parts = [`fix ${fmtLocal(fix.t).slice(11)}`];
  if (fix.acc !== null && fix.acc !== undefined) parts.push(`\u00b1${Math.round(fix.acc)} m`);
  const kmh = speedKmhOf(fix);
  if (kmh !== null && kmh !== undefined) parts.push(`${Math.round(kmh)} km/h`);
  return parts.join('  \u00b7  ');
}

/* ----------------------------------------------------------------- canvas */

function showScreen(name) {
  for (const el of $$('.screen')) el.classList.add('hidden');
  $('#screen-' + name).classList.remove('hidden');
  document.body.classList.toggle('on-live', name === 'live');
  closeAllSheets();
  updateLastEntry();
  if (name === 'live') setTimeout(() => state.liveMap?.invalidateSize(), 60);
  if (name === 'review') setTimeout(() => state.reviewMap?.invalidateSize(), 80);
}

/* ----------------------------------------------------------------- sheets */

const sheetById = id => document.getElementById(id);

function showSheet(el) {
  closeAllSheets({ abort: false });   // switching sheets keeps the pending capture
  el.classList.add('open');
  el.removeAttribute('inert');
  el.removeAttribute('aria-hidden');
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
  $('#backdrop').classList.remove('hidden');
  $('.app').setAttribute('inert', '');   // trap focus + input inside the sheet
  state.openSheet = el;
}

function closeSheet(el, { abort = true } = {}) {
  if (!el) return;
  el.classList.remove('open');
  el.setAttribute('inert', '');
  el.setAttribute('aria-hidden', 'true');
  if (state.openSheet === el) state.openSheet = null;
  if (abort && (el.id === 'sheet-sign' || el.id === 'sheet-adas')) {
    state.captureFix = null;
    state.pendingSign = null;
  }
  if (!document.querySelector('.sheet.open')) {
    $('#backdrop').classList.add('hidden');
    $('.app').removeAttribute('inert');
  }
}

function closeAllSheets({ abort = true } = {}) {
  for (const el of $$('.sheet.open')) closeSheet(el, { abort });
}

function showConfirm({ title, body, yes = 'Confirm', danger = true, onYes }) {
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body || '';
  const btn = $('#confirm-yes');
  btn.textContent = yes;
  btn.className = 'btn wide ' + (danger ? 'danger' : 'primary');
  state.confirmCb = onYes;
  showSheet(sheetById('sheet-confirm'));
}

/* ------------------------------------------------------------- sign sheets */

function renderSignGroups(root = $('#sign-groups')) {
  if (root.dataset.ready) return;
  for (const group of SIGN_GROUPS) {
    const section = div('sign-group');
    const head = document.createElement('h3');
    const swatch = div('swatch');
    swatch.style.background = group.color;
    head.append(swatch, document.createTextNode(group.title));
    const grid = div('sign-grid');
    for (const button of group.buttons) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sign-btn'
        + (group.category === 'end_limit' ? ' end' : '')
        + (group.category === 'zone' ? ' zone' : '')
        + (group.category === 'autobahn' ? ' other' : '')
        + (group.category === 'no_sign' ? ' wide-btn' : '');
      const useFace = ['limit', 'end_limit', 'zone'].includes(group.category)
        || button.sign === 'Z282' || button.sign.startsWith('Z33');
      if (useFace) {
        const arrow = (button.text.match(/[▸◂]/) || [null])[0];
        const face = button.sign.startsWith('Z33')
          ? roadFaceSvg(button.sign)
          : signFaceSvg(button.sign, group.category);
        // the blue-square signs are hard to tell apart at button size, so
        // they get double width and keep a short word next to the face
        const word = button.sign === 'Z282' ? 'Unlimited'
          : button.sign.startsWith('Z330') ? 'BAB'
            : button.sign.startsWith('Z331') ? 'Motor road' : null;
        if (word) b.classList.add('wide2');
        b.innerHTML = face
          + (word ? `<span class="face-text">${word}</span>` : '')
          + (arrow ? `<span class="arrow">${arrow}</span>` : '');
        b.setAttribute('aria-label', button.label);
      } else {
        b.textContent = button.text;
      }
      b.title = button.tip;
      b.dataset.sign = button.sign;
      b.dataset.label = button.label;
      b.dataset.category = group.category;
      grid.appendChild(b);
    }
    section.append(head, grid);
    root.appendChild(section);
  }
  root.dataset.ready = '1';
}

function renderAdasPresetsInto(root) {
  root.replaceChildren();
  for (const v of SPEED_VALUES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.innerHTML = signFaceSvg(`Z274-${v}`, 'limit');
    b.title = `${v} km/h shown on the display`;
    b.setAttribute('aria-label', `${v} km/h`);
    b.dataset.value = String(v);
    root.appendChild(b);
  }
}

function renderAdasPresets() {
  const root = $('#adas-presets');
  for (const v of SPEED_VALUES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    // the face a cluster would show for that displayed limit
    b.innerHTML = signFaceSvg(`Z274-${v}`, 'limit');
    b.title = `${v} km/h shown on the display`;
    b.setAttribute('aria-label', `${v} km/h`);
    b.dataset.value = String(v);
    root.appendChild(b);
  }
  // quick answers get faces too: struck empty disc = none, Z282 = unlimited
  const noneBtn = $('#sheet-adas [data-adas="none"]');
  if (noneBtn && !noneBtn.dataset.faceReady) {
    noneBtn.innerHTML = adasNoneSvg() + '<span>none</span>';
    noneBtn.dataset.faceReady = '1';
  }
  const unBtn = $('#sheet-adas [data-adas="unlimited"]');
  if (unBtn && !unBtn.dataset.faceReady) {
    unBtn.innerHTML = signFaceSvg('Z282', 'autobahn') + '<span>unlimited</span>';
    unBtn.dataset.faceReady = '1';
  }
}

/**
 * Flat SVG face of a German speed sign so limit vs end-of-limit is
 * distinguishable at a glance while driving: red ring = limit (Z274 /
 * Z274.1), grey diagonal stripes = end (Z278 / Z274.2 / Z282). Zones carry
 * the ZONE wordmark like the real signs.
 */
function signFaceSvg(sign, category) {
  const v = signValueOf(sign);
  const zone = category === 'zone';
  const striped = category === 'end_limit' || sign.startsWith('Z274.2')
    || sign === 'Z282';
  const ring = striped
    ? '<circle cx="20" cy="20" r="19.2" fill="#ffffff" stroke="#8d979e" stroke-width="1.6"/>'
    : '<circle cx="20" cy="20" r="17.2" fill="#ffffff" stroke="#d40000" stroke-width="5.6"/>';
  const stripes = striped
    ? '<g style="clip-path:circle(48% at 50% 50%)" fill="#8d979e">'
      + '<rect x="-8" y="7" width="56" height="5.4" transform="rotate(-45 20 20)"/>'
      + '<rect x="-8" y="17.3" width="56" height="5.4" transform="rotate(-45 20 20)"/>'
      + '<rect x="-8" y="27.6" width="56" height="5.4" transform="rotate(-45 20 20)"/>'
      + '</g>'
    : '';
  // striped faces put the digits on a clean white plate: grey stripes
  // crossing the number made end-of-limit values hard to read at a glance.
  // The plate is an ellipse wide enough for three-digit values.
  const plate = striped && v !== null
    ? `<ellipse cx="20" cy="${zone ? 24.5 : 20}" `
      + `rx="${v > 99 ? 13.6 : 11.2}" ry="${zone ? 12.6 : 11.2}" fill="#ffffff"/>`
    : '';
  const num = v === null ? ''
    : `<text x="20" y="${zone ? 23 : 26}" text-anchor="middle" `
      + `font-family="Arial, Helvetica, sans-serif" font-size="${String(v).length > 2 ? 14 : 17.5}" `
      + `font-weight="700" fill="#111111">${v}</text>`;
  const zoneWord = zone
    ? '<text x="20" y="31.5" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" '
      + 'font-size="7" font-weight="700" fill="#111111" letter-spacing=".4">ZONE</text>'
    : '';
  return `<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">${ring}${stripes}${plate}${num}${zoneWord}</svg>`;
}

/* Blue-square pictograms: bridge-over-road = Autobahn (Z330), car =
 * motor road (Z331). Begin = white pictogram on blue; end = black
 * pictogram on white behind red diagonal stripes. The motorway symbol is
 * drawn like the real Z330: two converging road edges passing under a
 * bridge bar (a solid stem would read as a "T"). */
function motorwayPict(fg) {
  return `<g fill="${fg}">`
    + '<path d="M10.6 32 L17.6 16.4 h1.7 L15.4 32 Z"/>'
    + '<path d="M29.4 32 L22.4 16.4 h-1.7 L24.6 32 Z"/>'
    + '<rect x="8" y="8.6" width="24" height="4.2" rx="1.1"/>'
    + '</g>';
}

function carPict(fg) {
  return `<g fill="${fg}"><rect x="13" y="10.5" width="14" height="7" rx="2.5"/>`
    + '<rect x="10" y="16.5" width="20" height="8" rx="2.5"/>'
    + '<rect x="11.5" y="24.5" width="5" height="4.2" rx="1.2"/>'
    + '<rect x="23.5" y="24.5" width="5" height="4.2" rx="1.2"/></g>';
}

function roadFaceSvg(sign) {
  const begin = sign === 'Z330.1' || sign === 'Z331.1';
  const motor = sign === 'Z331.1' || sign === 'Z331.2';
  const bg = begin ? '#0058a8' : '#ffffff';
  const fg = begin ? '#ffffff' : '#111111';
  const stripes = begin ? ''
    : '<g style="clip-path:inset(7% round 14%)" fill="#d40000">'
      + '<rect x="-8" y="8" width="56" height="4.6" transform="rotate(-45 20 20)"/>'
      + '<rect x="-8" y="17.7" width="56" height="4.6" transform="rotate(-45 20 20)"/>'
      + '<rect x="-8" y="27.4" width="56" height="4.6" transform="rotate(-45 20 20)"/>'
      + '</g>';
  const pict = motor ? carPict(fg) : motorwayPict(fg);
  return '<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">'
    + `<rect x="0.8" y="0.8" width="38.4" height="38.4" rx="6.5" fill="${bg}" `
    + `stroke="${begin ? '#003f7a' : '#8d979e'}" stroke-width="1.6"/>${stripes}${pict}</svg>`;
}

/** 'none' glyph for the ADAS sheet: an empty display - plain disc, struck. */
function adasNoneSvg() {
  return '<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">'
    + '<circle cx="20" cy="20" r="19.2" fill="#ffffff" stroke="#8d979e" stroke-width="1.6"/>'
    + '<rect x="8" y="17.6" width="24" height="4.8" rx="2.4" fill="#8d979e" '
    + 'transform="rotate(-45 20 20)"/></svg>';
}

function openReport() {
  if (!isLive()) return;
  const fix = state.lastAccepted;
  if (!fix) {
    toast('No GPS fix yet - wait for FIX OK', 'warn');
    return;
  }
  const age = nowForSession() - fix.t;
  if (age > 5000) {
    toast('Last fix is stale - wait for FIX OK', 'warn');
    return;
  }
  if (fix.acc !== null && fix.acc !== undefined && fix.acc > 150) {
    toast(`Accuracy \u00b1${Math.round(fix.acc)} m is too poor - wait for a better fix`, 'warn', 3600);
    return;
  }
  state.captureFix = fix;
  state.pendingSign = null;
  $('#sign-remark').value = '';
  $('#sign-capture').textContent = captureLine(fix);
  showSheet(sheetById('sheet-sign'));
}

function chooseSignDef(def) {
  if (!def) return;
  if (!state.captureFix) {
    toast('Capture expired - report the sign again', 'warn');
    closeAllSheets();
    return;
  }
  state.pendingSign = def;
  $('#adas-sign').textContent = `${def.label} [${def.sign || 'no sign'}]  \u00b7  `
    + captureLine(state.captureFix);
  $('#adas-value').value = '';
  $('#adas-remark').value = '';
  showSheet(sheetById('sheet-adas'));
  if (window.matchMedia('(pointer: fine)').matches) {
    setTimeout(() => $('#adas-value').focus(), 260);
  }
}

async function commitAdas(adas) {
  const p = state.pendingSign;
  const fix = state.captureFix;
  if (!p || !fix) {
    closeAllSheets();
    return;
  }
  const signRemark = $('#sign-remark').value.trim();
  const adasRemark = $('#adas-remark').value.trim();
  const text = [signRemark, adasRemark].filter(Boolean).join(' | ');
  const marker = createMarker(fix, p, adas, text);
  closeAllSheets();
  state.captureFix = null;
  state.pendingSign = null;
  await commitMarker(marker);
}

function commitAdasFromInput() {
  const raw = $('#adas-value').value.trim();
  if (!raw) {
    toast('Enter a value, or pick none / unlimited / Skip', 'warn');
    return;
  }
  const value = parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 1 || value > 999) {
    toast('Invalid ADAS value', 'warn');
    return;
  }
  commitAdas(value);
}

/* ---------------------------------------------------------------- markers */

function createMarker(fix, def, adas, text) {
  let label = def.label;
  if (adas !== null && adas !== undefined) label += `  |  ADAS: ${adasText(adas)}`;
  return {
    id: uid(),
    category: def.category,
    sign: def.sign,
    label,
    text: text || '',
    lat: fix.lat,
    lon: fix.lon,
    t: fix.t,
    time: fmtLocal(fix.t),
    time_utc: fmtUtc(fix.t),
    speed_kmh: speedKmhOf(fix),
    acc: fix.acc,
    adas: adas === undefined ? null : adas,
  };
}

async function commitMarker(marker) {
  state.markers.push(marker);
  await appendEvent({
    type: 'add', marker,
    t: marker.t, time: marker.time, time_utc: marker.time_utc,
    lat: marker.lat, lon: marker.lon, acc: marker.acc,
    speed_kmh: marker.speed_kmh, sign: marker.sign,
    category: marker.category, label: marker.label,
    text: marker.text, adas: marker.adas,
  });
  addMarkerToLiveMap(marker);
  updateMarkerUI();
  scheduleDerived();
  if (!state.session?.demo) {
    toast('\u2713 ' + marker.label, '', 2800);
    vibrate([35, 25, 55]);
  }
  persistSessionProgress();
}

async function undoMarker() {
  if (!isLive()) return;
  const marker = state.markers.pop();
  if (!marker) {
    toast('No marker to undo', 'warn');
    return;
  }
  await appendEvent({ type: 'undo', markerId: marker.id, t: nowForSession() });
  const layer = state.markerLayers.get(marker.id);
  if (layer) {
    state.mapMarkers.removeLayer(layer);
    state.markerLayers.delete(marker.id);
  }
  updateMarkerUI();
  scheduleDerived();
  persistSessionProgress();
  toast('\u21a9 Undone: ' + marker.label, 'undo', 3000);
  vibrate(25);
}

async function clearMarkers() {
  if (!isLive()) return;
  const n = state.markers.length;
  if (!n) {
    toast('No markers to clear', 'warn');
    return;
  }
  showConfirm({
    title: 'Clear all markers?',
    body: `${n} marker(s) will be removed from the session. The raw event log keeps the fact that they were cleared.`,
    yes: 'Clear all markers',
    onYes: async () => {
      await appendEvent({ type: 'clear_all', t: nowForSession() });
      state.markers.length = 0;
      state.mapMarkers?.clearLayers();
      state.markerLayers.clear();
      updateMarkerUI();
      scheduleDerived();
      persistSessionProgress();
      toast('All markers cleared');
      vibrate(40);
    },
  });
}

function openNote() {
  if (!isLive()) return;
  const fix = state.lastAccepted;
  if (!fix) {
    toast('No GPS fix yet - wait for FIX OK', 'warn');
    return;
  }
  if (nowForSession() - fix.t > 5000) {
    toast('Last fix is stale - wait for FIX OK', 'warn');
    return;
  }
  state.captureFix = fix;
  $('#note-text').value = '';
  $('#note-capture').textContent = captureLine(fix);
  showSheet(sheetById('sheet-note'));
  if (window.matchMedia('(pointer: fine)').matches) {
    setTimeout(() => $('#note-text').focus(), 260);
  }
}

async function saveNote() {
  const text = $('#note-text').value.trim();
  if (!text) {
    toast('Remark is empty', 'warn');
    return;
  }
  const fix = state.captureFix;
  if (!fix) {
    closeAllSheets();
    return;
  }
  const marker = createMarker(fix,
    { sign: '', label: 'Remark', category: 'remark' }, null, text);
  closeAllSheets();
  state.captureFix = null;
  await commitMarker(marker);
}

/* ------------------------------------------------------------ geo + fixes */

const GEO_OPTS = { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 };

function startGeo() {
  if (state.watchId !== null) return;
  if (!navigator.geolocation) {
    setFixState('bad', 'NO GPS API');
    toast('This browser has no geolocation API.', 'warn', 5000);
    return;
  }
  setFixState('waiting', 'SEARCHING');
  state.geoError = null;

  // Surface a blocked permission immediately; some browsers do not deliver
  // an error callback when the permission was already denied.
  if (navigator.permissions?.query) {
    navigator.permissions.query({ name: 'geolocation' }).then(permission => {
      if (permission.state === 'denied' && isLive() && !state.lastFix) {
        state.geoError = 'denied';
        setFixState('bad', 'NO PERMISSION');
        toast('Location is blocked for this page. Allow it in the browser '
          + 'settings, then tap the status pill to retry.', 'warn', 7000);
      }
    }).catch(() => { /* unsupported query */ });
  }

  // If nothing arrives, say so instead of showing SEARCHING forever.
  clearTimeout(state.geoWatchdog);
  state.geoWatchdog = setTimeout(() => {
    if (isLive() && !state.lastFix) {
      setFixState('bad', 'NO FIX');
      toast('No position yet - check location permission and that you are outdoors.', 'warn', 6000);
    }
  }, 15000);

  try {
    state.watchId = navigator.geolocation.watchPosition(onFix, onGeoError, GEO_OPTS);
  } catch (err) {
    onGeoError(err);
  }
}

function stopGeo() {
  clearTimeout(state.geoWatchdog);
  state.geoWatchdog = null;
  if (state.watchId !== null) {
    navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
  }
}

function onGeoError(err) {
  clearTimeout(state.geoWatchdog);
  state.geoWatchdog = null;
  const code = err && err.code;
  if (code === 1) {
    state.geoError = 'denied';
    stopGeo();
    setFixState('bad', 'NO PERMISSION');
    toast('Location permission denied. Allow location for this site, then tap the status pill.', 'warn', 7000);
  } else if (code === 2) {
    state.geoError = 'unavailable';
    setFixState('bad', 'NO FIX');
  } else {
    state.geoError = 'timeout';
    setFixState('waiting', 'SEARCHING');
  }
}

function onFix(pos) {
  if (!isLive()) return;
  const c = pos.coords || {};
  if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) return;
  const t = Number.isFinite(pos.timestamp) && pos.timestamp > 0 ? pos.timestamp : Date.now();
  if (state.lastFix && t <= state.lastFix.t) return;

  const acc = Number.isFinite(c.accuracy) ? c.accuracy : null;
  const poor = acc !== null && acc > 150;
  let jump = false;
  if (!poor && state.lastAccepted) {
    const dt = (t - state.lastAccepted.t) / 1000;
    if (dt > 0.3) {
      const d = haversineM(state.lastAccepted.lat, state.lastAccepted.lon,
        c.latitude, c.longitude);
      if (d / dt > 111.1) jump = true;   // > 400 km/h: GPS jump
    }
  }

  const fix = {
    sessionId: state.session.id,
    seq: state.fixSeq++,
    t,
    lat: c.latitude,
    lon: c.longitude,
    acc,
    alt: Number.isFinite(c.altitude) ? c.altitude : null,
    speed: Number.isFinite(c.speed) ? c.speed : null,
    heading: Number.isFinite(c.heading) ? c.heading : null,
  };
  if (jump) fix.jump = true;
  if (poor) fix.poor = true;
  acceptFix(fix);
}

function acceptFix(fix) {
  clearTimeout(state.geoWatchdog);
  state.geoWatchdog = null;
  state.lastFix = fix;
  state.fixes.push(fix);
  store.appendFix(fix).catch(storageError);
  state.geoError = null;

  let speedKmh = fix.speed !== null && fix.speed !== undefined ? fix.speed * 3.6 : null;

  if (!fix.jump && !fix.poor) {
    if (state.lastAccepted) {
      const dt = (fix.t - state.lastAccepted.t) / 1000;
      if (dt > 0.3) {
        const d = haversineM(state.lastAccepted.lat, state.lastAccepted.lon, fix.lat, fix.lon);
        if (d < 5000) state.distanceM += d;
        if (dt > 0.5) {
          const derived = d / dt * 3.6;
          if (derived < 400) {
            state.derivedSpeeds.push(derived);
            if (state.derivedSpeeds.length > 3) state.derivedSpeeds.shift();
          }
        }
      }
    }
    if (speedKmh === null && state.derivedSpeeds.length) {
      const sorted = [...state.derivedSpeeds].sort((a, b) => a - b);
      speedKmh = sorted[Math.floor(sorted.length / 2)];
    }
    state.track.push({ lat: fix.lat, lon: fix.lon, alt: fix.alt, t: fix.t, acc: fix.acc });
    state.lastAccepted = fix;
    if (Number.isFinite(fix.acc)) {
      state.accWindow.push(fix.acc);
      if (state.accWindow.length > 10) state.accWindow.shift();
      const cls = classifyAccuracy(state.accWindow);
      const src = cls ? cls.source : null;
      if (src && src !== state.positionSource) {
        state.positionSource = src;
        if (src === 'external-gnss') {
          toast('Sub-meter accuracy detected - external GNSS or mock location?', '', 5000);
        } else if (src === 'coarse') {
          toast(`Coarse (network-level) position \u00b1${Math.round(cls.median)} m`, 'warn', 5000);
        }
      }
      updatePositionChip();
    }
  }

  if (speedKmh !== null) state.speedKmh = speedKmh;

  updateLiveUI();
  updateMapPosition(fix);

  if (state.markers.length) scheduleDerived();
  else if (!fix.jump && !fix.poor) state.mapTrack?.addLatLng([fix.lat, fix.lon]);

  if (state.fixSeq % 10 === 1) persistSessionProgress();
}

function setFixState(kind, text) {
  state.fixState = kind;
  const pill = $('#fix-pill');
  pill.textContent = text;
  pill.className = 'fix-pill ' + (kind === 'ok' ? 'ok' : kind === 'bad' ? 'bad' : 'waiting');
}

function updateLiveUI() {
  const last = state.lastFix;
  const age = last ? nowForSession() - last.t : Infinity;
  const fresh = last && age <= 3000;
  const speed = fresh && state.speedKmh !== null && Number.isFinite(state.speedKmh)
    ? Math.round(state.speedKmh) : null;
  $('#live-speed').innerHTML = `${speed === null ? '--' : speed}<small>km/h</small>`;
  $('#live-acc').textContent = fresh && last.acc !== null
    ? `\u00b1${Math.round(last.acc)} m`
    : '\u00b1-- m';
  if (last && last.poor) setFixState('bad', 'POOR FIX');
  else if (last && fresh) setFixState('ok', 'FIX OK');
  else if (last) setFixState('bad', 'NO SIGNAL');
  else if (state.geoError === 'denied') setFixState('bad', 'NO PERMISSION');
  else setFixState('waiting', 'SEARCHING');
  updateStatusLine();
}

function updateStatusLine() {
  if (!state.session) return;
  const s = state.session;
  const now = nowForSession();
  const dur = Math.max(0, now - (s.startedAt || now));
  $('#live-time').textContent = fmtClock(dur);
  $('#live-dist').textContent = formatLength(state.distanceM);
  $('#live-markers').textContent = `${state.markers.length} marker${state.markers.length === 1 ? '' : 's'}`;
  updateLastEntry();
}

/** Desktop parity: persistent "last marker + running age" line; after an
 *  undo it falls back to the previous marker automatically. */
function updateLastEntry() {
  const el = $('#last-entry');
  if (!el) return;
  const m = state.markers[state.markers.length - 1];
  if (!m || !isLive()) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  const age = Math.max(0, Math.round((nowForSession() - m.t) / 1000));
  const ageTxt = age < 60 ? `${age}s ago`
    : `${Math.floor(age / 60)}m ${age % 60}s ago`;
  el.textContent = `\u2713 ${m.label}  \u00b7  ${ageTxt}`;
  el.title = `${m.time} local \u00b7 ${m.time_utc} UTC`
    + (m.text ? `  \u00b7  ${m.text}` : '');
  el.classList.remove('hidden');
}

function updateMarkerUI() {
  updateStatusLine();
  $('#markers-sub').textContent = `${state.markers.length} marker(s) in this session`;
  renderMarkerList($('#markers-list'), state.markers,
    { live: true, segmentInfo: liveSegmentInfo() });
}

function liveSegmentInfo() {
  return segmentInfoByMarker(analyzeMismatches(state.track, state.markers));
}

function updatePositionChip() {
  const el = $('#live-src');
  if (!el) return;
  const cls = classifyAccuracy(state.accWindow);
  const src = cls ? cls.source : 'phone-gnss';
  el.textContent = POSITION_LABELS[src];
  el.title = src === 'external-gnss'
    ? 'Sustained sub-meter accuracy: external GNSS receiver or Android mock location'
    : src === 'coarse'
      ? 'Network-level position - no GNSS-quality fix'
      : 'Phone GNSS (typically \u00b15-15 m)';
}

/* ------------------------------------------------------------------- maps */

function addTileLayer(map) {
  if (NO_TILES) return null;
  const layer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  layer.on('tileerror', () => {
    if (state.tileErrorShown) return;
    state.tileErrorShown = true;
    const note = $('#map-note');
    if (note) {
      note.textContent = 'Map tiles unavailable - track still recorded';
      note.classList.remove('hidden');
      setTimeout(() => note.classList.add('hidden'), 5000);
    }
  });
  return layer;
}

function initLiveMap() {
  if (typeof L === 'undefined') {
    toast('Map library failed to load - logging still works', 'warn', 5000);
    return;
  }
  if (state.liveMap) {
    try { state.liveMap.remove(); } catch { /* already gone */ }
    state.liveMap = null;
  }
  state.posMarker = null;
  state.accCircle = null;
  state.mapFitted = false;
  state.markerLayers = new Map();

  const map = L.map('map', { zoomControl: true, attributionControl: true });
  addTileLayer(map);
  state.mapSegments = L.layerGroup().addTo(map);
  state.mapMarkers = L.layerGroup().addTo(map);
  state.mapTrack = L.polyline([], { color: '#0b6bcb', weight: 5, opacity: 0.9 }).addTo(map);
  map.on('dragstart', () => setFollow(false));
  state.liveMap = map;
  setFollow(state.follow);
  setTimeout(() => map.invalidateSize(), 40);
}

function setFollow(on) {
  state.follow = on;
  const btn = $('#btn-follow');
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', String(on));
}

function updateMapPosition(fix) {
  const map = state.liveMap;
  if (!map) return;
  if (!state.posMarker) {
    const icon = L.divIcon({
      className: '',
      html: '<div class="pos-dot pulse"></div>',
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });
    state.posMarker = L.marker([fix.lat, fix.lon], {
      icon, interactive: false, zIndexOffset: 1000,
    }).addTo(map);
    state.accCircle = L.circle([fix.lat, fix.lon], {
      radius: fix.acc || 0, color: '#0b6bcb', weight: 1,
      fillColor: '#0b6bcb', fillOpacity: 0.08, interactive: false,
    }).addTo(map);
  }
  const ll = [fix.lat, fix.lon];
  state.posMarker.setLatLng(ll);
  state.accCircle.setLatLng(ll);
  state.accCircle.setRadius(fix.acc || 0);
  state.accCircle.setStyle({ opacity: fix.acc !== null && fix.acc <= 200 ? 1 : 0 });

  if (state.follow) {
    if (!state.mapFitted) {
      map.setView(ll, 16);
      state.mapFitted = true;
    } else {
      map.panTo(ll, { animate: true, duration: 0.4 });
    }
  }
}

function scheduleDerived() {
  if (state.derivedTimer) return;
  state.derivedTimer = setTimeout(() => {
    state.derivedTimer = 0;
    renderLiveDerived();
  }, 1200);
}

function renderLiveDerived() {
  const map = state.liveMap;
  if (!map) return;
  const track = state.track;
  if (!state.markers.length) {
    state.mapSegments.clearLayers();
    state.mapTrack.setLatLngs(track.map(p => [p.lat, p.lon]));
    return;
  }
  const segments = analyzeMismatches(track, state.markers);
  state.mapSegments.clearLayers();
  state.mapTrack.setLatLngs([]);

  const addLine = (coords, color, weight) => {
    if (coords.length < 2) return;
    L.polyline(coords, { color, weight, opacity: 0.9 }).addTo(state.mapSegments);
  };

  let cur = 0;
  for (const s of [...segments].sort((a, b) => a.i0 - b.i0)) {
    if (s.i0 > cur) addLine(track.slice(cur, s.i0 + 1).map(p => [p.lat, p.lon]), '#0b6bcb', 5);
    cur = Math.max(cur, s.i1);
  }
  if (cur < track.length - 1) {
    addLine(track.slice(cur).map(p => [p.lat, p.lon]), '#0b6bcb', 5);
  }
  for (const s of segments) {
    const coords = track.slice(s.i0, Math.max(s.i1 + 1, s.i0 + 2)).map(p => [p.lat, p.lon]);
    if (coords.length < 2) continue;
    const line = L.polyline(coords, { color: '#d32f2f', weight: 7, opacity: 0.9 });
    line.bindTooltip(s.closed
      ? `Mismatch \u2264 ${formatLength(s.length_m)}`
      : `Miss \u2265 ${formatLength(s.length_m)}`, { sticky: true });
    line.addTo(state.mapSegments);
  }
}

function addMarkerToLiveMap(marker) {
  if (!state.liveMap) return;
  const layer = L.circleMarker([marker.lat, marker.lon], {
    radius: 7, color: '#ffffff', weight: 2,
    fillColor: markerColor(marker), fillOpacity: 1,
  });
  layer.bindPopup(markerPopupEl(marker));
  layer.addTo(state.mapMarkers);
  state.markerLayers.set(marker.id, layer);
}

function markerPopupEl(marker) {
  const root = div('popup');
  const title = document.createElement('b');
  title.textContent = marker.label;
  root.appendChild(title);
  const rows = [
    `${marker.time} local \u00b7 ${marker.time_utc} UTC`,
    `Sign: ${marker.sign || 'none'}   ADAS: ${adasText(marker.adas)}`,
  ];
  if (marker.acc !== null && marker.acc !== undefined) rows.push(`Accuracy: \u00b1${Math.round(marker.acc)} m`);
  if (marker.speed_kmh !== null && marker.speed_kmh !== undefined) rows.push(`Speed: ${marker.speed_kmh.toFixed(1)} km/h`);
  if (marker.text) rows.push(`\u201c${marker.text}\u201d`);
  const verdict = verdictOf(marker);
  if (marker.verdictOverride) {
    rows.push(`Verdict: ${verdict} (manual override)`);
  }
  rows.push(verdict === 'match' ? 'Verdict: match'
    : verdict === 'mismatch' ? 'Verdict: mismatch' : 'Verdict: not scored');
  for (const line of rows) root.appendChild(div('row', line));
  if (verdict === 'mismatch') root.lastChild.classList.add('mismatch');
  return root;
}

/* -------------------------------------------------------------- live list */

function renderMarkerList(root, markers,
  { live = false, segmentInfo = null, filter = 'all' } = {}) {
  root.replaceChildren();
  const rows0 = filter === 'mismatch'
    ? markers.filter(m => verdictOf(m) === 'mismatch')
    : markers;
  if (!rows0.length) {
    root.appendChild(div('session-empty',
      markers.length && filter === 'mismatch'
        ? 'No mismatch markers in this session.' : 'No markers yet.'));
    return;
  }
  const rows = live ? [...rows0].reverse() : rows0;
  for (const m of rows) {
    const row = div('marker-row');
    const dot = div('dot');
    dot.style.background = markerColor(m);
    const body = div('body');
    body.appendChild(div('label', m.label));
    const meta = [m.time.slice(11), m.time_utc.slice(11) + ' UTC', m.sign || 'no sign'];
    if (m.adas !== null && m.adas !== undefined) meta.push('ADAS ' + adasText(m.adas));
    if (m.acc !== null && m.acc !== undefined) meta.push(`\u00b1${Math.round(m.acc)} m`);
    if (m.speed_kmh !== null && m.speed_kmh !== undefined) meta.push(`${Math.round(m.speed_kmh)} km/h`);
    const segTagTxt = segmentTag(segmentInfo ? segmentInfo.get(m.id) : null);
    if (segTagTxt) meta.push(segTagTxt);
    body.appendChild(div('meta', meta.join('  \u00b7  ')));
    if (m.text) body.appendChild(div('remark', m.text));
    const verdict = verdictOf(m);
    const badge = div('verdict ' + (verdict || 'na'),
      (verdict === 'match' ? 'match' : verdict === 'mismatch' ? 'mismatch' : '\u2014')
      + (m.verdictOverride ? ' *' : ''));
    if (m.verdictOverride) badge.title = 'manual override';
    const side = div('row-side');
    side.appendChild(badge);
    if (!live) {
      const edit = document.createElement('button');
      edit.className = 'row-edit';
      edit.textContent = '\u270e';
      edit.title = 'Edit marker (sign, ADAS, remark, verdict)';
      edit.setAttribute('aria-label', 'Edit ' + m.label);
      edit.addEventListener('click', ev => {
        ev.stopPropagation();
        openMarkerEdit(m);
      });
      side.appendChild(edit);
    }
    row.append(dot, body, side);
    if (!live) {
      row.classList.add('clickable');
      row.addEventListener('click', () => focusReviewMarker(m));
    }
    root.appendChild(row);
  }
}

/* ------------------------------------------------------------ marker edit */

/**
 * Edits are appended to the raw event log as `edit` events - the original
 * capture is never rewritten - so they survive reload/crash and flow into
 * every export through the standard replay.
 */
async function appendSessionEvent(sessionId, ev) {
  if (state.session && state.session.id === sessionId) {
    return appendEvent(ev);
  }
  const events = await store.getEvents(sessionId);
  const seq = (events.length ? events[events.length - 1].seq : 0) + 1;
  const rec = { ...ev, t: ev.t !== undefined ? ev.t : Date.now(), sessionId, seq };
  try {
    await store.appendEvent(rec);
  } catch (err) {
    storageError(err);
    return null;
  }
  return rec;
}

async function appendEditEvent(sessionId, markerId, patch) {
  const rec = await appendSessionEvent(sessionId, { type: 'edit', markerId, patch });
  return !!rec;
}

/** Targeted, irreversible delete: recorded as an undo event with the
 *  marker id (replay removes exactly this marker everywhere). */
async function deleteMarker(m) {
  if (!m) return;
  const sessionId = state.review ? state.review.session.id
    : (state.session ? state.session.id : null);
  if (!sessionId) return;
  const rec = await appendSessionEvent(sessionId, { type: 'undo', markerId: m.id });
  if (!rec) return;
  if (state.session && state.session.id === sessionId) {
    const i = state.markers.findIndex(x => x.id === m.id);
    if (i >= 0) state.markers.splice(i, 1);
    const layer = state.markerLayers.get(m.id);
    if (layer) {
      state.mapMarkers.removeLayer(layer);
      state.markerLayers.delete(m.id);
    }
    updateMarkerUI();
    scheduleDerived();
    persistSessionProgress();
  }
  closeAllSheets();
  state.editTarget = null;
  toast('Marker deleted - the raw event log keeps the deletion');
  const reviewSession = state.review ? state.review.session : null;
  if (reviewSession) await openReview(reviewSession);
}

function syncEditSignSel() {
  for (const btn of document.querySelectorAll('#edit-sign-groups .sign-btn')) {
    btn.classList.toggle('sel', btn.dataset.sign === (state.editSign || ''));
  }
}

function syncEditAdasUi() {
  const v = state.editAdasVal;
  const input = $('#edit-adas-value');
  input.value = Number.isFinite(v) ? String(v) : '';
  for (const id of ['none', 'unlimited', 'skip']) {
    $('#edit-adas-' + id).classList.toggle('on',
      v === (id === 'skip' ? null : id));
  }
}

function syncEditVerdictUi() {
  $('#edit-verdict-auto').classList.toggle('on', !state.editVerdict);
  $('#edit-verdict-match').classList.toggle('on', state.editVerdict === 'match');
  $('#edit-verdict-mismatch').classList.toggle('on', state.editVerdict === 'mismatch');
}

function openMarkerEdit(m) {
  if (!m) return;
  state.editTarget = m;
  state.editSign = m.sign || '';
  state.editAdasVal = m.adas === undefined ? null : m.adas;
  state.editVerdict = m.verdictOverride || null;
  $('#edit-capture').textContent =
    `${m.label}  \u00b7  ${m.time} local  \u00b7  ${m.time_utc} UTC`;
  $('#edit-remark').value = m.text || '';
  renderSignGroups($('#edit-sign-groups'));
  renderAdasPresetsInto($('#edit-adas-presets'));
  syncEditSignSel();
  syncEditAdasUi();
  syncEditVerdictUi();
  showSheet(sheetById('sheet-edit'));
}

async function saveMarkerEdit() {
  const m = state.editTarget;
  if (!m) {
    closeAllSheets();
    return;
  }
  let adas = state.editAdasVal;
  if (typeof adas === 'string' && adas !== 'none' && adas !== 'unlimited') {
    const v = parseInt(adas.trim(), 10);
    if (!Number.isFinite(v) || v < 1 || v > 999) {
      toast('Invalid ADAS value', 'warn');
      return;
    }
    adas = v;
  }
  const patch = {};
  if ((state.editSign || '') !== (m.sign || '')) patch.sign = state.editSign;
  if (adas !== m.adas) patch.adas = adas;
  const text = $('#edit-remark').value.trim();
  if (text !== (m.text || '')) patch.text = text;
  if ((state.editVerdict || null) !== (m.verdictOverride || null)) {
    patch.verdictOverride = state.editVerdict || null;
  }
  if (!Object.keys(patch).length) {
    toast('No changes');
    closeAllSheets();
    return;
  }
  const sessionId = state.review ? state.review.session.id
    : (state.session ? state.session.id : null);
  if (!sessionId) return;
  const ok = await appendEditEvent(sessionId, m.id, patch);
  if (!ok) return;
  if (state.session && state.session.id === sessionId) {
    const live = state.markers.find(x => x.id === m.id);
    if (live) {
      applyMarkerEdit(live, patch);
      const layer = state.markerLayers.get(m.id);
      if (layer) {
        state.mapMarkers.removeLayer(layer);
        state.markerLayers.delete(m.id);
      }
      addMarkerToLiveMap(live);
      scheduleDerived();
    }
  }
  closeAllSheets();
  state.editTarget = null;
  toast('\u2713 Marker updated');
  const reviewSession = state.review ? state.review.session : null;
  if (reviewSession) await openReview(reviewSession);   // stats/exports rebuilt
}

/* ------------------------------------------------------------ session lock */

let releaseSessionLock = null;

/**
 * Hold a Web Lock while a session is recording so a second tab cannot append
 * to the same session (which would collide fix/event sequence numbers).
 * Fail-open when the API is unavailable.
 */
async function acquireSessionLock() {
  if (!navigator.locks?.request) return true;
  if (releaseSessionLock) return true;
  return new Promise(resolve => {
    navigator.locks.request('gps-sign-logger-active', { ifAvailable: true }, lock => {
      if (!lock) {
        resolve(false);
        return undefined;
      }
      resolve(true);
      return new Promise(release => {
        releaseSessionLock = () => {
          releaseSessionLock = null;
          release();
        };
      });
    }).catch(() => resolve(true));
  });
}

function dropSessionLock() {
  if (releaseSessionLock) releaseSessionLock();
}

/* ------------------------------------------------------------ session I/O */

async function appendEvent(ev) {
  if (!state.session) return null;
  const rec = {
    ...ev,
    sessionId: state.session.id,
    seq: state.eventSeq++,
    t: ev.t !== undefined ? ev.t : Date.now(),
  };
  state.events.push(rec);
  try {
    await store.appendEvent(rec);
  } catch (err) {
    storageError(err);
  }
  return rec;
}

function sessionSnapshot() {
  return {
    ...state.session,
    fixCount: state.fixes.length,
    markerCount: state.markers.length,
    distanceM: state.distanceM,
    positionSource: state.positionSource,
    lastFixAt: state.lastFix?.t ?? null,
    lastLat: state.lastFix?.lat ?? null,
    lastLon: state.lastFix?.lon ?? null,
  };
}

function persistSessionProgress() {
  if (!state.session) return;
  store.putSession(sessionSnapshot()).catch(storageError);
}

async function startSession({ demo = false } = {}) {
  if (state.session) return;
  if (!(await acquireSessionLock())) {
    toast('Another tab is already logging a session. Close it before starting.', 'warn', 6000);
    return;
  }
  const nameInput = $('#session-name');
  let name = nameInput.value.trim() || sessionNameFor();
  if (demo && !/demo/i.test(name)) name += ' (demo)';

  const now = Date.now();
  const session = {
    id: uid(), name, createdAt: now, startedAt: now, endedAt: null,
    status: 'active', demo, source: 'mobile-gnss',
    fixCount: 0, markerCount: 0, distanceM: 0,
  };

  state.session = session;
  state.fixes = [];
  state.events = [];
  state.markers = [];
  state.track = [];
  state.fixSeq = 1;
  state.eventSeq = 1;
  state.distanceM = 0;
  state.watchId = null;
  state.geoError = null;
  state.lastFix = null;
  state.lastAccepted = null;
  state.speedKmh = null;
  state.derivedSpeeds = [];
  state.captureFix = null;
  state.pendingSign = null;
  state.keyBuffer = '';
  state.demoIndex = 0;
  state.accWindow = [];
  state.positionSource = null;
  state.follow = true;
  state.mapFitted = false;
  state.tileErrorShown = false;

  try {
    await store.putSession(session);
  } catch (err) {
    storageError(err);
  }
  await appendEvent({ type: 'session_start', t: now });

  showScreen('live');
  initLiveMap();
  $('#live-speed').innerHTML = '--<small>km/h</small>';
  $('#live-acc').textContent = '\u00b1-- m';
  setFixState('waiting', demo ? 'DEMO' : 'SEARCHING');
  updateStatusLine();
  updatePositionChip();
  requestWakeLock();
  if (state.mediaKeepAlive) {
    const kept = await keepAlive.start();
    if (!kept) {
      toast('Keep-awake audio was blocked - the screen may lock. '
        + 'Keep the app open and the screen on.', 'warn', 6000);
    }
  }
  addBeforeUnload();

  if (demo) startDemo();
  else startGeo();

  toast(demo ? 'Demo drive started' : 'Logging started - waiting for GPS fix');
}

async function resumeSession(session) {
  if (!(await acquireSessionLock())) {
    toast('Another tab is already logging a session. Close it before resuming.', 'warn', 6000);
    return;
  }
  closeAllSheets();
  const [fixes, events] = await Promise.all([
    store.getFixes(session.id), store.getEvents(session.id),
  ]);
  const markers = replayMarkers(events);
  const track = deriveTrack(fixes);

  state.session = { ...session, status: 'active' };
  state.fixes = fixes;
  state.events = events;
  state.markers = markers;
  state.track = track;
  state.fixSeq = (fixes.length ? fixes[fixes.length - 1].seq : 0) + 1;
  state.eventSeq = (events.length ? events[events.length - 1].seq : 0) + 1;
  state.distanceM = computeStats(track, markers, fixes.length).distanceM;
  state.lastFix = fixes.length ? fixes[fixes.length - 1] : null;
  state.lastAccepted = [...fixes].reverse().find(f => !f.jump && !f.poor) || null;
  state.speedKmh = state.lastAccepted?.speed != null ? state.lastAccepted.speed * 3.6 : null;
  state.derivedSpeeds = [];
  state.captureFix = null;
  state.pendingSign = null;
  state.follow = true;
  state.mapFitted = false;
  state.tileErrorShown = false;
  state.markerLayers = new Map();
  clearTimeout(state.derivedTimer);
  state.derivedTimer = 0;

  showScreen('live');
  initLiveMap();
  state.mapTrack.setLatLngs(track.map(p => [p.lat, p.lon]));
  for (const m of markers) addMarkerToLiveMap(m);
  state.accWindow = track.slice(-10).map(p => p.acc).filter(Number.isFinite);
  state.positionSource = classifyAccuracy(state.accWindow)?.source || null;
  updatePositionChip();
  if (state.lastFix) updateMapPosition(state.lastFix);
  renderLiveDerived();
  updateLiveUI();
  updateMarkerUI();
  requestWakeLock();
  if (state.mediaKeepAlive) keepAlive.start();
  addBeforeUnload();
  if (session.demo) {
    // Continue the simulated drive where the interrupted session left off.
    state.demoRoute = buildDemoRoute(session.startedAt);
    state.demoIndex = Math.min(fixes.length, state.demoRoute.length);
    setFixState('waiting', 'DEMO');
    state.demoTimer = setInterval(demoTick, 200);
  } else {
    startGeo();
  }
  toast('Session resumed');
}

function requestStop() {
  if (!isLive()) return;
  const dur = Math.max(0, nowForSession() - state.session.startedAt);
  showConfirm({
    title: 'Stop logging?',
    body: `${fmtClock(dur)}  \u00b7  ${formatLength(state.distanceM)}  \u00b7  `
      + `${state.markers.length} marker(s)`,
    yes: 'Stop and review',
    danger: false,
    onYes: () => finalizeStop(false),
  });
}

async function finalizeStop(auto) {
  if (!state.session) return;
  stopGeo();
  stopDemo();
  keepAlive.stop();
  releaseWakeLock();
  removeBeforeUnload();

  const session = state.session;
  session.status = 'ended';
  session.endedAt = session.demo && state.lastFix ? state.lastFix.t : Date.now();
  session.fixCount = state.fixes.length;
  session.markerCount = state.markers.length;
  session.distanceM = state.distanceM;
  session.positionSource = state.positionSource;

  await appendEvent({ type: 'session_end', t: session.endedAt });
  try {
    await store.putSession({ ...session });
  } catch (err) {
    storageError(err);
  }
  dropSessionLock();

  const data = {
    session: { ...session },
    fixes: [...state.fixes],
    events: [...state.events],
    markers: [...state.markers],
    track: [...state.track],
  };
  data.stats = computeStats(data.track, data.markers, data.fixes.length);

  state.session = null;
  state.fixes = [];
  state.events = [];
  state.markers = [];
  state.track = [];
  state.lastFix = null;
  state.lastAccepted = null;
  state.speedKmh = null;
  state.captureFix = null;
  state.pendingSign = null;

  showReviewData(data);
  renderHomeSessions();
  if (!auto) toast('Session saved - review and export below');
}

/* ------------------------------------------------------------------ demo */

function buildDemoRoute(startT) {
  const center = { lat: 48.7758, lon: 9.1829 };
  const n = 240;
  const R = 0.006;
  const points = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    points.push({
      t: startT + i * 1000,
      lat: +(center.lat + Math.sin(a) * R).toFixed(6),
      lon: +(center.lon + Math.cos(a) * R * 0.62).toFixed(6),
      acc: 6 + (i % 4),
      alt: 320,
      speed: 12.5,
      heading: (a * 180 / Math.PI + 90) % 360,
    });
  }
  return points;
}

const DEMO_MARKERS = new Map([
  [8, { sign: 'Z274-50', adas: 50 }],
  [16, { sign: 'Z274-30', adas: 50 }],
  [40, { sign: 'Z278-30', adas: 'none' }],
  [70, { sign: 'Z274-70', adas: 'none' }],
  [130, { sign: 'Z278-70', adas: 'none' }],
  [150, { sign: 'Z274-100', adas: 100 }],
  [170, { sign: 'Z274-120', adas: 'none' }],
  [210, { sign: 'Z278-120', adas: 'none' }],
  [225, { sign: '', adas: 30 }],
  [232, { sign: '', adas: 'none' }],
  [236, { sign: 'Z274-80', adas: 'none' }],
]);
const DEMO_REMARK_INDEX = 100;

function startDemo() {
  const startT = Date.now();
  state.session.startedAt = startT;
  state.demoRoute = buildDemoRoute(startT);
  state.demoIndex = 0;
  setFixState('waiting', 'DEMO');
  state.demoTimer = setInterval(demoTick, 200);
  toast('Simulated drive: ~48 s, mismatching markers included', '', 4000);
}

function demoRuleAt(index) {
  return DEMO_MARKERS.get(index) || null;
}

function demoMarkerDef(sign) {
  if (sign === '') return { sign: '', label: 'No sign', category: 'no_sign' };
  return SIGN_INDEX.get(sign) || null;
}

function demoTick() {
  if (!state.session) { stopDemo(); return; }
  const route = state.demoRoute;
  if (!route || state.demoIndex >= route.length) {
    stopDemo();
    setTimeout(() => { if (state.session?.demo) finalizeStop(true); }, 1300);
    return;
  }
  const p = route[state.demoIndex];
  const fix = {
    sessionId: state.session.id,
    seq: state.fixSeq++,
    t: p.t, lat: p.lat, lon: p.lon, acc: p.acc, alt: p.alt,
    speed: p.speed, heading: p.heading,
  };
  acceptFix(fix);
  const rule = demoRuleAt(state.demoIndex);
  if (rule) {
    const def = demoMarkerDef(rule.sign);
    if (def) {
      commitMarker(createMarker(fix, def, rule.adas, '')).catch(storageError);
    }
  }
  if (state.demoIndex === DEMO_REMARK_INDEX) {
    commitMarker(createMarker(fix,
      { sign: '', label: 'Remark', category: 'remark' }, null,
      'Demo note: sign gantry, dashboard check')).catch(storageError);
  }
  state.demoIndex++;
}

function stopDemo() {
  if (state.demoTimer) {
    clearInterval(state.demoTimer);
    state.demoTimer = null;
  }
}

/* ------------------------------------------------------------- home / list */

async function renderHomeSessions() {
  const root = $('#session-list');
  let sessions;
  try {
    sessions = await store.listSessions();
  } catch (err) {
    root.replaceChildren(div('session-empty', 'Storage unavailable: ' + err.message));
    return;
  }
  root.replaceChildren();
  if (!sessions.length) {
    root.appendChild(div('session-empty',
      'No sessions yet. Start logging, or open a demo drive to see the workflow.'));
    return;
  }
  for (const session of sessions) {
    const item = div('session-item');

    const grow = div('grow');
    const name = div('name', session.name);
    if (session.status === 'active') {
      const tag = document.createElement('span');
      tag.className = 'tag active';
      tag.textContent = 'active';
      name.appendChild(tag);
    }
    if (session.demo) {
      const tag = document.createElement('span');
      tag.className = 'tag demo';
      tag.textContent = 'demo';
      name.appendChild(tag);
    }
    const meta = [
      fmtDate(session.createdAt || session.startedAt || Date.now()),
      formatLength(session.distanceM || 0),
      `${session.markerCount || 0} marker(s)`,
    ];
    grow.append(name, div('meta', meta.join('  \u00b7  ')));

    const actions = div('actions');
    const open = document.createElement('button');
    open.className = 'btn small';
    open.textContent = 'Open';
    open.addEventListener('click', ev => {
      ev.stopPropagation();
      openReview(session);
    });
    const ren = document.createElement('button');
    ren.className = 'btn small ghost';
    ren.textContent = '\u270e';
    ren.title = 'Rename session';
    ren.setAttribute('aria-label', `Rename ${session.name}`);
    ren.addEventListener('click', ev => {
      ev.stopPropagation();
      openRename(session);
    });
    const del = document.createElement('button');
    del.className = 'btn small ghost';
    del.textContent = 'Delete';
    del.addEventListener('click', ev => {
      ev.stopPropagation();
      confirmDelete(session);
    });
    actions.append(open, ren, del);
    item.append(grow, actions);
    item.addEventListener('click', () => openReview(session));
    root.appendChild(item);
  }
}

function openRename(session) {
  if (!session) return;
  state.renameTarget = session;
  $('#rename-input').value = session.name || '';
  showSheet(sheetById('sheet-rename'));
  if (window.matchMedia('(pointer: fine)').matches) {
    setTimeout(() => {
      const input = $('#rename-input');
      input.focus();
      input.select();
    }, 260);
  }
}

async function saveRename() {
  const target = state.renameTarget;
  if (!target) {
    closeAllSheets();
    return;
  }
  const name = $('#rename-input').value.trim();
  if (!name) {
    toast('Name is empty', 'warn');
    return;
  }
  if (name.length > 80) {
    toast('Name too long (max 80 characters)', 'warn');
    return;
  }
  let stored = target;
  try {
    stored = (await store.getSession(target.id)) || target;
    await store.putSession({ ...stored, name });
  } catch (err) {
    storageError(err);
    return;
  }
  if (state.session?.id === target.id) state.session.name = name;
  if (state.review?.session.id === target.id) {
    state.review.session.name = name;
    $('#review-title').textContent = name;
    $('#export-hint').textContent =
      `${filesPreview(name).join('  \u00b7  ')} are generated in the browser `
      + 'from the raw fix/event layer. ZIP all packs them into one archive.';
  }
  state.renameTarget = null;
  closeAllSheets();
  renderHomeSessions();
  toast('Renamed to ' + name);
}

function confirmDelete(session) {
  showConfirm({
    title: 'Delete session?',
    body: `"${session.name}" and all of its fixes, events and markers will be removed from this browser. Export first if you need it.`,
    yes: 'Delete session',
    onYes: async () => {
      // Deleting the session that is recording right now would otherwise
      // leave a zombie that resurrects itself on the next progress write.
      if (state.session?.id === session.id) discardActiveSession();
      await store.deleteSession(session.id);
      if (state.review?.session.id === session.id) {
        state.review = null;
        showScreen('home');
      }
      renderHomeSessions();
      toast('Session deleted');
    },
  });
}

/** Tear down an in-memory recording without writing an end record. */
function discardActiveSession() {
  if (!state.session) return;
  stopGeo();
  stopDemo();
  keepAlive.stop();
  releaseWakeLock();
  removeBeforeUnload();
  dropSessionLock();
  state.session = null;
  state.fixes = [];
  state.events = [];
  state.markers = [];
  state.track = [];
  state.lastFix = null;
  state.lastAccepted = null;
  state.speedKmh = null;
  state.captureFix = null;
  state.pendingSign = null;
}

/* ----------------------------------------------------------------- review */

function showReviewData(data) {
  state.review = data;
  state.reviewFilter = 'all';
  showScreen('review');
  renderReview();
}

async function openReview(session) {
  if (state.session && state.session.id === session.id) {
    const data = {
      session: { ...state.session },
      fixes: [...state.fixes], events: [...state.events],
      markers: [...state.markers], track: [...state.track],
    };
    data.stats = computeStats(data.track, data.markers, data.fixes.length);
    showReviewData(data);
    return;
  }
  let fixes, events;
  try {
    [fixes, events] = await Promise.all([
      store.getFixes(session.id), store.getEvents(session.id),
    ]);
  } catch (err) {
    toast('Could not load session: ' + err.message, 'warn', 5000);
    return;
  }
  const markers = replayMarkers(events);
  const track = deriveTrack(fixes);
  const data = {
    session, fixes, events, markers, track,
    stats: computeStats(track, markers, fixes.length),
  };
  showReviewData(data);
}

function renderReview() {
  const data = state.review;
  if (!data) return;
  const { session, markers, stats, fixes } = data;
  const startedAt = session.startedAt || fixes[0]?.t || Date.now();
  const endedAt = session.endedAt || fixes[fixes.length - 1]?.t || Date.now();
  const dur = Math.max(0, endedAt - startedAt);

  $('#review-title').textContent = session.name;
  $('#review-sub').textContent =
    `${fmtLocal(startedAt)} \u2013 ${fmtLocal(endedAt)}  \u00b7  ${fmtClock(dur)}  \u00b7  `
    + `mobile GNSS${session.demo ? '  \u00b7  demo' : ''}`;

  const statsRoot = $('#review-stats');
  statsRoot.replaceChildren();
  const cards = [
    ['Duration', fmtClock(dur)],
    ['Distance', formatLength(stats.distanceM)],
    ['Fixes', String(fixes.length)],
    ['Accuracy', stats.medianAcc !== null ? `\u00b1${Math.round(stats.medianAcc)} m` : '\u2014'],
    ['Position', stats.position
      ? (POSITION_LABELS[stats.position.source] || stats.position.source) : '\u2014'],
    ['Markers', String(markers.length)],
    ['Reports scored', String(stats.matched + stats.mismatched)],
    ['Mismatched', stats.matched + stats.mismatched
      ? `${stats.mismatched} <small>(${(100 * stats.mismatched / (stats.matched + stats.mismatched)).toFixed(1)}%)</small>`
      : '0'],
    ['Mismatch seg.', `${stats.segments.length}<small> / ${formatLength(stats.totalMismatchM)}</small>`],
  ];
  for (const [k, v] of cards) {
    const clickable = k === 'Mismatched';
    const card = document.createElement(clickable ? 'button' : 'div');
    if (clickable) card.type = 'button';
    card.className = 'stat' + (clickable ? ' stat-btn' : '');
    if (clickable) {
      card.id = 'stat-mismatched';
      card.title = 'Click to show only mismatch markers';
      card.setAttribute('aria-pressed', 'false');
    }
    card.appendChild(div('k', k));
    const value = div('v');
    value.innerHTML = v;
    card.appendChild(value);
    statsRoot.appendChild(card);
  }
  data.segmentInfo = segmentInfoByMarker(stats.segments);
  renderReviewList();

  $('#btn-review-resume').classList.toggle('hidden', session.status !== 'active');

  const note = $('#review-note');
  if (session.source === 'desktop-import (events only)') {
    note.innerHTML = '<b>Route not included.</b> This desktop session was '
      + 'imported from its events file alone, so only the markers are here. '
      + 'Re-import and select the raw <b>NMEA .txt log</b> together with the '
      + '<b>_events.jsonl</b> to rebuild the driven route, distances and '
      + 'mismatch segments.';
    note.classList.remove('hidden');
  } else {
    note.classList.add('hidden');
    note.textContent = '';
  }

  renderReviewMap();
  $('#export-hint').textContent =
    `${filesPreview(session.name).join('  \u00b7  ')} are generated in the browser `
    + 'from the raw fix/event layer. ZIP all packs them into one archive.';
}

function renderReviewList() {
  const data = state.review;
  if (!data) return;
  const { markers, segmentInfo } = data;
  const filtered = state.reviewFilter === 'mismatch';
  renderMarkerList($('#review-markers'), markers,
    { segmentInfo, filter: state.reviewFilter });
  const mismatchCount = markers.filter(m => verdictOf(m) === 'mismatch').length;
  $('#review-marker-count').textContent = filtered
    ? `showing ${mismatchCount} of ${markers.length} marker(s)`
    : `${markers.length} marker(s)`;
  const fbtn = $('#review-filter-btn');
  fbtn.textContent = `${mismatchCount} mismatch(es)`;
  fbtn.classList.toggle('active', filtered);
  fbtn.setAttribute('aria-pressed', String(filtered));
  const card = $('#stat-mismatched');
  if (card) {
    card.classList.toggle('active', filtered);
    card.setAttribute('aria-pressed', String(filtered));
  }
}

function setReviewFilter(on) {
  state.reviewFilter = on ? 'mismatch' : 'all';
  renderReviewList();
}

function filesPreview(name) {
  return [`${name}.kml`, `${name}_markers.csv`, `${name}_summary.txt`,
    `${name}_dashboard.html`, `${name}_raw.jsonl`];
}

function renderReviewMap() {
  if (typeof L === 'undefined') return;
  if (state.reviewMap) {
    try { state.reviewMap.remove(); } catch { /* ignore */ }
    state.reviewMap = null;
  }
  state.reviewLayers = new Map();
  const { track, markers, stats } = state.review;
  const map = L.map('review-map', { zoomControl: true, attributionControl: true });
  addTileLayer(map);

  if (track.length) {
    L.polyline(track.map(p => [p.lat, p.lon]),
      { color: '#0b6bcb', weight: 4, opacity: 0.9 }).addTo(map);
  }
  for (const s of stats.segments) {
    const coords = track.slice(s.i0, Math.max(s.i1 + 1, s.i0 + 2)).map(p => [p.lat, p.lon]);
    if (coords.length < 2) continue;
    L.polyline(coords, { color: '#d32f2f', weight: 6, opacity: 0.9 })
      .bindTooltip(s.closed
        ? `Mismatch \u2264 ${formatLength(s.length_m)}`
        : `Miss \u2265 ${formatLength(s.length_m)}`, { sticky: true })
      .addTo(map);
  }
  for (const m of markers) {
    const layer = L.circleMarker([m.lat, m.lon], {
      radius: 7, color: '#ffffff', weight: 2,
      fillColor: markerColor(m), fillOpacity: 1,
    });
    layer.bindPopup(markerPopupEl(m));
    layer.addTo(map);
    state.reviewLayers.set(m.id, layer);
  }
  const all = track.map(p => [p.lat, p.lon]).concat(markers.map(m => [m.lat, m.lon]));
  if (all.length) map.fitBounds(all, { padding: [26, 26], maxZoom: 17 });
  state.reviewMap = map;
  setTimeout(() => map.invalidateSize(), 60);
}

function focusReviewMarker(marker) {
  const map = state.reviewMap;
  const layer = state.reviewLayers.get(marker.id);
  if (!map || !layer) return;
  map.setView([marker.lat, marker.lon], Math.max(map.getZoom(), 16));
  layer.openPopup();
}

/* ---------------------------------------------------------------- exports */

function exportBaseName() {
  return (state.review?.session.name || 'gps_session')
    .replace(/[\\/:*?"<>|]+/g, '_');
}

function reviewSummaryText() {
  const { session, fixes, markers, track, stats } = state.review;
  return buildSummary({
    sessionName: session.name,
    connInfo: 'Mobile GNSS (Geolocation API)' + (session.demo ? ' - demo' : ''),
    startedAt: session.startedAt, endedAt: session.endedAt,
    rawFixCount: fixes.length, track, markers, stats,
  });
}

async function makeExport(kind) {
  const base = exportBaseName();
  const { session, fixes, events, markers, track, stats } = state.review;
  switch (kind) {
    case 'kml':
      return [{ name: `${base}.kml`, text: buildKml(track, markers, session.name),
        mime: 'application/vnd.google-earth.kml+xml' }];
    case 'csv':
      return [{ name: `${base}_markers.csv`, text: buildMarkersCsv(markers),
        mime: 'text/csv;charset=utf-8' }];
    case 'summary':
      return [{ name: `${base}_summary.txt`, text: reviewSummaryText(),
        mime: 'text/plain;charset=utf-8' }];
    case 'raw':
      return [{ name: `${base}_raw.jsonl`, text: buildRawJsonl(session, fixes, events),
        mime: 'application/x-ndjson;charset=utf-8' }];
    case 'dashboard':
      return [{
        name: `${base}_dashboard.html`,
        text: await buildDashboardHtml({
          sessionName: session.name, startedAt: session.startedAt,
          endedAt: session.endedAt, track, markers, stats,
          connInfo: 'Mobile GNSS (Geolocation API)' + (session.demo ? ' - demo' : ''),
        }),
        mime: 'text/html;charset=utf-8',
      }];
    case 'all': {
      const files = [];
      files.push(...await makeExport('kml'));
      files.push(...await makeExport('csv'));
      files.push(...await makeExport('summary'));
      files.push(...await makeExport('dashboard'));
      files.push(...await makeExport('raw'));
      const enc = new TextEncoder();
      const blob = await makeZip(files.map(f => ({ name: f.name, data: enc.encode(f.text) })));
      return [{ name: `${base}_exports.zip`, blob, mime: 'application/zip' }];
    }
    default:
      return [];
  }
}

async function downloadFile(file) {
  const blob = file.blob || new Blob([file.text], { type: file.mime });
  try {
    if (navigator.canShare && navigator.canShare({
      files: [new File([blob], file.name, { type: file.mime })],
    })) {
      await navigator.share({
        files: [new File([blob], file.name, { type: file.mime })],
        title: file.name,
      });
      return 'shared';
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return 'cancelled';
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return 'downloaded';
}

/** Mark the export grid busy: spinner on the clicked button, others dimmed. */
function setExportBusy(kind, busy) {
  const grid = $('.export-grid');
  if (!grid) return;
  const btn = grid.querySelector(`[data-export="${kind}"]`);
  for (const b of grid.querySelectorAll('[data-export]')) b.disabled = busy;
  if (!btn) return;
  if (busy) {
    btn.dataset.origHtml = btn.innerHTML;
    btn.classList.add('busy');
    const label = kind === 'all' ? 'Zipping'
      : kind === 'dashboard' ? 'Building' : 'Exporting';
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${label}…</span>`;
  } else {
    btn.classList.remove('busy');
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }
}

async function runExport(kind) {
  if (!state.review) return;
  setExportBusy(kind, true);
  try {
    // yield once so the spinner paints before the synchronous export work
    await new Promise(r => setTimeout(r, 30));
    await runExportInner(kind);
  } finally {
    setExportBusy(kind, false);
  }
}

async function runExportInner(kind) {
  let files;
  try {
    files = await makeExport(kind);
  } catch (err) {
    console.error(err);
    toast('Export failed: ' + err.message, 'warn', 5000);
    return;
  }
  if (!files.length) return;

  const toFile = f => new File([f.blob ?? f.text], f.name, { type: f.mime });

  if (kind === 'all') {
    // single zip: share it on phones, download it everywhere else
    try {
      const fileObjs = files.map(toFile);
      if (navigator.canShare && navigator.canShare({ files: fileObjs })) {
        await navigator.share({ files: fileObjs, title: exportBaseName() });
        toast('Shared ' + files[0].name);
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
    const how = await downloadFile(files[0]);
    if (how) toast(how === 'shared' ? 'Shared ' + files[0].name : 'Saved ' + files[0].name);
    return;
  }

  let shared = 0, downloaded = 0;
  for (const file of files) {
    const how = await downloadFile(file);
    if (how === 'shared') shared++;
    else if (how === 'downloaded') downloaded++;
    if (files.length > 1) await new Promise(r => setTimeout(r, 350));
  }
  if (shared || downloaded) {
    const parts = [];
    if (downloaded) parts.push(`${downloaded} download(s)`);
    if (shared) parts.push(`${shared} shared`);
    toast(`Exported: ${parts.join(', ')} files`);
  }
}

/* ---------------------------------------------------------------- import */

async function importRawFile(file) {
  let text;
  try {
    text = await file.text();
  } catch (err) {
    toast('Could not read file: ' + err.message, 'warn');
    return;
  }
  let parsed;
  try {
    parsed = parseRawJsonl(text);
  } catch (err) {
    toast(err.message, 'warn', 5000);
    return;
  }
  let id = parsed.id || uid();
  try {
    if (await store.getSession(id)) id = uid();
  } catch (err) {
    storageError(err);
  }
  const fixes = parsed.fixes.map((f, i) => ({
    ...f, sessionId: id, seq: Number.isFinite(f.seq) ? f.seq : i + 1,
  }));
  const events = parsed.events.map((e, i) => ({
    ...e, sessionId: id, seq: Number.isFinite(e.seq) ? e.seq : i + 1,
  }));
  const markers = replayMarkers(events);
  const track = deriveTrack(fixes);
  const stats = computeStats(track, markers, fixes.length);
  const session = {
    id, name: parsed.name,
    createdAt: parsed.createdAt || fixes[0]?.t || Date.now(),
    startedAt: parsed.startedAt || fixes[0]?.t || Date.now(),
    endedAt: parsed.endedAt || fixes[fixes.length - 1]?.t || Date.now(),
    status: 'ended', demo: !!parsed.demo, source: parsed.source || 'imported',
    positionSource: parsed.positionSource || stats.position?.source || null,
    fixCount: fixes.length, markerCount: markers.length, distanceM: stats.distanceM,
  };
  try {
    await store.putSession(session);
    for (const f of fixes) await store.appendFix(f);
    for (const e of events) await store.appendEvent(e);
  } catch (err) {
    toast('Import failed: ' + err.message, 'warn', 5000);
    return;
  }
  renderHomeSessions();
  showReviewData({ session, fixes, events, markers, track, stats });
  toast('Raw log imported: ' + session.name);
}

/**
 * Import picker entry: accepts web raw JSONL, a desktop *_events.jsonl,
 * or a desktop pair (events + raw .txt log - the .txt rebuilds the track;
 * without it the session imports with markers only and no track).
 * Files are classified by content, not by name.
 */
async function importLoggerFiles(files) {
  const kinds = [];
  for (const file of files) {
    const text = await file.text();
    const head = text.split(/\r?\n/).find(l => l.trim())?.trim() || '';
    let kind = 'unknown';
    if (head.startsWith('{"action"')) kind = 'events';
    else if (head.startsWith('{"type"')) kind = 'web';
    else if (head.startsWith('[')) kind = 'txt';
    else if (head.startsWith('time,time_utc')) kind = 'csv';
    kinds.push({ file, text, kind });
  }
  const events = kinds.find(k => k.kind === 'events');
  const web = kinds.find(k => k.kind === 'web');
  const txt = kinds.find(k => k.kind === 'txt');

  if (web && !events) {
    await importRawFile(web.file);
    return;
  }
  if (events) {
    await importDesktopSession(events, txt);
    return;
  }
  if (txt) {
    toast('That is the raw NMEA log only - select the _events.jsonl too '
      + '(then the .txt rebuilds the track).', 'warn', 6000);
    return;
  }
  toast('Unrecognized file: pick a web raw JSONL or a desktop '
    + '_events.jsonl (with the .txt log for the track).', 'warn', 6000);
}

/** 'YYYY-MM-DD HH:MM:SS' -> epoch ms (local clock by default, like desktop). */
function parseDesktopTime(s, utc = false) {
  if (!s) return null;
  const t = Date.parse(s.replace(' ', 'T') + (utc ? 'Z' : ''));
  return Number.isFinite(t) ? t : null;
}

async function importDesktopSession(eventsFile, rawFile) {
  const actions = parseDesktopEventsJsonl(eventsFile.text);
  if (!actions.some(a => a.kind === 'add')) {
    toast('No reports found in that events file.', 'warn', 5000);
    return;
  }
  let fixes = [];
  let rawStats = null;
  if (rawFile) {
    const parsed = parseNmeaRawLog(rawFile.text);
    fixes = parsed.fixes;
    rawStats = parsed;
  }
  const id = uid();
  const name = eventsFile.file.name
    .replace(/_events\.jsonl$/i, '').replace(/\.jsonl$/i, '');
  const sessionEvents = [];
  let seq = 1;
  let firstT = null;
  let lastT = null;
  for (const a of actions) {
    if (a.kind === 'add') {
      const t = parseDesktopTime(a.time) ?? parseDesktopTime(a.timeUtc, true) ?? 0;
      const isRemark = a.category === 'remark';
      const label = isRemark ? 'Remark'
        : signLabelOf(a.sign)
          + (a.adas !== null && a.adas !== undefined
            ? `  |  ADAS: ${adasText(a.adas)}` : '');
      const marker = {
        id: uid(), category: a.category, sign: a.sign, label,
        text: a.remark || '', lat: a.lat, lon: a.lon, t,
        time: a.time, time_utc: a.timeUtc,
        speed_kmh: Number.isFinite(a.speedKmh) ? a.speedKmh : null,
        acc: null, hdop: a.hdop, sats: a.sats,
        adas: a.adas === undefined ? null : a.adas,
      };
      sessionEvents.push({ type: 'add', marker, t,
        time: a.time, time_utc: a.timeUtc, lat: a.lat, lon: a.lon,
        sign: a.sign, category: a.category, label,
        text: marker.text, adas: marker.adas, sessionId: id, seq: seq++ });
      firstT = firstT ?? t;
      lastT = t;
    } else if (a.kind === 'undo') {
      sessionEvents.push({ type: 'undo', t: Date.now(), sessionId: id, seq: seq++ });
    } else if (a.kind === 'clear') {
      sessionEvents.push({ type: 'clear_all', t: Date.now(), sessionId: id, seq: seq++ });
    }
  }
  const storedFixes = fixes.map((f, i) => ({ ...f, sessionId: id, seq: i + 1 }));
  if (storedFixes.length) {
    firstT = Math.min(firstT ?? Infinity, storedFixes[0].t);
    lastT = Math.max(lastT ?? -Infinity, storedFixes[storedFixes.length - 1].t);
  }
  const markers = replayMarkers(sessionEvents);
  const track = deriveTrack(storedFixes);
  const stats = computeStats(track, markers, storedFixes.length);
  const session = {
    id, name, createdAt: Date.now(),
    startedAt: firstT ?? Date.now(), endedAt: lastT ?? Date.now(),
    status: 'ended', demo: false,
    source: rawFile ? 'desktop-import' : 'desktop-import (events only)',
    positionSource: null,   // desktop logs carry HDOP/sats, not accuracy in m
    fixCount: storedFixes.length, markerCount: markers.length,
    distanceM: stats.distanceM,
  };
  try {
    await store.putSession(session);
    for (const f of storedFixes) await store.appendFix(f);
    for (const e of sessionEvents) await store.appendEvent(e);
  } catch (err) {
    toast('Import failed: ' + err.message, 'warn', 5000);
    return;
  }
  renderHomeSessions();
  showReviewData({ session, fixes: storedFixes, events: sessionEvents,
    markers, track, stats });
  toast(`Imported ${name}: ${markers.length} markers`
    + (storedFixes.length
      ? `, ${storedFixes.length} fixes, ${formatLength(stats.distanceM)}`
      : ' - no raw log, so no track')
    + (rawStats && rawStats.bad ? `, ${rawStats.bad} bad checksums skipped` : ''));
}

/* ------------------------------------------------------------- wake lock */

async function requestWakeLock() {
  if (!('wakeLock' in navigator) || state.wakeLock || !isLive()) return;
  try {
    state.wakeLock = await navigator.wakeLock.request('screen');
    state.wakeLock.addEventListener('release', () => {
      state.wakeLock = null;
      // The OS drops the lock when the tab hides or power state changes;
      // take it back as soon as we are visible and still recording.
      if (isLive() && document.visibilityState === 'visible') requestWakeLock();
    });
  } catch {
    state.wakeLock = null;   // battery saver or unsupported
  }
}

function releaseWakeLock() {
  try { state.wakeLock?.release(); } catch { /* ignore */ }
  state.wakeLock = null;
}

/* ------------------------------------------------- silent-media keep-awake */

/**
 * A looping, completely silent WAV played through an <audio> element makes
 * the browser treat the page as media playback:
 *  - Android Chrome exempts playing tabs from intensive background throttling
 *    and freezing, and shows a media notification ("Recording GPS session")
 *    that doubles as a recording indicator in the shade;
 *  - iOS Safari keeps an active audio session running after the user leaves
 *    the tab, so the page process is not suspended and the session resumes
 *    instantly (iOS still delivers no geolocation while backgrounded - see
 *    the help text).
 * The samples are zeros at volume 1 (NOT muted: muted media does not keep an
 * iOS audio session active), so nothing is audible.
 */
function silentWavDataUri(seconds = 2, rate = 8000) {
  const n = seconds * rate;
  const buf = new ArrayBuffer(44 + n * 2);
  const view = new DataView(buf);
  const str = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  view.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);        // PCM
  view.setUint16(22, 1, true);        // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  str(36, 'data');
  view.setUint32(40, n * 2, true);
  // sample bytes stay zero = silence
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return 'data:audio/wav;base64,' + btoa(bin);
}

const keepAlive = {
  audio: null,
  active: false,
  stopping: false,

  async start() {
    if (!this.audio) {
      this.audio = new Audio(silentWavDataUri());
      this.audio.loop = true;
      this.audio.volume = 1;
      this.audio.preload = 'auto';
      this.audio.setAttribute('playsinline', '');
      // The OS pauses us when something else takes audio focus (the user's
      // music, a CarPlay/Android Auto head unit). Never fight for focus:
      // yield, say so once, and let wake lock + foreground carry the session.
      this.audio.addEventListener('pause', () => {
        if (this.stopping || !isLive() || !this.active) return;
        this.active = false;
        toast('Silent keep-alive was paused by the system (car head unit or '
          + 'other media). Logging continues while the app stays in front.',
        'warn', 6000);
      });
    }
    this.stopping = false;
    try {
      await this.audio.play();
      this.active = true;
    } catch {
      this.active = false;   // autoplay policy or unsupported: warn once
      return false;
    }
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: 'Recording GPS session',
          artist: 'GPS Sign Logger',
        });
        navigator.mediaSession.playbackState = 'playing';
      } catch { /* metadata unsupported: keep-alive still works */ }
    }
    return true;
  },

  stop() {
    this.stopping = true;
    if (this.audio) {
      this.audio.pause();
      this.audio.currentTime = 0;
    }
    this.active = false;
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'none';
      } catch { /* ignore */ }
    }
  },
};

/* --------------------------------------------------------------- keyboard */

function clearKeyBuffer() {
  state.keyBuffer = '';
  if (state.keyTimer) {
    clearTimeout(state.keyTimer);
    state.keyTimer = null;
  }
  $('#key-buffer').classList.add('hidden');
}

function showKeyBuffer() {
  const el = $('#key-buffer');
  el.textContent = '\u2328 ' + state.keyBuffer.toUpperCase();
  el.classList.remove('hidden');
  if (state.keyTimer) clearTimeout(state.keyTimer);
  state.keyTimer = setTimeout(clearKeyBuffer, 3000);
}

function resolveKey(buffer, mods) {
  const key = buffer.toLowerCase();
  if (key === 'u') return SIGN_INDEX.get('Z282');
  if (key === 'b') return SIGN_INDEX.get(mods.shift ? 'Z330.2' : 'Z330.1');
  if (key === 'k') return SIGN_INDEX.get(mods.shift ? 'Z331.2' : 'Z331.1');
  if (key === 'n') return SIGN_INDEX.get('');
  const value = parseInt(buffer, 10);
  if (!SPEED_VALUES.includes(value)) return null;
  if (mods.ctrl && ![10, 20, 30].includes(value)) return null;
  const sign = mods.ctrl
    ? (mods.shift ? `Z274.2-${value}` : `Z274.1-${value}`)
    : (mods.shift ? `Z278-${value}` : `Z274-${value}`);
  return SIGN_INDEX.get(sign) || null;
}

function onKeyDown(event) {
  const tag = (event.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select'
    || event.target.isContentEditable;

  if (event.key === 'Escape') {
    if (state.openSheet?.id === 'sheet-adas') {
      commitAdas(null);   // desktop parity: Esc = Skip (marker without ADAS value)
    } else if (state.openSheet) {
      closeSheet(state.openSheet);
    }
    clearKeyBuffer();
    return;
  }
  if (event.key === 'F1') {
    event.preventDefault();
    showSheet(sheetById('sheet-help'));
    return;
  }
  if (typing) return;

  if (state.openSheet && state.openSheet.id !== 'sheet-sign') return;

  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    undoMarker();
    return;
  }
  if (event.key.toLowerCase() === 'm') {
    event.preventDefault();
    if (state.openSheet?.id === 'sheet-sign') {
      $('#sign-remark').focus();
    } else {
      openNote();
    }
    return;
  }
  if (event.key.toLowerCase() === 'r' && !event.altKey) {
    event.preventDefault();
    if (!state.openSheet) openReport();
    return;
  }
  if (!isLive()) return;

  if (/^[0-9]$/.test(event.key)) {
    state.keyBuffer = (state.keyBuffer + event.key).slice(0, 3);
    showKeyBuffer();
    return;
  }
  if (/^[ubkn]$/i.test(event.key)) {
    state.keyBuffer = event.key;
    showKeyBuffer();
    return;
  }
  if (event.key === 'Backspace') {
    event.preventDefault();
    state.keyBuffer = state.keyBuffer.slice(0, -1);
    if (state.keyBuffer) showKeyBuffer(); else clearKeyBuffer();
    return;
  }
  if (event.key === 'Enter') {
    const buffer = state.keyBuffer;
    if (!buffer) return;
    const mods = { shift: event.shiftKey, ctrl: event.ctrlKey || event.metaKey };
    const def = resolveKey(buffer, mods);
    clearKeyBuffer();
    if (!def) {
      toast('Invalid input: ' + buffer.toUpperCase(), 'warn');
      return;
    }
    event.preventDefault();
    if (!state.captureFix) {
      openReport();
      if (!state.captureFix) return;
    }
    chooseSignDef(def);
  }
}

/* --------------------------------------------------------------- lifecycle */

let beforeUnloadHandler = null;

function addBeforeUnload() {
  if (beforeUnloadHandler) return;
  beforeUnloadHandler = event => {
    if (!isLive()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', beforeUnloadHandler);
}

function removeBeforeUnload() {
  if (!beforeUnloadHandler) return;
  window.removeEventListener('beforeunload', beforeUnloadHandler);
  beforeUnloadHandler = null;
}

function updateOnlineBadge() {
  $('#offline-badge').classList.toggle('hidden', navigator.onLine);
}

/* ------------------------------------------------------------------ theme */

function currentTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function applyTheme(mode) {
  document.documentElement.dataset.theme = mode;
  const btn = $('#btn-theme');
  if (!btn) return;
  // show the mode the button switches TO
  btn.textContent = mode === 'dark' ? '\u2600' : '\u263e';
  btn.title = mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  btn.setAttribute('aria-label', btn.title);
}

function initTheme() {
  applyTheme(currentTheme());
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onSystemChange = () => {
    let saved = null;
    try { saved = localStorage.getItem('gps-theme'); } catch { /* ignore */ }
    if (saved !== 'dark' && saved !== 'light') {
      applyTheme(mq.matches ? 'dark' : 'light');   // still on auto
    }
  };
  if (mq.addEventListener) mq.addEventListener('change', onSystemChange);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (location.protocol !== 'https:' && !local) return;
  navigator.serviceWorker.register('./sw.js').catch(err => {
    console.warn('Service worker registration failed', err);
  });
}

/* ------------------------------------------------------------------- bind */

function bindEvents() {
  $('#btn-help').addEventListener('click', () => showSheet(sheetById('sheet-help')));
  $('#btn-theme').addEventListener('click', () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('gps-theme', next); } catch { /* private mode */ }
    applyTheme(next);
  });
  $('#btn-start').addEventListener('click', () => startSession());
  $('#btn-demo').addEventListener('click', () => startSession({ demo: true }));

  $('#btn-import').addEventListener('click', () => $('#import-file').click());
  $('#opt-keepalive').addEventListener('change', event => {
    state.mediaKeepAlive = event.target.checked;
    store.setMeta('mediaKeepAlive', state.mediaKeepAlive).catch(storageError);
  });
  $('#import-file').addEventListener('change', async event => {
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (files.length) await importLoggerFiles(files);
  });

  $('#btn-report').addEventListener('click', openReport);
  $('#btn-note').addEventListener('click', openNote);
  $('#btn-undo').addEventListener('click', undoMarker);
  $('#btn-stop').addEventListener('click', requestStop);
  $('#btn-follow').addEventListener('click', () => setFollow(!state.follow));
  $('#fix-pill').addEventListener('click', () => {
    if (!isLive()) return;
    if (state.geoError === 'denied') {
      toast('Allow location for this page in the browser settings, then retry', 'warn', 5000);
    }
    startGeo();
  });
  $('#live-markers').addEventListener('click', () => {
    renderMarkerList($('#markers-list'), state.markers,
      { live: true, segmentInfo: liveSegmentInfo() });
    $('#markers-sub').textContent = `${state.markers.length} marker(s) in this session`;
    showSheet(sheetById('sheet-markers'));
  });
  $('#btn-undo-sheet').addEventListener('click', async () => {
    await undoMarker();
    renderMarkerList($('#markers-list'), state.markers,
      { live: true, segmentInfo: liveSegmentInfo() });
  });
  $('#btn-clear-markers').addEventListener('click', clearMarkers);

  // sign sheet
  $('#sign-groups').addEventListener('click', event => {
    const btn = event.target.closest('.sign-btn');
    if (!btn) return;
    const def = {
      sign: btn.dataset.sign,
      label: btn.dataset.label,
      category: btn.dataset.category,
    };
    chooseSignDef(def);
  });

  // ADAS sheet
  $$('#sheet-adas [data-adas]').forEach(btn => {
    btn.addEventListener('click', () => commitAdas(btn.dataset.adas));
  });
  $('#btn-adas-skip').addEventListener('click', () => commitAdas(null));
  $('#btn-adas-ok').addEventListener('click', commitAdasFromInput);
  $('#adas-presets').addEventListener('click', event => {
    const btn = event.target.closest('[data-value]');
    if (!btn) return;
    commitAdas(parseInt(btn.dataset.value, 10));
  });
  $('#adas-value').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitAdasFromInput();
    } else if (event.key.toLowerCase() === 'n') {
      event.preventDefault();
      commitAdas('none');
    } else if (event.key.toLowerCase() === 'u') {
      event.preventDefault();
      commitAdas('unlimited');
    } else if (!/^[0-9]$/.test(event.key)
      && !['Backspace', 'Delete', 'Tab', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
    }
  });

  // note sheet
  $('#btn-note-save').addEventListener('click', saveNote);

  // edit sheet
  $('#btn-edit-save').addEventListener('click', saveMarkerEdit);
  $('#btn-edit-delete').addEventListener('click', () => {
    const m = state.editTarget;
    if (!m) return;
    showConfirm({
      title: 'Delete marker?',
      body: `"${m.label}" (${m.time} local) will be removed from the session
permanently - this cannot be undone in the app. The deletion is recorded in
the raw event log, but the marker and all its exports (KML, CSV, summary,
dashboard) lose this entry for good.`,
      yes: 'Delete marker',
      onYes: () => deleteMarker(m),
    });
  });
  $('#edit-sign-groups').addEventListener('click', event => {
    const btn = event.target.closest('.sign-btn');
    if (!btn) return;
    state.editSign = btn.dataset.sign;
    syncEditSignSel();
  });
  $('#edit-adas-none').addEventListener('click', () => {
    state.editAdasVal = 'none';
    syncEditAdasUi();
  });
  $('#edit-adas-unlimited').addEventListener('click', () => {
    state.editAdasVal = 'unlimited';
    syncEditAdasUi();
  });
  $('#edit-adas-skip').addEventListener('click', () => {
    state.editAdasVal = null;
    syncEditAdasUi();
  });
  $('#edit-adas-value').addEventListener('input', event => {
    state.editAdasVal = event.target.value;
    for (const id of ['none', 'unlimited', 'skip']) {
      $('#edit-adas-' + id).classList.remove('on');
    }
  });
  $('#edit-adas-presets').addEventListener('click', event => {
    const btn = event.target.closest('[data-value]');
    if (!btn) return;
    state.editAdasVal = parseInt(btn.dataset.value, 10);
    syncEditAdasUi();
  });
  $('#edit-verdict-auto').addEventListener('click', () => {
    state.editVerdict = null;
    syncEditVerdictUi();
  });
  $('#edit-verdict-match').addEventListener('click', () => {
    state.editVerdict = 'match';
    syncEditVerdictUi();
  });
  $('#edit-verdict-mismatch').addEventListener('click', () => {
    state.editVerdict = 'mismatch';
    syncEditVerdictUi();
  });

  // rename sheet
  $('#btn-rename-save').addEventListener('click', saveRename);
  $('#rename-input').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveRename();
    }
  });
  $('#btn-review-rename').addEventListener('click', () => {
    if (state.review) openRename(state.review.session);
  });

  // confirm sheet
  $('#confirm-yes').addEventListener('click', async () => {
    const cb = state.confirmCb;
    state.confirmCb = null;
    closeSheet(sheetById('sheet-confirm'));
    if (cb) await cb();
  });

  // review
  $('#btn-review-close').addEventListener('click', () => {
    state.review = null;
    showScreen('home');
    $('#session-name').value = sessionNameFor();
    renderHomeSessions();
  });
  $('.export-grid').addEventListener('click', event => {
    const btn = event.target.closest('[data-export]');
    if (btn) runExport(btn.dataset.export);
  });
  $('#btn-review-resume').addEventListener('click', async () => {
    const session = state.review?.session;
    if (!session) return;
    await resumeSession(session);
  });
  $('#btn-review-delete').addEventListener('click', () => {
    if (state.review) confirmDelete(state.review.session);
  });
  $('#review-filter-btn').addEventListener('click', () => {
    setReviewFilter(state.reviewFilter !== 'mismatch');
  });
  $('#review-stats').addEventListener('click', event => {
    if (event.target.closest('#stat-mismatched')) {
      setReviewFilter(state.reviewFilter !== 'mismatch');
    }
  });

  // sheets / backdrop
  $('#backdrop').addEventListener('click', () => {
    if (state.openSheet) closeSheet(state.openSheet);
  });
  for (const btn of $$('.sheet-close')) {
    btn.addEventListener('click', () => closeSheet(btn.closest('.sheet')));
  }
  for (const sheet of $$('.sheet')) {
    sheet.addEventListener('click', event => event.stopPropagation());
  }

  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('online', updateOnlineBadge);
  window.addEventListener('offline', updateOnlineBadge);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isLive()) requestWakeLock();
  });
  setInterval(() => {
    if (isLive()) updateLiveUI();
  }, 1000);
}

/* ------------------------------------------------------------------- boot */

async function init() {
  $('#session-name').value = sessionNameFor();
  $('#app-version').textContent = 'v' + APP_VERSION;   // single source: core.js
  initTheme();
  try {
    state.mediaKeepAlive = (await store.getMeta('mediaKeepAlive', true)) !== false;
  } catch { /* storage down: default on */ }
  $('#opt-keepalive').checked = state.mediaKeepAlive;
  for (const sheet of $$('.sheet')) {
    sheet.setAttribute('inert', '');
    sheet.setAttribute('aria-hidden', 'true');
  }
  renderSignGroups();
  renderAdasPresets();
  bindEvents();
  registerServiceWorker();
  updateOnlineBadge();
  await renderHomeSessions();
  if (params.get('demo') === '1') startSession({ demo: true });
  else {
    try {
      const sessions = await store.listSessions();
      if (sessions.some(s => s.status === 'active')) {
        toast('An unfinished session is available under Recent sessions', '', 4200);
      }
    } catch { /* home already reports storage errors */ }
  }
  window.__gpsLogger = {
    state,
    startSession,
    openReview,
    runExport,
    makeExport,
    resumeSession,
    demoTick,
    finalizeStop,
    importRawFile,
    keepAlive,
    acceptFix,
    applyTheme,
    currentTheme,
    reportVerdict,
    importLoggerFiles,
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
