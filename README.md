# GPS Sign Logger (web)

**Live site: <https://cj-1981.github.io/gps-sign-logger/>** — every push to
`main` is deployed automatically by the `Deploy to GitHub Pages` workflow
(`.github/workflows/deploy-pages.yml`).

[![Deploy to GitHub Pages](https://github.com/CJ-1981/gps-sign-logger/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/CJ-1981/gps-sign-logger/actions/workflows/deploy-pages.yml)

A phone-based web version of the desktop **GPS Logger GUI** for recording
speed-sign ground truth during ADAS test drives.

Open the page on a phone, grant location access, and the app uses the phone's
GNSS as the position source. Tap **REPORT SIGN** at each sign, pick the StVO
sign and what the ADAS display showed, then export KML / markers CSV / summary
/ dashboard / raw JSONL. The sign taxonomy, ISA match/mismatch model, KML
folder structure and summary statistics are ported 1:1 from `gps_core.py`
(desktop v1.11.2), so outputs stay comparable with the Tkinter tool.

Everything runs in the browser: no backend, no account, no upload. Sessions are
kept in IndexedDB and survive a reload, a crash or a closed tab. Light and dark
themes follow the system preference and can be switched from the top bar; the
choice is persisted on the device.

---

## Screenshots

All phone views are 390×844; the session shown is the built-in demo drive
(Stuttgart loop with matching and mismatching reports).

| Home | Live logging |
|:---:|:---:|
| ![Home screen](screenshots/01-home-mobile.png) | ![Live logging with track and mismatch segment](screenshots/02-live-mobile.png) |
| Start / resume sessions, import raw logs | FIX status, speed, accuracy, live track (blue) with an open mismatch segment (red) |

| Sign sheet | ADAS sheet |
|:---:|:---:|
| ![Sign selection sheet](screenshots/03-sign-sheet-mobile.png) | ![ADAS display sheet](screenshots/04-adas-sheet-mobile.png) |
| Sign faces as icons: red ring = limit, grey stripes = end, ZONE wordmark for zones, blue squares for Autobahn/motor road; plus no sign | What the display showed, as the cluster would show it: limit faces 5-130, struck disc = none, Z282 face = unlimited, or Skip |

| Live, landscape phone | Review |
|:---:|:---:|
| ![Live screen on a landscape phone](screenshots/05-live-landscape.png) | ![Review screen with stats and map](screenshots/06-review-mobile.png) |
| Compact layout keeps the map usable at 390 px height | Session stats, track + mismatch segments, marker table with verdicts |

| Review: exports | Exported dashboard report (desktop) |
|:---:|:---:|
| ![Review export buttons](screenshots/07-review-export-mobile.png) | ![Standalone dashboard export](screenshots/08-dashboard-desktop.png) |
| KML, markers CSV, summary, dashboard HTML, raw JSONL, share-all | Self-contained offline report: map, stats, bucket table, filterable markers |

Dark theme (follows the system preference; toggle in the top bar, choice persisted):

| Home (dark) | Live (dark) | Sign sheet (dark) |
|:---:|:---:|:---:|
| ![Home in dark theme](screenshots/09-home-dark.png) | ![Live logging in dark theme](screenshots/10-live-dark.png) | ![Sign sheet in dark theme](screenshots/11-sign-sheet-dark.png) |

---

## Deploy to GitHub Pages

In this repository deployment is automatic: pushing to `main` runs
`.github/workflows/deploy-pages.yml` (syntax check → stage `_site/` →
upload + deploy Pages artifact). To publish your own copy instead:

1. Create a repository (e.g. `gps-sign-logger`).
2. Copy the **contents of this repository** (including `.github/`) to the
   repository root — or simply fork it.
3. Commit and push.
4. GitHub → **Settings → Pages** → *Source*: **GitHub Actions** — the bundled
   workflow deploys on every push. (Only if you deleted `.github/`, use
   *Deploy from a branch* with `main` / `/ (root)` instead.)
5. Open the published HTTPS URL on the phone. On iOS/Android use
   **Share → Add to Home Screen** to install it as a PWA.

GitHub Pages serves HTTPS, which is required for geolocation. Relative URLs are
used throughout, so a project subpath (`https://user.github.io/repo/`) works
without configuration.

Asset URLs carry a `?v=` cache-busting version and the service worker a
`VERSION` string. **Bump both together on every deploy** — the `?v=` appears in
`index.html`, in the `sw.js` precache list **and in the ES-module import
specifiers inside `js/app.js` / `js/dashboard.js` / `js/storage.js`** (`zip.js`
and `core.js` imports count too) (a fresh `app.js` must
never link a stale `core.js` from the HTTP cache). Without the bump, a
previously installed service worker may serve stale assets for one extra
navigation.

> If the repository is private, Pages availability depends on your GitHub plan.
> The published site itself may still be public; the code contains no data.

## Run locally

```bash
python -m http.server 8000   # from the repository root
# open http://localhost:8000
```

`localhost` counts as a secure context, so geolocation works. Opening
`index.html` via `file://` is not supported (service worker and, in some
browsers, geolocation are blocked).

Useful query parameters:

| Parameter | Effect |
|---|---|
| `?demo=1` | start the simulated drive immediately |
| `?notiles=1` | disable OpenStreetMap tiles (no map requests; track still drawn) |

The **Try a demo drive** button needs no GPS and is the fastest way to see the
whole workflow (about 48 s; it contains matching and mismatching reports, a
miss, and a remark).

## Using it on a test drive

1. Open the page while still on Wi-Fi (the app shell is cached for offline use).
2. Enter a session name (default is `gps_YY-MM-DD-HHMMSS`), press
   **Start logging**, allow location.
3. Wait for the pill to turn green **FIX OK**. Position, accuracy and speed are
   live; the map follows the vehicle (tap ◎ to toggle follow).
4. At each sign press **REPORT SIGN** (position is snapshotted at that moment),
   pick the sign, then pick the ADAS value - **none**, **unlimited**, a number,
   or **Skip**. Notes can be added on either step and are stored together.
5. **Stop logging** → review screen with stats, map (red mismatch segments),
   marker table and exports. **ZIP all** produces one archive (shared via the
   system share sheet on phones, downloaded as a single file elsewhere).

### Keyboard (desktop or a Bluetooth keyboard)

| Keys | Action |
|---|---|
| `50` + Enter | limit 50 (Z274-50) |
| `50` + Shift+Enter | end of 50 (Z278-50) |
| `10/20/30` + Ctrl+Enter | zone begin (Z274.1) |
| `10/20/30` + Ctrl+Shift+Enter | zone end (Z274.2) |
| `U` + Enter | end of all restrictions (Z282) |
| `B` / Shift+B + Enter | Autobahn begin / end (Z330.1/.2) |
| `K` / Shift+K + Enter | motor road begin / end (Z331.1/.2) |
| `N` + Enter | no sign (phantom-limit check) |
| `M` | remark |
| `R` | report sign |
| `Ctrl+Z` | undo last marker |
| `F1` | help |

In the ADAS sheet: value + Enter, `N` none, `U` unlimited, `Esc` = Skip
(marker kept without an ADAS value). In the sign sheet, `Esc` cancels the
capture. Browser-reserved combinations such as `Ctrl+R` and `F5` are NOT used.
The pending key buffer is shown in the status bar and clears after 3 s.

## Outputs

All derived files are generated on export from the raw layer; **ZIP all**
packs the five files into a single `<name>_exports.zip` (deflated in the
browser, no third-party code) and shares or downloads it as one item:

| File | Content |
|---|---|
| `<name>.kml` | Track (blue), red mismatch segments in length-bucket folders, markers grouped by category, embedded flat PNG icons. Same structure as the desktop KML. |
| `<name>_markers.csv` | Desktop's 14 columns plus a trailing `accuracy_m` column; `hdop`/`sats` stay empty (not exposed by the browser). |
| `<name>_summary.txt` | Same layout as the desktop summary (duration, distance, marker counts, ISA statistics, latency buckets, confusion pairs). |
| `<name>_dashboard.html` | Self-contained offline dashboard (Leaflet inlined) with map, stats, filterable marker table and popups. The map background carries the session's OSM tiles **embedded as data URIs** (harvested from the app's tile cache / one CORS pass at export time), so the report renders with a full map from `file://` and offline - opening it locally no longer triggers OSM's Referer-based "access blocked" tiles. Without embedded tiles a `file://` report shows the vector data on a plain background and a note. |
| `<name>_raw.jsonl` | Portable raw layer: one session record, then fixes and events. Import it with **Import raw…** to rebuild every derived file with the current logic. |

Mismatch semantics are unchanged: a `mismatch` report opens a red segment; the
next `match` closes it; an open segment at the end is a **miss**. Segment
lengths are upper bounds on the ADAS display latency.

### Marker editing and manual verdict override

Every marker row in the session viewer has a pencil button opening an edit
sheet: sign, ADAS display value, remark and an optional **verdict override**
(Auto / Match / Mismatch). Below *Save changes* a **Delete marker** button
removes the marker permanently after a confirmation that warns it is
irreversible (recorded in the raw log as a targeted undo). The override forces the verdict regardless of the
ISA model - overrides are shown with a `*` on the badge and "manual" in the
dashboard, and they feed into segments, stats and mismatch filters exactly
like model verdicts.

Edits are stored as append-only `edit` events in the raw layer (the original
capture is never rewritten), so they survive reloads and crashes and appear
in `<name>_raw.jsonl`. All derived exports reflect them: rebuilt labels and
categories, CSV `verdict_override` column, KML `Verdict override:` line,
summary `Manual verdict overrides:` count, dashboard badges. Editing also
works while a session is still recording.

### Position source classification

The live status chip (and the review/dashboard/summary) classify the position
source from the recorded accuracies:

| Chip | Meaning |
|---|---|
| `phone GNSS` | normal phone fix, typically ±5–15 m |
| `ext GNSS?` | sustained sub-meter accuracy (< 1 m over ≥ 5 fixes) — an external receiver or an Android mock-location provider, e.g. a Bluetooth RTK unit |
| `coarse fix` | median accuracy ≥ 50 m — network-level position, no GNSS-quality fix |

The detected source is stored per session (`positionSource` in the raw session
record and in IndexedDB) and printed as a `Position:` line in
`<name>_summary.txt`. It is a heuristic on accuracy, not a provenance proof —
document externally sourced sessions in the session name or a remark.

## Data, persistence and recovery

IndexedDB stores four things:

- `sessions` - name, timestamps, counts, status (`active` / `ended`);
- `fixes` - append-only position stream (1 Hz, with accuracy; jumps/outliers
  flagged and excluded from the derived track);
- `events` - append-only log of `session_start`, `add`, `undo`, `clear_all`,
  `edit` (marker patches incl. verdict overrides), `session_end`, each
  carrying the full marker;
- `meta` - small preferences/bookkeeping.

Markers on screen are a replay of the event log, exactly like the desktop tool
replays `_events.jsonl`. If the page is reloaded or crashes mid-session, the
active session appears under **Recent sessions** with an `active` tag; open it
and press **Resume logging**. New fixes continue in the same session.

While recording, a Web Lock prevents a second tab from starting/resuming a
session in parallel.

Sessions can be renamed with the pencil button in the session list or in the
review header; the name drives export file names, the KML document name and
the report titles.

### Importing desktop sessions

**Import…** accepts the desktop tool's `*_events.jsonl` directly; select the
matching raw `*.txt` NMEA log together with it (multi-select) and the track is
rebuilt from RMC/GGA sentences, so segments, distances and the map work like
on a phone session. Files are classified by content:

| Selection | Result |
|---|---|
| `*_events.jsonl` + `*.txt` | full session: markers, track, mismatch analysis, all exports |
| `*_events.jsonl` only | markers and verdicts, no track (segments/distance empty) |
| web `<name>_raw.jsonl` | web session import (as before) |
| `*.txt` only | rejected with a hint (add the events file) |

Desktop markers keep their HDOP/sats values (shown in CSV `hdop`/`sats`,
KML "Fix quality" line); `undo`/`clear_all` replay identically. Imported
sessions show `desktop-import` as source and can be edited, filtered and
exported like any web session.

### Raw JSONL schema

```json
{"type":"session","version":1,"id":"...","name":"...","startedAt":0,"endedAt":0,"status":"ended"}
{"type":"fix","seq":1,"t":0,"lat":0.0,"lon":0.0,"acc":7,"alt":320,"speed":12.5,"heading":90}
{"type":"event","event":"add","seq":1,"marker":{...},"t":0,"lat":0.0,"lon":0.0,"adas":50}
```

Internal IndexedDB keys are not written to the raw file; import assigns fresh
keys and re-runs the replay.

## Browser support and permissions

| Feature | Support |
|---|---|
| Phone GNSS (`navigator.geolocation`) | iOS Safari 15+, Chrome/Edge/Firefox on Android |
| Install to home screen (PWA) | iOS/Android/desktop; app shell cached by a service worker |
| Wake lock (keep screen on) | Chrome/Edge, Safari 16.4+; silently skipped elsewhere |
| Share files | mobile Safari/Chrome; desktop falls back to downloads |
| Web Locks (one-tab guard) | Chromium, Safari 15.4+; skipped elsewhere |

Location requires HTTPS (or `localhost`) and a user gesture - the Start button.
If the permission is blocked, the pill turns **NO PERMISSION** and a toast
explains how to retry; the app never fabricates a position.

## Keeping the phone awake during a drive

While a session is recording, the app combines two keep-awake mechanisms:

| Mechanism | Effect |
|---|---|
| Screen wake lock (`navigator.wakeLock`) | Display does not auto-lock while the page is visible; re-acquired automatically when the tab becomes visible again |
| Silent media playback (looping silent WAV + `MediaMetadata`) | Marks the tab as media playback: Android Chrome exempts playing tabs from intensive throttling/freezing and shows a *Recording GPS session* notification; iOS Safari keeps the page process alive across app switches. If the car head unit or your music takes audio focus, the silent track yields (a toast explains) instead of fighting for focus; switch it off on the start screen if your head unit reacts to the phantom media source |

Operating-system limits no web page can override:

- **iOS** delivers no web geolocation while Safari is backgrounded or the
  screen is locked - even during media playback. For the drive, set
  *Settings → Display & Brightness → Auto-Lock → Never* (or use Guided
  Access) and keep Safari in front.
- **Android** battery optimization can still restrict the browser: set the
  browser to *Unrestricted* battery use; *Developer options → Stay awake*
  keeps the screen on while charging. Charger + mount is the recommended
  test setup.
- **True background logging** (screen off, app switched away) requires a
  native shell - e.g. a Capacitor or TWA wrapper with a foreground location
  service. It is not possible in a browser tab.

If the OS suspends the tab anyway, nothing is lost: every fix and event is
already in IndexedDB, and the active session can be resumed from **Recent
sessions**.

## CarPlay and Android Auto

Connecting to a head unit does not change the logging itself, but a few things
are worth knowing:

- The app is **never projected to the car display** - CarPlay/Android Auto only
  expose certified native app categories (navigation, media, messaging). The
  phone stays the control device: co-driver, mount, or a Bluetooth keyboard.
- A USB connection charges the phone, which pairs well with Android's
  *Stay awake* developer option; wireless CarPlay/AA provides no power.
- The silent keep-alive track appears on the head unit as a media source
  (*Recording GPS session*). Some head units auto-select the last active
  session on connect - you then hear silence. If your car reacts badly to the
  phantom source, untick **Silent media keep-alive** on the start screen; the
  wake lock plus foreground operation still protect the recording.
- Playing your own music through the car hands audio focus to it and pauses
  the silent track: the keep-alive yields (a toast explains), while logging
  continues unaffected as long as the browser stays in front with the screen
  on. The app never fights the head unit for audio focus.
- On iOS, moving *the phone's* Safari to the background stops web geolocation
  as usual (head-unit activity does not); **Resume** picks the session back up
  without losing data.

## Differences from the desktop tool

- **Position source** is the phone's GNSS, not a USB NMEA receiver. There is no
  raw NMEA log; the raw layer is the fix stream instead.
- **Accuracy** is typically 5–15 m (worse than a good USB receiver). Every
  marker stores the fix accuracy, and the app refuses captures when the fix is
  older than 5 s or worse than 150 m. Plan sign spacing accordingly.
- **No HDOP/satellite count** from the browser; the CSV/KML report accuracy.
- **Time bases:** the browser has no GPS UTC time, so local and UTC columns are
  both derived from the device clock (plus the fix timestamp). The desktop tool
  used the receiver's RTC for UTC.
- **No NMEA parsing / serial reconnect / remote-key learning / campaign merge**
  (the touch UI replaces the Bluetooth remote; multi-session merge is not
  implemented in the web version).
- **Verdict delta vs desktop 1.11.2:** an ADAS display showing `unlimited` at an
  end-of-limit sign (Z278 / Z274.2) or at a *no sign* report is scored
  **neutral** (blue track, not scored) instead of a mismatch - showing "no
  limit" there is not a fault. `none` still counts as match (closes a mismatch
  segment), and limit signs still expect their exact value (`unlimited` where
  50 applies stays a mismatch). Value-less signs (Z282/Z330/Z331) remain
  neutral as on desktop.
