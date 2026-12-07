/*
 * Pure processing core - ported from gps_core.py (desktop GPS Logger v1.11.2)
 * so the browser tool produces the same sign model, mismatch analysis and
 * KML/CSV/summary output as the Tkinter app.
 *
 * No application state, no storage: every export is a pure function of the
 * raw layer (fixes + events), which keeps the "raw vs derived" split intact.
 */

export const APP_VERSION = '1.3.0-web';
export const APP_VERSION_BASE = '1.11.2';
export const KNOTS_TO_KMH = 1.852;   // from desktop gps_core

export const SPEED_VALUES = [5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130];

// Plain palette, one color per speed value (violet = slowest ... red = fastest).
export const RAINBOW_COLORS = [
  '#9900cc', '#7700ee', '#5500ff', '#3366ff', '#0099ff', '#00ccaa',
  '#00cc00', '#66cc00', '#cccc00', '#ffcc00', '#ff9900', '#ff6600',
  '#ff3300', '#ff0000',
];

export const MISMATCH_BUCKETS = ['2 km +', '1 - 2 km', '500 m - 1 km', '< 500 m'];

const limitButtons = SPEED_VALUES.map(v => ({
  text: String(v), sign: `Z274-${v}`, label: `${v} km/h`,
  tip: `Speed limit sign. Value: ${v} km/h.\nDo not drive faster than ${v} km/h.\nThe limit is valid from this sign.`,
}));

const endButtons = SPEED_VALUES.map(v => ({
  text: String(v), sign: `Z278-${v}`, label: `End of ${v} km/h`,
  tip: `End of the ${v} km/h speed limit.\nThe ${v} km/h limit is NOT valid after this sign.\nThe general speed rules apply again.`,
}));

const zoneButtons = [
  ['10 \u25b8', 'Z274.1-10', '10 zone begin',
   'Start of a 10 km/h zone (traffic-calmed area).\nIn the zone, do not drive faster than 10 km/h.\nThe zone ends at the "zone end" sign.'],
  ['\u25c2 10', 'Z274.2-10', '10 zone end',
   'End of the 10 km/h zone.\nThe general speed rules apply again.'],
  ['20 \u25b8', 'Z274.1-20', '20 zone begin',
   'Start of a 20 km/h zone (traffic-calmed area).\nIn the zone, do not drive faster than 20 km/h.\nThe zone ends at the "zone end" sign.'],
  ['\u25c2 20', 'Z274.2-20', '20 zone end',
   'End of the 20 km/h zone.\nThe general speed rules apply again.'],
  ['30 \u25b8', 'Z274.1-30', '30 zone begin',
   'Start of a 30 km/h zone (common in cities).\nIn the zone, do not drive faster than 30 km/h.\nThe zone ends at the "zone end" sign.'],
  ['\u25c2 30', 'Z274.2-30', '30 zone end',
   'End of the 30 km/h zone.\nThe general speed rules apply again.'],
].map(([text, sign, label, tip]) => ({ text, sign, label, tip }));

const autobahnButtons = [
  ['\u221e', 'Z282', 'Unlimited - end of all restrictions',
   'End of ALL restrictions (white sign, grey stripes).\nNo speed limit is valid after this sign.\nRecommended maximum speed: 130 km/h.'],
  ['BAB \u25b8', 'Z330.1', 'Autobahn begin',
   'Start of the Autobahn (German motorway).\nAutobahn rules are valid from this sign.\nThere is no general speed limit on the Autobahn.'],
  ['\u25c2 BAB', 'Z330.2', 'Autobahn end',
   'End of the Autobahn (German motorway).\nAutobahn rules are NOT valid after this sign.'],
  ['Motor road \u25b8', 'Z331.1', 'Motor road begin',
   'Start of the motor road (expressway, Kraftfahrtstrasse).\nOnly motor vehicles may use this road.\nBicycles, pedestrians and slow vehicles are NOT allowed.'],
  ['\u25c2 Motor road', 'Z331.2', 'Motor road end',
   'End of the motor road (expressway).\nAll road users may use the road again.\nThe general speed rules apply.'],
].map(([text, sign, label, tip]) => ({ text, sign, label, tip }));

export const SIGN_GROUPS = [
  { title: 'Speed limit (Z274)', color: '#f8d7da', category: 'limit', buttons: limitButtons },
  { title: 'End of speed limit (Z278)', color: '#e2e3e5', category: 'end_limit', buttons: endButtons },
  { title: 'Zones (Z274.1 / Z274.2)', color: '#fff3cd', category: 'zone', buttons: zoneButtons },
  { title: 'Autobahn / Other', color: '#cfe2ff', category: 'autobahn', buttons: autobahnButtons },
  {
    title: 'No sign', color: '#e8e8e8', category: 'no_sign',
    buttons: [{
      text: 'None', sign: '', label: 'No sign',
      tip: 'There was NO traffic sign at this position.\nUse this to check for phantom limits: if the ADAS\ndisplay shows a value here, the system showed a\nspeed limit that does not exist.',
    }],
  },
];

export const ICON_SHAPE_BY_CATEGORY = {
  limit: 'circle', end_limit: 'diamond', zone: 'square',
  autobahn: 'circle', no_sign: 'diamond', remark: 'circle',
};

const STOCK_ICON_BY_CATEGORY = {
  limit: 'caution.png',
  end_limit: 'open-diamond.png',
  zone: 'flag.png',
  autobahn: 'truck.png',
  no_sign: 'open-diamond.png',
  remark: 'placemark_circle.png',
};

const SIGN_VALUE_RE = /-(\d+)$/;

/** Numeric km/h value encoded in a sign code ('Z274-50' -> 50), else null. */
export function signValueOf(sign) {
  const m = SIGN_VALUE_RE.exec(sign || '');
  return m ? parseInt(m[1], 10) : null;
}

