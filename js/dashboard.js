/*
 * Standalone dashboard export: one self-contained HTML file with the track,
 * mismatch segments, markers and stats - the browser counterpart of
 * gps_dashboard.py. Leaflet is inlined from vendor/ so the file works
 * offline (falls back to the unpkg CDN if vendor files are unavailable).
 */

import {
  fmtClock, fmtLocal, formatLength,
  signColorHex, reportVerdict, markerVerdict, adasText, MISMATCH_BUCKETS,
  POSITION_LABELS, segmentInfoByMarker,
} from './core.js?v=1.1.0';

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function vendorText(relPath) {
  try {
    const url = new URL(relPath, import.meta.url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    return await res.text();
  } catch {
    return null;
  }
}

const CSS = `
:root{--ink:#13202a;--muted:#5c6b76;--line:#dbe3e9;--blue:#0b6bcb;--red:#d32f2f;--bg:#f4f6f8;--card:#fff}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;font:14px/1.45 'Segoe UI',system-ui,Arial,sans-serif;color:var(--ink);background:var(--bg);display:flex;flex-direction:column}
header{background:#0f1720;color:#fff;padding:14px 18px;display:flex;flex-wrap:wrap;gap:10px 22px;align-items:baseline}
header h1{font-size:18px;margin:0;font-weight:650}
header .sub{color:#a9b6c2;font-size:12px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-left:auto}
.chip{background:#1d2b38;border:1px solid #2c3e4f;border-radius:999px;padding:3px 10px;font-size:12px;color:#dbe7f0}
.chip b{color:#fff}
main{flex:1;display:grid;grid-template-columns:minmax(0,1fr) 430px;min-height:0}
#map{min-height:320px;height:100%}
aside{overflow:auto;border-left:1px solid var(--line);background:var(--card);padding:14px}
.stats{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:14px}
.stat{border:1px solid var(--line);border-radius:10px;padding:8px 10px;background:#fbfcfd}
.stat .k{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
.stat .v{font-size:17px;font-weight:650}
.bars{margin:0 0 12px;padding:0;list-style:none;font-size:12px;color:var(--muted)}
.bars li{display:flex;justify-content:space-between;padding:2px 0;border-bottom:1px dashed #e7edf1}
.mismatch-card{border:1px solid #f0c9c9;background:#fff5f5;border-radius:10px;padding:8px 10px;margin-bottom:12px;font-size:12px}
.mismatch-card b{color:#a51f1f}
.controls{display:flex;gap:8px;align-items:center;margin:0 0 8px}
.controls select{flex:1;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--ink)}
.controls .count{font-size:12px;color:var(--muted);white-space:nowrap}
table{width:100%;border-collapse:collapse;font-size:12px}
th,td{text-align:left;padding:6px 5px;border-bottom:1px solid #edf1f4;vertical-align:top}
th{position:sticky;top:-14px;background:var(--card);font-size:11px;text-transform:uppercase;letter-spacing:.03em;color:var(--muted);z-index:1}
tbody tr{cursor:pointer}
tbody tr:hover{background:#f2f7fb}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;border:1px solid #1d2b30;margin-right:5px;vertical-align:middle}
.badge{display:inline-block;border-radius:999px;padding:1px 7px;font-size:10.5px;font-weight:600}
.badge.match{background:#e3f4e7;color:#1b7f3b}
.badge.mismatch{background:#fde8e8;color:#a51f1f}
.badge.na{background:#eceff1;color:#607d8b}
td .small{color:var(--muted);font-size:11px}
.popup b{display:block;margin-bottom:2px}
.popup .row{font-size:12px}
.popup .mismatch{color:#a51f1f;font-weight:600}
@media(max-width:900px){
  main{grid-template-columns:1fr;grid-template-rows:52vh auto}
  aside{border-left:none;border-top:1px solid var(--line)}
  header{padding:10px 12px}
  .chips{margin-left:0}
}
`;

/* Standalone reports follow the system theme (no toggle, no storage). */
const DARK_CSS = `
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --ink:#e8eef4; --muted:#93a4b3; --line:#2b3a47; --blue:#4da3ff;
    --red:#ef6b6b; --bg:#0d141a; --card:#16202a;
  }
  header { background:#0a1016; }
  .chip { background:#1d2935; border-color:#2b3a47; color:#c6d4e0; }
  .stat { background:#16202a; }
  .mismatch-card { background:#2a1a1a; border-color:#5a2c2c; }
  .mismatch-card b { color:#ff9d9d; }
  .bars li { border-color:#22303c; }
  .controls select { background:#16202a; color:#e8eef4; border-color:#2b3a47; }
  th { background:#16202a; }
  th, td { border-color:#22303c; }
  tbody tr:hover { background:#1d2935; }
  .badge.na { background:#22303c; color:#93a4b3; }
  .badge.match { background:#173225; color:#7fd79a; }
  .badge.mismatch { background:#3a1d1d; color:#ff9d9d; }
  .dot { border-color:#e8eef4; }
  .leaflet-container { background:#0d1418; }
  .leaflet-tile { filter: invert(1) hue-rotate(180deg) brightness(.92) contrast(.88) saturate(.65); }
  .leaflet-bar a { background:#16202a; color:#e8eef4; border-bottom-color:#2b3a47; }
  .leaflet-control-attribution { background:rgba(13,20,24,.8); color:#93a4b3; }
  .leaflet-control-attribution a { color:#93a4b3; }
  .leaflet-popup-content-wrapper, .leaflet-popup-tip { background:#16202a; color:#e8eef4; }
  .popup .row { color:#93a4b3; }
  .leaflet-tooltip { background:#16202a; color:#e8eef4; border-color:#2b3a47; }
}
`;

const VIEWER_JS = `
(function(){
  var D = window.__GPS_DATA__;
  var map = L.map('map', {zoomControl:true, attributionControl:true});
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap contributors'
  }).addTo(map);
  var all = [];
  if (D.track.length) {
    var track = L.polyline(D.track, {color:'#0b6bcb', weight:4, opacity:.9}).addTo(map);
    all = all.concat(D.track);
  }
  D.segments.forEach(function(s){
    L.polyline(s.coords, {color:'#d32f2f', weight:6, opacity:.9})
      .bindTooltip(s.name, {sticky:true}).addTo(map);
    all = all.concat(s.coords);
  });
  var markers = D.markers.map(function(m){
    var mk = L.circleMarker([m.lat, m.lon], {
      radius: 7, color:'#ffffff', weight:2, fillColor:m.color, fillOpacity:1
    }).addTo(map);
    var verdict = m.verdict === 'match' ? '<span style="color:#1b7f3b;font-weight:600">match</span>'
      : m.verdict === 'mismatch' ? '<span style="color:#a51f1f;font-weight:600">mismatch</span>'
      : '<span style="color:#607d8b">not scored</span>';
    if (m.ovr) verdict += ' <span style="color:#607d8b;font-size:10px">(manual)</span>';
    mk.bindPopup(
      '<div class="popup"><b>' + esc(m.label) + '</b>' +
      '<div class="row">' + esc(m.time) + ' &middot; ' + esc(m.time_utc) + ' UTC</div>' +
      '<div class="row">Sign: ' + esc(m.sign || 'none') + ' &nbsp; ADAS: ' + esc(m.adas) + '</div>' +
      (m.acc != null ? '<div class="row">Accuracy: &plusmn;' + Math.round(m.acc) + ' m</div>' : '') +
      (m.speed != null ? '<div class="row">Speed: ' + m.speed.toFixed(1) + ' km/h</div>' : '') +
      (m.text ? '<div class="row">&ldquo;' + esc(m.text) + '&rdquo;</div>' : '') +
      (m.seg ? '<div class="row' + (m.verdict === 'mismatch' ? ' mismatch' : '') + '">' + segTxt(m.seg) + '</div>' : '') +
      (m.ovr ? '<div class="row">Verdict: manual override</div>' : '') +
      '<div class="row">' + verdict + '</div></div>'
    );
    all.push([m.lat, m.lon]);
    return {mk:mk, data:m};
  });
  if (all.length) map.fitBounds(all, {padding:[25,25]});

  var tbody = document.getElementById('rows');
  var sel = document.getElementById('filter');
  function esc(s){return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });}
  function segTxt(s){
    var l = s.len >= 1000 ? (s.len / 1000).toFixed(2) + ' km' : Math.round(s.len) + ' m';
    return s.role === 'closed' ? 'closed seg ≤ ' + l
      : (s.closed ? 'seg ≤ ' + l : 'miss ≥ ' + l);
  }
  function render(){
    var cat = sel.value;
    var shown = markers.filter(function(x){ return cat === 'all' || x.data.category === cat; });
    document.getElementById('shown').textContent = shown.length + ' / ' + markers.length;
    tbody.innerHTML = shown.map(function(x, i){
      var m = x.data;
      var badge = (m.verdict === 'match' ? '<span class="badge match">match</span>'
        : m.verdict === 'mismatch' ? '<span class="badge mismatch">mismatch</span>'
        : '<span class="badge na">n/a</span>')
        + (m.ovr ? ' <span class="badge na">manual</span>' : '');
      return '<tr data-i="' + markers.indexOf(x) + '">' +
        '<td>' + esc(m.time.slice(11)) + '<div class="small">' + esc(m.time_utc.slice(11)) + ' UTC</div></td>' +
        '<td><span class="dot" style="background:' + m.color + '"></span>' + esc(m.label) +
        '<div class="small">' + esc(m.sign || 'no sign') + ' &middot; ADAS ' + esc(m.adas)
        + (m.seg ? ' &middot; ' + segTxt(m.seg) : '') + '</div></td>' +
        '<td>' + badge + (m.acc != null ? '<div class="small">&plusmn;' + Math.round(m.acc) + ' m</div>' : '') + '</td>' +
        '</tr>';
    }).join('') || '<tr><td colspan="3" style="color:#607d8b">No markers.</td></tr>';
  }
  tbody.addEventListener('click', function(ev){
    var tr = ev.target.closest('tr');
    if (!tr) return;
    var x = markers[+tr.dataset.i];
    if (!x) return;
    map.setView([x.data.lat, x.data.lon], Math.max(map.getZoom(), 16));
    x.mk.openPopup();
  });
  sel.addEventListener('change', render);
  render();
})();
`;

function buildPieces(track, markers, stats) {
  const segInfo = segmentInfoByMarker(stats.segments);
  const data = {
    track: track.map(p => [+p.lat.toFixed(6), +p.lon.toFixed(6)]),
    segments: [],
    markers: markers.map(m => ({
      lat: m.lat, lon: m.lon, label: m.label, category: m.category,
      time: m.time, time_utc: m.time_utc, sign: m.sign, acc: m.acc,
      speed: m.speed_kmh, text: m.text, adas: adasText(m.adas),
      color: signColorHex(m.sign) || (m.category === 'no_sign' ? '#333333'
        : m.category === 'autobahn' ? '#ff6600'
          : m.category === 'remark' ? '#00aa00' : '#0b6bcb'),
      verdict: markerVerdict(m),
      ovr: !!m.verdictOverride,
      seg: segInfo.has(m.id)
        ? { len: Math.round(segInfo.get(m.id).length_m),
          closed: segInfo.get(m.id).closed, role: segInfo.get(m.id).role }
        : null,
    })),
  };
  for (const s of stats.segments) {
    const coords = track.slice(s.i0, Math.max(s.i1 + 1, s.i0 + 2))
      .map(p => [+p.lat.toFixed(6), +p.lon.toFixed(6)]);
    const lengthTxt = formatLength(s.length_m);
    data.segments.push({
      coords,
      name: s.closed ? `Mismatch \u2264 ${lengthTxt}` : `Miss \u2265 ${lengthTxt}`,
    });
  }
  return data;
}

/**
 * Build the self-contained dashboard HTML for one session.
 * `meta`: {name, startedAt, endedAt, fixCount, connInfo}
 */
export async function buildDashboardHtml({ sessionName, startedAt, endedAt, track,
  markers, stats, connInfo }) {
  const [leafletCss, leafletJs] = await Promise.all([
    vendorText('../vendor/leaflet.css'),
    vendorText('../vendor/leaflet.js'),
  ]);
  const data = buildPieces(track, markers, stats);
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  const durS = Math.max(0, Math.round(((endedAt || Date.now())
    - (startedAt || Date.now())) / 1000));
  const chips = [
    `<span class="chip"><b>${stats.fixCount}</b> fixes</span>`,
    `<span class="chip"><b>${formatLength(stats.distanceM)}</b> track</span>`,
    `<span class="chip"><b>${markers.length}</b> markers</span>`,
    `<span class="chip"><b>${stats.segments.length}</b> mismatch seg.</span>`,
    stats.medianAcc !== null
      ? `<span class="chip">accuracy <b>\u00b1${Math.round(stats.medianAcc)} m</b></span>` : '',
    stats.position
      ? `<span class="chip">position <b>${escapeHtml(POSITION_LABELS[stats.position.source]
        || stats.position.source)}</b></span>` : '',
  ].join('');

  const bucketRows = MISMATCH_BUCKETS
    .filter(b => stats.buckets.has(b))
    .map(b => {
      const v = stats.buckets.get(b);
      return `<li><span>${b}</span><span>${v.count} \u00b7 ${formatLength(v.length)}</span></li>`;
    }).join('');

  const categoryOptions = [...new Set(markers.map(m => m.category))]
    .map(c => `<option value="${c}">${c.replaceAll('_', ' ')}</option>`).join('');

  const inlineHead = leafletCss
    ? `<style>${leafletCss}</style>`
    : '<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">';
  const inlineScript = leafletJs
    ? `<script>${leafletJs}</script>`
    : '<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(sessionName)} - GPS Logger dashboard</title>
${inlineHead}
<style>${CSS}${DARK_CSS}</style>
</head>
<body>
<header>
  <div><h1>${escapeHtml(sessionName)}</h1>
  <div class="sub">${escapeHtml(connInfo || 'Mobile GNSS (Geolocation API)')} &middot;
  ${fmtLocal(startedAt)} \u2013 ${fmtLocal(endedAt)} local &middot;
  ${fmtClock(durS * 1000)}</div></div>
  <div class="chips">${chips}</div>
</header>
<main>
  <div id="map"></div>
  <aside>
    <div class="stats">
      <div class="stat"><div class="k">Distance</div><div class="v">${formatLength(stats.distanceM)}</div></div>
      <div class="stat"><div class="k">Duration</div><div class="v">${fmtClock(durS * 1000)}</div></div>
      <div class="stat"><div class="k">Reports scored</div><div class="v">${stats.matched + stats.mismatched}</div></div>
      <div class="stat"><div class="k">Mismatched</div><div class="v">${stats.mismatched}${stats.matched + stats.mismatched
        ? ` <span style="font-size:12px;color:#5c6b76">(${(100 * stats.mismatched / (stats.matched + stats.mismatched)).toFixed(1)}%)</span>` : ''}</div></div>
    </div>
    <div class="mismatch-card">
      <b>${stats.segments.length} mismatch segment(s)</b>, total ${formatLength(stats.totalMismatchM)}.
      Segment lengths are upper bounds on the ADAS display latency.
      <ul class="bars">${bucketRows || '<li><span>No mismatch segments</span><span></span></li>'}</ul>
    </div>
    <div class="controls">
      <select id="filter"><option value="all">All categories</option>${categoryOptions}</select>
      <span class="count" id="shown"></span>
    </div>
    <table>
      <thead><tr><th>Time (local / UTC)</th><th>Marker</th><th>Verdict</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
  </aside>
</main>
${inlineScript}
<script>window.__GPS_DATA__ = ${json};</script>
<script>${VIEWER_JS}</script>
</body>
</html>`;
}