- **Background tabs are throttled** by mobile browsers, and some phones pause
  location when the screen locks. Keep the page in the foreground during a
  drive; the wake lock helps where supported. This is also why the demo drive
  can appear to stall in a background tab.

## Privacy

Positions and markers never leave the device. The only network requests are:

- the static app files (GitHub Pages or your own server);
- OpenStreetMap tiles while the map is visible - these reveal the approximate
  area being viewed to the tile server. Use `?notiles=1` when tile requests are
  not acceptable; track recording and exports are unaffected.

No analytics, no telemetry, no third-party scripts at runtime (Leaflet is
vendored locally).

## Repository layout

The repository root **is** the deployable site (GitHub Pages serves it from
`main` via the workflow; nothing is built):

```
.
  .github/workflows/deploy-pages.yml  CI: syntax check + Pages deploy per push
  index.html            screens, sheets, help
  styles.css            mobile-first UI
  js/app.js             UI, geolocation, session state, maps, exports
  js/core.js            port of gps_core.py (sign model, KML/CSV/summary, raw)
  js/storage.js         IndexedDB + event replay + track derivation
  js/dashboard.js       standalone dashboard export
  sw.js                 offline app shell + tile cache
  manifest.webmanifest  PWA metadata
  vendor/               Leaflet 1.9.4 (local copy)
  icons/                PWA/apple-touch/favicon PNGs
  screenshots/          README images (excluded from the Pages artifact)
  .nojekyll             disables Jekyll processing on Pages
  .gitattributes        keeps LF line endings across platforms
```

Development tools that are deliberately **not** part of this repository live
next to the desktop tooling (`scripts/gps_logger/` in the private workspace):
`make_webapp_icons.py` regenerates `icons/`, and `webapp_test/check_core.mjs`
vs `check_core.py` score an identical synthetic drive with the JS core and the
desktop `gps_core.py` (same verdicts, distance, segment indices/lengths/
buckets). The CI workflow runs `node --check` on every module on each push.

## Version

One release number is repeated in four places and must be bumped together:
`APP_VERSION` in `js/core.js` (rendered into the home footer at boot), the
`?v=` asset version in `index.html`, the `?v=` module-import specifiers in
`js/app.js` / `js/dashboard.js` plus the `sw.js` precache list, and `VERSION`
in `sw.js` (cache name). Current: **1.0.10-web**; sign/mismatch model ported
from desktop `1.11.2`.