/** Human text for one ADAS display reading. */
export function adasText(adas) {
  if (adas === null || adas === undefined) return '-';
  if (adas === 'none') return 'none';
  if (adas === 'unlimited') return 'unlimited';
  return `${adas} km/h`;
}

/**
 * ISA-correct judgement of one sign report vs the ADAS reading.
 * Returns 'match', 'mismatch' or null (not applicable).
 * Limit signs (Z274, Z274.1 zone begin) expect the display to show their
 * value; end signs (Z278, Z274.2 zone end) expect NO explicit limit; a
 * 'no sign' report expects a silent display; value-less signs are neutral.
 * Web delta vs desktop 1.11.2: a display showing 'unlimited' at an end sign
 * or at a no-sign report is scored NEUTRAL (blue), not a mismatch - showing
 * "no limit" there is not a fault, just not the explicit 'none' the strict
 * model expects. Limit signs still expect their value, so 'unlimited' where
 * 50 applies remains a mismatch.
 */
export function reportVerdict(sign, adas) {
  const sv = signValueOf(sign);
  if (adas === null || adas === undefined) return null;
  if (adas !== 'none' && adas !== 'unlimited' && typeof adas !== 'number') {
    const n = parseInt(String(adas).trim(), 10);
    if (!Number.isFinite(n)) return null;
    adas = n;
  }
  if (!sign) {
    // no-sign report: silent display = match, 'unlimited' = neutral,
    // any value = phantom limit
    if (adas === 'none') return 'match';
    return adas === 'unlimited' ? null : 'mismatch';
  }
  if (sv === null) return null;
  if (sign.startsWith('Z278') || sign.startsWith('Z274.2')) {
    if (adas === 'none') return 'match';
    return adas === 'unlimited' ? null : 'mismatch';
  }
  if (sign.startsWith('Z274')) return adas === sv ? 'match' : 'mismatch';
  return null;
}

/**
 * Verdict for a marker, honouring a manual override stored by the edit
 * feature (marker.verdictOverride: 'match' | 'mismatch' | null).
 * Exported so every consumer (segments, stats, lists, KML, dashboard)
 * scores overrides identically.
 */
export function markerVerdict(m) {
  if (m.verdictOverride === 'match' || m.verdictOverride === 'mismatch') {
    return m.verdictOverride;
  }
  return reportVerdict(m.sign, m.adas);
}

/** Category derived from a StVO sign code ('' -> no_sign). */
export function signCategoryOf(sign) {
  if (!sign) return 'no_sign';
  if (sign.startsWith('Z274.1')) return 'zone';
  if (sign.startsWith('Z274.2')) return 'zone';
  if (sign.startsWith('Z274')) return 'limit';
  if (sign.startsWith('Z278')) return 'end_limit';
  return 'autobahn';   // Z282 / Z330 / Z331
}

/** Human sign label ('50 km/h', 'End of 50 km/h', 'No sign', ...). */
export function signLabelOf(sign) {
  for (const group of SIGN_GROUPS) {
    for (const button of group.buttons) {
      if (button.sign === (sign || '')) return button.label;
    }
  }
  return sign || 'No sign';
}

/**
 * Apply one edit patch {sign?, adas?, text?, verdictOverride?} to a marker
 * in place and rebuild its derived fields (category, label). Used by the
 * event replay (storage.replayMarkers) so edits survive reload/crash
 * exactly like add/undo/clear do.
 */
export function applyMarkerEdit(marker, patch) {
  if (!marker || !patch || typeof patch !== 'object') return marker;
  const isRemark = marker.category === 'remark';
  const { sign, adas, text, verdictOverride } = patch;
  if (sign !== undefined) {
    marker.sign = sign;
    if (!isRemark) marker.category = signCategoryOf(sign);
  }
  if (adas !== undefined) marker.adas = adas;
  if (text !== undefined) marker.text = text;
  if (verdictOverride !== undefined) {
    marker.verdictOverride =
      (verdictOverride === 'match' || verdictOverride === 'mismatch')
        ? verdictOverride
        : null;
  }
  // rebuild the display label from the (possibly new) sign + adas value
  if (!isRemark) {
    marker.label = signLabelOf(marker.sign)
      + (marker.adas !== null && marker.adas !== undefined
        ? `  |  ADAS: ${adasText(marker.adas)}`
        : '');
  }
  return marker;
}

/* --------------------------------------------------------------- geometry */

export function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000.0;
  const p1 = lat1 * Math.PI / 180, p2 = lat2 * Math.PI / 180;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dp / 2) ** 2
    + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function formatLength(meters) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`;
}

export function mismatchBucket(lengthM) {
  if (lengthM >= 2000) return '2 km +';
  if (lengthM >= 1000) return '1 - 2 km';
  if (lengthM >= 500) return '500 m - 1 km';
  return '< 500 m';
}

/**
 * Map marker id -> the mismatch segment it belongs to: role 'in' for the
 * mismatching reports inside a segment, role 'closed' for the matching
 * report that ended it. Lets every marker row show its segment length.
 */
export function segmentInfoByMarker(segments) {
  const map = new Map();
  for (const s of segments || []) {
    for (const m of s.markers) {
      map.set(m.id, { length_m: s.length_m, closed: s.closed, role: 'in' });
    }
    if (s.closed && s.closedBy) {
      map.set(s.closedBy, { length_m: s.length_m, closed: true, role: 'closed' });
    }
  }
  return map;
}

/** Short human tag for a marker's segment, '' when it has none. */
export function segmentTag(info) {
  if (!info) return '';
  if (info.role === 'closed') return `closed seg \u2264 ${formatLength(info.length_m)}`;
  return info.closed
    ? `seg \u2264 ${formatLength(info.length_m)}`
    : `miss \u2265 ${formatLength(info.length_m)}`;
}

/**
 * Classify the position source from recorded fix accuracies.
 * Sustained sub-meter accuracy never comes from a phone GNSS chip: it means
 * an external receiver or an Android mock-location provider (e.g. BT RTK).
 * A median of 50 m or worse is network-level (no GNSS-quality fix).
 * Returns {source, median} or null without usable accuracies.
 */
export function classifyAccuracy(accs) {
  const vals = (accs || []).filter(a => Number.isFinite(a));
  if (!vals.length) return null;
  const sorted = [...vals].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const max = sorted[sorted.length - 1];
  if (vals.length >= 5 && max < 1.0) {
    return { source: 'external-gnss', median };
  }
  if (median >= 50) return { source: 'coarse', median };
  return { source: 'phone-gnss', median };
}

export const POSITION_LABELS = {
  'external-gnss': 'ext GNSS?',
  'phone-gnss': 'phone GNSS',
  coarse: 'coarse fix',
};

/**
 * Session-level classification for exports: flags a session as external-GNSS
 * when any run of >= 5 consecutive fixes is sub-meter (a mixed phone/external
 * session still used an external source for part of the drive), otherwise
 * falls back to the median-based rule.
 */
export function classifyTrackPosition(accsAll) {
  const accs = (accsAll || []).filter(a => Number.isFinite(a));
  if (!accs.length) return null;
  const sorted = [...accs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  let run = 0;
  for (const a of accs) {
    run = a < 1.0 ? run + 1 : 0;
    if (run >= 5) return { source: 'external-gnss', median };
  }
  if (median >= 50) return { source: 'coarse', median };
  return { source: 'phone-gnss', median };
}

/**
 * Chronological sign-vs-ADAS state machine over the track (desktop parity).
 * track: [{lat, lon, alt, t}] ; markers: [{lat, lon, sign, adas, ...}]
 * Returns [{i0, i1, length_m, closed, markers}].
 */
export function analyzeMismatches(track, markers) {
  if (!track.length) return [];

  const nearestIdx = (lat, lon) => {
    let best = null, bi = 0;
    for (let i = 0; i < track.length; i++) {
      const tp = track[i];
      const d = (tp.lat - lat) ** 2 + (tp.lon - lon) ** 2;
      if (best === null || d < best) { best = d; bi = i; }
    }
    return bi;
  };

  const segments = [];
  let openSeg = null;
  for (const m of markers) {
    const verdict = markerVerdict(m);
    if (verdict === null) continue;
    const idx = nearestIdx(m.lat, m.lon);
    if (verdict === 'match') {
      if (openSeg) {
        openSeg.i1 = Math.max(openSeg.i1, idx);
        openSeg.closed = true;
        openSeg.closedBy = m.id;   // web addition: which report closed it
        segments.push(openSeg);
        openSeg = null;
      }
    } else if (openSeg === null) {
      openSeg = { i0: idx, i1: idx, closed: false, markers: [m] };
    } else {
      openSeg.markers.push(m);
      openSeg.i1 = Math.max(openSeg.i1, idx);
    }
  }
  if (openSeg) {
    openSeg.i1 = track.length - 1;
    segments.push(openSeg);
  }

  const last = track.length - 1;
  for (const s of segments) {
    s.i0 = Math.min(s.i0, last);
    s.i1 = Math.min(Math.max(s.i1, s.i0 + 1), last);
    let total = 0;
    for (let i = s.i0; i < s.i1; i++) {
      const a = track[i], b = track[i + 1];
      total += haversineM(a.lat, a.lon, b.lat, b.lon);
    }
    s.length_m = total;
  }
  return segments;
}

/* ------------------------------------------------------------ KML colors */

export function hexToKml(hx) {
  return 'ff' + hx.slice(5, 7) + hx.slice(3, 5) + hx.slice(1, 3);
}

export function pastelHex(hx, f = 0.55) {
  const r = parseInt(hx.slice(1, 3), 16);
  const g = parseInt(hx.slice(3, 5), 16);
  const b = parseInt(hx.slice(5, 7), 16);
  const light = c => Math.round(c + (255 - c) * f);
  return '#' + [light(r), light(g), light(b)].map(c => c.toString(16).padStart(2, '0')).join('');
}

export function rainbowHex(speed) {
  let idx = 0, best = Infinity;
  SPEED_VALUES.forEach((v, i) => {
    const d = Math.abs(v - speed);
    if (d < best) { best = d; idx = i; }
  });
  return RAINBOW_COLORS[idx];
}

/** Marker CSS color for a sign (pastel for end-of-limit signs). */
export function signColorHex(sign) {
  const v = signValueOf(sign);
  if (v === null) return null;
  const end = sign.startsWith('Z278') || sign.startsWith('Z274.2');
  return end ? pastelHex(rainbowHex(v)) : rainbowHex(v);
}

function speedStyleKey(m) {
  const v = signValueOf(m.sign);
  if (v === null || !(m.category in ICON_SHAPE_BY_CATEGORY)) return null;
  const end = m.sign.startsWith('Z278') || m.sign.startsWith('Z274.2');
  return `${m.category}|${v}|${end ? 1 : 0}`;
}

function speedStyleId(key) {
  const [cat, v, end] = key.split('|');
  return `spdStyle-${cat}-${v}${end === '1' ? 'e' : ''}`;
}

/* --------------------------------------------------------- flat KML icons */

const iconCache = new Map();

/**
 * Base64 PNG data URI of a flat marker icon (circle / diamond / square),
 * drawn on a canvas like the desktop's zlib-generated PNG. Google Earth
 * tints stock icons, so speed markers embed their own solid-color icon.
 */
export function flatIconUri(colorHex, shape = 'circle', size = 32) {
  const cacheKey = `${colorHex}|${shape}|${size}`;
  if (iconCache.has(cacheKey)) return iconCache.get(cacheKey);
  if (typeof document === 'undefined') return null;   // Node-side tests
  const ss = 4;
  const n = size * ss;
  const canvas = document.createElement('canvas');
  canvas.width = n; canvas.height = n;
  const ctx = canvas.getContext('2d');
  const c = n / 2;
  ctx.clearRect(0, 0, n, n);
  ctx.fillStyle = colorHex;
  ctx.strokeStyle = '#1d2b30';
  ctx.lineWidth = 3 * ss;
  const pad = 2.5 * ss;
  if (shape === 'circle') {
    ctx.beginPath();
    ctx.arc(c, c, c - pad, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (shape === 'diamond') {
    ctx.beginPath();
    ctx.moveTo(c, pad);
    ctx.lineTo(n - pad, c);
    ctx.lineTo(c, n - pad);
    ctx.lineTo(pad, c);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    const w = n - 2 * pad;
    ctx.fillRect(pad, pad, w, w);
    ctx.strokeRect(pad, pad, w, w);
  }
  const uri = canvas.toDataURL('image/png');
  iconCache.set(cacheKey, uri);
  return uri;
}

/* ------------------------------------------------------------------ time */

const pad2 = n => String(n).padStart(2, '0');

export function fmtLocal(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} `
    + `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function fmtUtc(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} `
    + `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

export function fmtClock(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor(s % 3600 / 60))}:${pad2(s % 60)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short human date for session lists: '05 Dec 2026, 21:40'. */
export function fmtDate(ms) {
  const d = new Date(ms);
  return `${pad2(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, `
    + `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function sessionNameFor(ms = Date.now()) {
  const d = new Date(ms);
  return `gps_${pad2(d.getFullYear() % 100)}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
    + `-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

/* -------------------------------------------------------------- exporters */

export function escapeXml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

function csvField(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function trackRuns(track, i0, i1) {
  const runs = [];
  let start = null;
  for (let i = i0; i <= Math.min(i1, track.length - 1); i++) {
    if (!track[i]) {
      if (start !== null && i - 1 > start) runs.push([start, i - 1]);
      start = null;
    } else if (start === null) {
      start = i;
    }
  }
  if (start !== null && i1 > start) runs.push([start, i1]);
  return runs;
}

function coordStr(track, i0, i1) {
  return track.slice(i0, i1 + 1)
    .map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)},${(p.alt || 0).toFixed(1)}`)
    .join(' ');
}

function markerDescription(m, segInfo) {
  let desc = `Sign: ${m.sign || ''}\n`
    + `Category: ${m.category || ''}\n`
    + `Local time: ${m.time}\n`
    + `UTC time:   ${m.time_utc || '--'}\n`
    + `Lat: ${m.lat.toFixed(6)}  Lon: ${m.lon.toFixed(6)}`;
  if (m.speed_kmh !== null && m.speed_kmh !== undefined) {
    desc += `\nGNSS speed: ${m.speed_kmh.toFixed(1)} km/h`;
  }
  if (m.acc !== null && m.acc !== undefined) {
    desc += `\nFix accuracy: \u00b1${Math.round(m.acc)} m`;
  }
  if (Number.isFinite(m.hdop) || Number.isFinite(m.sats)) {
    desc += `\nFix quality: HDOP ${Number.isFinite(m.hdop) ? m.hdop : '--'}`
      + ` / ${Number.isFinite(m.sats) ? m.sats : '--'} sats`;
  }
  if (m.adas !== null && m.adas !== undefined) {
    const shown = m.adas === 'none' ? 'none'
      : m.adas === 'unlimited' ? 'unlimited' : `${m.adas} km/h`;
    desc += `\nADAS shown: ${shown}`;
  }
  const tag = segmentTag(segInfo ? segInfo.get(m.id) : null);
  if (tag) desc += `\nSegment: ${tag}`;
  if (m.verdictOverride) {
    desc += `\nVerdict override: ${m.verdictOverride}`;
  }
  if (m.text) desc += `\nRemark: ${m.text}`;
  return desc;
}

function markerPlacemarks(markers, styleByCategory, speedStyleIds, segInfo) {
  const out = [];
  for (const m of markers) {
    const key = speedStyleKey(m);
    const style = key && speedStyleIds.has(key)
      ? `#${speedStyleId(key)}`
      : styleByCategory[m.category] || '#remarkStyle';
    out.push(
      '<Placemark>',
      `<name>${escapeXml(m.label)}</name>`,
      `<description>${escapeXml(markerDescription(m, segInfo))}</description>`,
      `<styleUrl>${style}</styleUrl>`,
      '<Point>',
      `<coordinates>${m.lon.toFixed(6)},${m.lat.toFixed(6)},0</coordinates>`,
      '</Point>',
      '</Placemark>',
    );
  }
  return out;
}

/** Build a KML document from derived track points and markers. */
export function buildKml(track, markers, name) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '<Document>',
    `<name>${escapeXml(name)}</name>`,
    '<Style id="trackStyle"><LineStyle><color>ffff0000</color>'
    + '<width>4</width></LineStyle></Style>',
    '<Style id="mismatchStyle"><LineStyle><color>ff0000ff</color>'
    + '<width>6</width></LineStyle></Style>',
    '<Style id="limitStyle"><IconStyle><color>ff0000ff</color>'
    + '<scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/'
    + 'shapes/caution.png</href></Icon></IconStyle></Style>',
    '<Style id="endLimitStyle"><IconStyle><color>ff999999</color>'
    + '<scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/'
    + 'shapes/open-diamond.png</href></Icon></IconStyle></Style>',
    '<Style id="zoneStyle"><IconStyle><color>ff00a5ff</color>'
    + '<scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/'
    + 'shapes/flag.png</href></Icon></IconStyle></Style>',
    '<Style id="autobahnStyle"><IconStyle><color>ffff6600</color>'
    + '<scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/'
    + 'shapes/truck.png</href></Icon></IconStyle></Style>',
    '<Style id="noSignStyle"><IconStyle><color>ff333333</color>'
    + '<scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/'
    + 'shapes/open-diamond.png</href></Icon></IconStyle></Style>',
    '<Style id="remarkStyle"><IconStyle><color>ff00ff00</color>'
    + '<scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/'
    + 'shapes/placemark_circle.png</href></Icon></IconStyle></Style>',
  ];
  const styleByCategory = {
    limit: '#limitStyle', end_limit: '#endLimitStyle', zone: '#zoneStyle',
    autobahn: '#autobahnStyle', no_sign: '#noSignStyle', remark: '#remarkStyle',
  };

  // Dynamic styles: speed markers get a flat, solid-color generated icon.
  const speedStyleIds = new Set();
  for (const m of markers) {
    const key = speedStyleKey(m);
    if (key) speedStyleIds.add(key);
  }
  for (const key of [...speedStyleIds].sort()) {
    const [cat, vStr, endStr] = key.split('|');
    const end = endStr === '1';
    let hx = rainbowHex(parseInt(vStr, 10));
    if (end) hx = pastelHex(hx);
    const shape = ICON_SHAPE_BY_CATEGORY[cat] || 'circle';
    const uri = flatIconUri(hx, shape);
    const href = uri || `http://maps.google.com/mapfiles/kml/shapes/`
      + `${STOCK_ICON_BY_CATEGORY[cat] || 'placemark_circle.png'}`;
    lines.push(
      `<Style id="${speedStyleId(key)}"><IconStyle><scale>1.2</scale>`
      + `<Icon><href>${href}</href></Icon></IconStyle></Style>`,
    );
  }

  const segments = analyzeMismatches(track, markers);
  const mismatched = new Set(segments.flatMap(s => s.markers.map(m => m.id)));
  const segInfo = segmentInfoByMarker(segments);

  // GPS track: blue string(s), split around the red mismatch segments.
  if (track.length) {
    const blueRanges = [];
    let cur = 0;
    for (const s of [...segments].sort((a, b) => a.i0 - b.i0)) {
      if (s.i0 > cur) blueRanges.push([cur, s.i0]);
      cur = Math.max(cur, s.i1);
    }
    if (cur < track.length - 1) blueRanges.push([cur, track.length - 1]);
    let desc = `${track.length} points`;
    if (segments.length) {
      desc += `, ${segments.length} mismatch segment(s), total `
        + formatLength(segments.reduce((a, s) => a + s.length_m, 0));
    }
    lines.push(
      '<Placemark>',
      '<name>GPS Track</name>',
      `<description>${escapeXml(desc)}</description>`,
      '<styleUrl>#trackStyle</styleUrl>',
      '<MultiGeometry>',
    );
    for (const [i0, i1] of blueRanges) {
      for (const [r0, r1] of trackRuns(track, i0, i1)) {
        lines.push('<LineString><extrude>0</extrude><tessellate>1</tessellate>'
          + `<coordinates>${coordStr(track, r0, r1)}</coordinates></LineString>`);
      }
    }
    lines.push('</MultiGeometry>', '</Placemark>');
  }

  // Mismatch segments grouped by length; each folder holds the red string(s)
  // plus the mismatch markers that caused them.
  for (const bucket of MISMATCH_BUCKETS) {
    const group = segments.filter(s => mismatchBucket(s.length_m) === bucket);
    if (!group.length) continue;
    lines.push('<Folder>',
      `<name>Mismatches ${escapeXml(bucket)} (${group.length})</name>`);
    for (const s of [...group].sort((a, b) => b.length_m - a.length_m)) {
      const p0 = track[s.i0], p1 = track[s.i1];
      const lengthTxt = formatLength(s.length_m);
      const segName = s.closed
        ? `Mismatch \u2264 ${lengthTxt}`
        : `Miss \u2265 ${lengthTxt} (not corrected)`;
      const sdesc = [`Length: ${lengthTxt}` + (s.closed
        ? ' (upper bound)' : ' (never corrected before log end)')];
      if (p0) sdesc.push(`From: ${fmtLocal(p0.t)}`);
      if (p1) sdesc.push(`To:   ${fmtLocal(p1.t)}`);
      for (const m of s.markers) {
        sdesc.push(`Report: sign ${m.sign || 'none'} vs ADAS ${adasText(m.adas)}`
          + (m.text ? ` - ${m.text}` : ''));
      }
      const runs = trackRuns(track, s.i0, s.i1);
      let geom;
      if (runs.length === 1) {
        geom = ['<LineString><extrude>0</extrude><tessellate>1</tessellate>'
          + `<coordinates>${coordStr(track, runs[0][0], runs[0][1])}`
          + '</coordinates></LineString>'];
      } else {
        geom = ['<MultiGeometry>'];
        for (const [r0, r1] of runs) {
          geom.push('<LineString><extrude>0</extrude><tessellate>1</tessellate>'
            + `<coordinates>${coordStr(track, r0, r1)}</coordinates></LineString>`);
        }
        geom.push('</MultiGeometry>');
      }
      lines.push('<Placemark>',
        `<name>${escapeXml(segName)}</name>`,
        `<description>${escapeXml(sdesc.join('\n'))}</description>`,
        '<styleUrl>#mismatchStyle</styleUrl>',
        ...geom, '</Placemark>');
      lines.push(...markerPlacemarks(s.markers, styleByCategory, speedStyleIds, segInfo));
    }
    lines.push('</Folder>');
  }

  // Markers grouped into a folder per category (Google Earth sidebar).
  const folderTitles = [
    ['limit', 'Speed limits (Z274)'],
    ['end_limit', 'End of speed limits (Z278)'],
    ['zone', 'Zones (Z274.1 / Z274.2)'],
    ['autobahn', 'Autobahn / Other'],
    ['no_sign', 'No sign (phantom checks)'],
    ['remark', 'Remarks'],
  ];
  const known = new Set(folderTitles.map(([cat]) => cat));
  for (const [cat, title] of folderTitles) {
    const group = markers.filter(m => m.category === cat && !mismatched.has(m.id));
    if (!group.length) continue;
    lines.push('<Folder>', `<name>${escapeXml(title)} (${group.length})</name>`);
    lines.push(...markerPlacemarks(group, styleByCategory, speedStyleIds, segInfo));
    lines.push('</Folder>');
  }
  const rest = markers.filter(m => !known.has(m.category) && !mismatched.has(m.id));
  if (rest.length) {
    lines.push('<Folder>', `<name>Other (${rest.length})</name>`);
    lines.push(...markerPlacemarks(rest, styleByCategory, speedStyleIds, segInfo));
    lines.push('</Folder>');
  }

  lines.push('</Document>', '</kml>');
  return lines.join('\n');
}

/** Marker table CSV; desktop's 14 columns plus accuracy_m (phone GNSS). */
export function buildMarkersCsv(markers) {
  const rows = [['time', 'time_utc', 'lat', 'lon', 'gps_speed_kmh', 'hdop',
    'sats', 'category', 'sign', 'sign_value_kmh', 'label', 'remark',
    'adas_shown', 'gap_kmh', 'accuracy_m', 'verdict_override']];
  for (const m of markers) {
    const sv = signValueOf(m.sign);
    const expectsValue = (m.sign || '').startsWith('Z274')
      && !(m.sign || '').startsWith('Z274.2');
    const gap = typeof m.adas === 'number' && sv !== null && expectsValue
      ? m.adas - sv : '';
    rows.push([
      m.time, m.time_utc, m.lat.toFixed(6), m.lon.toFixed(6),
      m.speed_kmh === null || m.speed_kmh === undefined ? '' : m.speed_kmh.toFixed(1),
      Number.isFinite(m.hdop) ? m.hdop : '',
      Number.isFinite(m.sats) ? m.sats : '',
      m.category || '', m.sign || '', sv === null ? '' : sv,
      m.label || '', m.text || '',
      m.adas === null || m.adas === undefined ? '' : m.adas, gap,
      m.acc === null || m.acc === undefined ? '' : Math.round(m.acc),
      m.verdictOverride || '',
    ]);
  }
  return rows.map(r => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

/**
 * Aggregate stats used by the summary, the review screen and the dashboard.
 */
export function computeStats(track, markers, rawFixCount = track.length) {
  const accs = track.map(p => p.acc).filter(a => Number.isFinite(a));
  accs.sort((a, b) => a - b);
  const medianAcc = accs.length ? accs[Math.floor(accs.length / 2)] : null;
  let distanceM = 0;
  for (let i = 0; i < track.length - 1; i++) {
    distanceM += haversineM(track[i].lat, track[i].lon, track[i + 1].lat, track[i + 1].lon);
  }
  const segments = analyzeMismatches(track, markers);
  let matched = 0, mismatched = 0, overrides = 0;
  const confusion = new Map();
  for (const m of markers) {
    const verdict = markerVerdict(m);
    if (m.verdictOverride) overrides++;
    if (verdict === null) continue;
    if (verdict === 'match') matched++;
    else {
      mismatched++;
      const key = `${m.sign || ''}\u0000${adasText(m.adas)}`;
      confusion.set(key, (confusion.get(key) || 0) + 1);
    }
  }
  const buckets = new Map();
  for (const s of segments) {
    const b = mismatchBucket(s.length_m);
    const cur = buckets.get(b) || { count: 0, length: 0 };
    buckets.set(b, { count: cur.count + 1, length: cur.length + s.length_m });
  }
  const closed = segments.filter(s => s.closed).map(s => s.length_m).sort((a, b) => a - b);
  const medianClosed = closed.length
    ? (closed.length % 2 ? closed[(closed.length - 1) / 2]
      : (closed[closed.length / 2 - 1] + closed[closed.length / 2]) / 2)
    : null;
  const totalMismatchM = segments.reduce((a, s) => a + s.length_m, 0);
  return {
    fixCount: track.length, rawFixCount, distanceM, medianAcc,
    position: classifyTrackPosition(accs), overrides,
    segments, matched, mismatched, confusion, buckets,
    closed, medianClosed, totalMismatchM,
  };
}

/** Session text summary - same layout as build_summary() in gps_core.py. */
export function buildSummary({ sessionName, connInfo, startedAt, endedAt,
  rawFixCount, track, markers, stats }) {
  const s = stats || computeStats(track, markers, rawFixCount);
  const firstT = track.length ? track[0].t : startedAt;
  const lastT = track.length ? track[track.length - 1].t : endedAt;
  const durS = Math.max(0, Math.round(((endedAt || lastT) - (startedAt || firstT)) / 1000));
  const pad = (txt, width) => String(txt).padEnd(width);
  const catCounts = {};
  for (const m of markers) catCounts[m.category || '?'] = (catCounts[m.category || '?'] || 0) + 1;

  const lines = [
    'GPS Logger session summary',
    '='.repeat(46),
    `Session:     ${sessionName}`,
    `Connection:  ${connInfo || '--'}`,
    `Started:     ${fmtLocal(startedAt || firstT)} local  /  ${fmtUtc(startedAt || firstT)} UTC`,
    `Ended:       ${fmtLocal(endedAt || lastT)} local  /  ${fmtUtc(endedAt || lastT)} UTC`,
    `Duration:    ${fmtClock(durS * 1000)}`,
    `Fixes:       ${rawFixCount ?? s.rawFixCount}`
    + (s.medianAcc !== null ? ` (median accuracy \u00b1${Math.round(s.medianAcc)} m)` : ''),
    ...(s.position
      ? [`Position:    ${POSITION_LABELS[s.position.source] || s.position.source}`
        + ` (median \u00b1${s.position.median < 1
          ? s.position.median.toFixed(1) : Math.round(s.position.median)} m)`
        + (s.position.source === 'external-gnss'
          ? ' - external receiver or mock location' : '')]
      : []),
    '',
    'Track',
    '-'.repeat(46),
    `Points:      ${s.fixCount}`,
    `Distance:    ${formatLength(s.distanceM)}`,
    'Note:        phone GNSS, 1 Hz; accuracy typically 5-15 m',
    '',
    'Markers',
    '-'.repeat(46),
    `Total:       ${markers.length}`,
  ];
  for (const cat of ['limit', 'end_limit', 'zone', 'autobahn', 'remark']) {
    if (cat in catCounts) {
      lines.push(`  ${pad(cat + ':', 11)}${catCounts[cat]}`);
      delete catCounts[cat];
    }
  }
  for (const cat of Object.keys(catCounts).sort()) {
    lines.push(`  ${pad(cat + ':', 11)}${catCounts[cat]}`);
  }

  lines.push('', 'Sign vs ADAS', '-'.repeat(46),
    `Reports with ADAS value: ${s.matched + s.mismatched}`,
    `  matching:  ${s.matched}`);
  if (s.matched + s.mismatched) {
    lines.push(`  mismatched: ${s.mismatched} `
      + `(${(100 * s.mismatched / (s.matched + s.mismatched)).toFixed(1)}%)`);
  } else {
    lines.push(`  mismatched: ${s.mismatched}`);
  }
  if (s.overrides) {
    lines.push(`Manual verdict overrides: ${s.overrides}`);
  }
  lines.push(`Mismatch segments: ${s.segments.length}, total ${formatLength(s.totalMismatchM)}`);
  for (const b of MISMATCH_BUCKETS) {
    const v = s.buckets.get(b);
    if (v) lines.push(`  ${pad(b + ':', 14)}${v.count} segment(s), ${formatLength(v.length)}`);
  }
  const misses = s.segments.filter(seg => !seg.closed);
  if (s.closed.length) {
    lines.push(`Corrected after (upper bound): median ${formatLength(s.medianClosed)}, `
      + `max ${formatLength(s.closed[s.closed.length - 1])} over ${s.closed.length} segment(s)`);
  }
  if (misses.length) {
    lines.push(`Never corrected (miss): ${misses.length} segment(s), `
      + `${formatLength(misses.reduce((a, x) => a + x.length_m, 0))}`);
  }
  if (s.confusion.size) {
    lines.push('', 'Sign vs ADAS confusion (mismatched reports)', '-'.repeat(46));
    for (const [key, n] of [...s.confusion.entries()].sort((a, b) => b[1] - a[1])) {
      const [sign, shown] = key.split('\u0000');
      lines.push(`  ${sign} -> ADAS ${shown}: ${n}`);
    }
  }
  if (s.segments.length) {
    const worst = [...s.segments].sort((a, b) => b.length_m - a.length_m)[0];
    const m0 = worst.markers[0];
    lines.push(`Longest mismatch: ${formatLength(worst.length_m)} `
      + `(sign ${m0.sign || 'none'} vs ADAS ${adasText(m0.adas)})`);
  }
  return lines.join('\n');
}

/* ------------------------------------------------ desktop log import */

/**
 * Parse a desktop GPS Logger *_events.jsonl stream into ordered actions:
 * {kind:'add', time, timeUtc, lat, lon, speedKmh, hdop, sats, category,
 *  sign, adas, remark} | {kind:'undo'} | {kind:'clear'}.
 * Mirrors gps_core.load_events_jsonl semantics (default action 'add',
 * unknown actions ignored). Time strings keep the desktop format
 * ('YYYY-MM-DD HH:MM:SS'), which matches the web marker format.
 */
export function parseDesktopEventsJsonl(text) {
  const actions = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    let rec;
    try { rec = JSON.parse(s); } catch { continue; }
    if (!rec || typeof rec !== 'object') continue;
    const action = typeof rec.action === 'string' ? rec.action : 'add';
    if (action === 'undo') {
      actions.push({ kind: 'undo' });
    } else if (action === 'clear_all') {
      actions.push({ kind: 'clear' });
    } else if (action === 'add') {
      actions.push({
        kind: 'add',
        time: rec.time_local || '',
        timeUtc: rec.time_utc || '',
        lat: Number(rec.lat), lon: Number(rec.lon),
        speedKmh: Number.isFinite(+rec.speed_kmh) ? +rec.speed_kmh : null,
        hdop: Number.isFinite(+rec.hdop) ? +rec.hdop : null,
        sats: Number.isFinite(+rec.sats) ? +rec.sats : null,
        category: rec.category || 'remark',
        sign: rec.sign || '',
        adas: rec.adas === undefined ? null : rec.adas,
        remark: rec.remark || '',
      });
    }
  }
  return actions;
}

/** NMEA XOR checksum ('$....*HH'); lines without '*' pass (desktop rule). */
function checksumOk(line) {
  if (!line.startsWith('$')) return false;
  const star = line.indexOf('*');
  if (star === -1) return true;
  const ck = line.slice(star + 1, star + 3);
  if (!/^[0-9A-Fa-f]{2}$/.test(ck)) return false;
  let xor = 0;
  for (let i = 1; i < star; i++) xor ^= line.charCodeAt(i);
  return xor === parseInt(ck, 16);
}

function parseRmc(line) {
  try {
    const parts = line.trim().split(',');
    if (parts.length < 10 || !parts[0].endsWith('RMC')) return null;
    if (parts[2] !== 'A') return null;           // 'A' = valid fix
    let lat = parseInt(parts[3].slice(0, 2), 10) + parseFloat(parts[3].slice(2)) / 60;
    if (parts[4] === 'S') lat = -lat;
    let lon = parseInt(parts[5].slice(0, 3), 10) + parseFloat(parts[5].slice(3)) / 60;
    if (parts[6] === 'W') lon = -lon;
    const speedKmh = parts[7] ? parseFloat(parts[7]) * KNOTS_TO_KMH : 0;
    let epochMs = null;
    const d = parts[9] || '';
    const tm = (parts[1] || '').slice(0, 6);
    if (/^\d{6}$/.test(d) && /^\d{6}$/.test(tm)) {
      // ddmmyy + hhmmss (receiver UTC clock)
      const yy = +d.slice(4, 6);
      const year = yy > 68 ? 1900 + yy : 2000 + yy;
      epochMs = Date.UTC(year, +d.slice(2, 4) - 1, +d.slice(0, 2),
        +tm.slice(0, 2), +tm.slice(2, 4), +tm.slice(4, 6));
    }
    return { lat, lon, speedKmh, epochMs };
  } catch { return null; }
}

function parseGga(line) {
  try {
    const parts = line.trim().split(',');
    if (parts.length < 10 || !parts[0].endsWith('GGA')) return null;
    if (parts[6] === '0') return null;           // no fix
    return {
      alt: parts[9] ? parseFloat(parts[9]) : null,
      sats: parts[7] ? parseInt(parts[7], 10) : null,
      hdop: parts[8] ? parseFloat(parts[8]) : null,
    };
  } catch { return null; }
}

/**
 * Rebuild the fix stream from a desktop raw .txt log - a port of
 * gps_core.parse_raw_log. Lines are dual-stamped
 * '[local | UTCZ] $SENTENCE*CS' (old format with only a local stamp and
 * bare NMEA lines are accepted too). RMC sentences with a valid fix and
 * checksum become fixes; the most recent GGA supplies alt/sats/hdop.
 * Returns {fixes: [{t, lat, lon, alt, speed, acc: null}], sentences, bad}.
 */
export function parseNmeaRawLog(text) {
  const fixes = [];
  let lastAlt = null;
  let sentences = 0;
  let bad = 0;
  for (const raw of text.split(/\r?\n/)) {
    const s = raw.trim();
    if (!s) continue;
    let line = s;
    let utcStamp = null;
    if (s.startsWith('[')) {
      const close = s.indexOf(']');
      if (close > 0) {
        const mt = s.slice(1, close).match(/^([^|]+?)(?:\|([^|]+?Z))?$/);
        if (mt) {
          utcStamp = (mt[2] || '').trim() || null;
          line = s.slice(close + 1).trim();
        }
      }
    }
    if (!line.startsWith('$')) continue;
    sentences++;
    if (!checksumOk(line)) {
      bad++;
      continue;
    }
    const talker = line.slice(1, 6);
    if (talker.endsWith('GGA')) {
      const gga = parseGga(line);
      if (gga) {
        if (gga.alt !== null) lastAlt = gga.alt;
      }
    } else if (talker.endsWith('RMC')) {
      const fix = parseRmc(line);
      if (fix) {
        let t = fix.epochMs;
        if (t === null && utcStamp) {
          t = Date.parse(utcStamp.replace(' ', 'T'));   // ISO UTC
        }
        if (t === null || !Number.isFinite(t)) continue;
        fixes.push({
          t, lat: fix.lat, lon: fix.lon, alt: lastAlt,
          speed: fix.speedKmh / KNOTS_TO_KMH, acc: null,
        });
      }
    }
  }
  return { fixes, sentences, bad };
}

/* ------------------------------------------------------ raw-layer helpers */

export function buildRawJsonl(session, fixes, events) {
  const lines = [JSON.stringify({
    type: 'session', version: 1,
    id: session.id, name: session.name, createdAt: session.createdAt,
    startedAt: session.startedAt, endedAt: session.endedAt, status: session.status,
    demo: !!session.demo, source: session.source || 'mobile-gnss',
    positionSource: session.positionSource || null,
  })];
  // Internal DB keys stay out of the portable raw layer. Events carry their
  // kind in `event` so the outer record stays identifiable as an event.
  for (const f of fixes) {
    const { id, sessionId, ...rest } = f;
    lines.push(JSON.stringify({ type: 'fix', ...rest }));
  }
  for (const e of events) {
    const { id, sessionId, type, ...rest } = e;
    lines.push(JSON.stringify({ type: 'event', event: type, ...rest }));
  }
  return lines.join('\n') + '\n';
}

export function parseRawJsonl(text) {
  const session = { fixes: [], events: [] };
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    let rec;
    try { rec = JSON.parse(t); } catch { continue; }
    if (rec.type === 'session') {
      session.id = rec.id; session.name = rec.name;
      session.createdAt = rec.createdAt; session.startedAt = rec.startedAt;
      session.endedAt = rec.endedAt; session.status = rec.status || 'ended';
      session.demo = !!rec.demo; session.source = rec.source || 'mobile-gnss';
      session.positionSource = rec.positionSource || null;
    } else if (rec.type === 'fix') {
      session.fixes.push(rec);
    } else if (rec.type === 'event') {
      const { type, ...rest } = rec;
      session.events.push({ ...rest, type: rec.event || 'add' });
    } else if (['add', 'undo', 'clear_all', 'session_start', 'session_end']
      .includes(rec.type)) {
      // Tolerance for raw logs written before the tagged-event schema.
      session.events.push(rec);
    }
  }
  if (!session.name || !session.fixes.length) {
    throw new Error('Not a GPS Logger web raw log (no session/fixes found).');
  }
  session.fixes.sort((a, b) => a.seq - b.seq);
  session.events.sort((a, b) => a.seq - b.seq);
  return session;
}
