/*
 * IndexedDB persistence: sessions, raw fixes and the append-only event log.
 *
 * The fix stream and the event stream are the raw layer - they are never
 * rewritten during a session, so a reload or crash can resume/replay exactly
 * like the desktop tool's .txt + _events.jsonl pair. KML/CSV/summary/dashboard
 * are regenerated from this data.
 */

import { applyMarkerEdit } from './core.js?v=1.0.21';

const DB_NAME = 'gps-sign-logger';
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is not available in this browser.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sessions')) {
        db.createObjectStore('sessions', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('fixes')) {
        const fixes = db.createObjectStore('fixes', { keyPath: 'id' });
        fixes.createIndex('sessionId', 'sessionId');
      }
      if (!db.objectStoreNames.contains('events')) {
        const events = db.createObjectStore('events', { keyPath: 'id' });
        events.createIndex('sessionId', 'sessionId');
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(db, store, mode) {
  return db.transaction(store, mode).objectStore(store);
}

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function getAllBySession(db, storeName, sessionId) {
  const idx = tx(db, storeName, 'readonly').index('sessionId');
  return request(idx.getAll(IDBKeyRange.only(sessionId)));
}

async function addRecord(storeName, value) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const t = db.transaction(storeName, 'readwrite');
    t.objectStore(storeName).put(value);
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const store = {
  async listSessions() {
    const db = await openDb();
    const all = await request(tx(db, 'sessions', 'readonly').getAll());
    return all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  },

  async getSession(id) {
    const db = await openDb();
    return request(tx(db, 'sessions', 'readonly').get(id));
  },

  async putSession(session) {
    await addRecord('sessions', session);
  },

  async deleteSession(id) {
    const db = await openDb();
    for (const storeName of ['fixes', 'events']) {
      await new Promise((resolve, reject) => {
        const t = db.transaction(storeName, 'readwrite');
        const idx = t.objectStore(storeName).index('sessionId');
        const cursorReq = idx.openKeyCursor(IDBKeyRange.only(id));
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            t.objectStore(storeName).delete(cursor.primaryKey);
            cursor.continue();
          }
        };
        t.oncomplete = resolve;
        t.onerror = () => reject(t.error);
      });
    }
    await new Promise((resolve, reject) => {
      const t = db.transaction('sessions', 'readwrite');
      t.objectStore('sessions').delete(id);
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
    });
  },

  async getFixes(sessionId) {
    const db = await openDb();
    const rows = await getAllBySession(db, 'fixes', sessionId);
    return rows.sort((a, b) => a.seq - b.seq);
  },

  async getEvents(sessionId) {
    const db = await openDb();
    const rows = await getAllBySession(db, 'events', sessionId);
    return rows.sort((a, b) => a.seq - b.seq);
  },

  async appendFix(fix) {
    await addRecord('fixes', {
      ...fix,
      id: `${fix.sessionId}|${String(fix.seq).padStart(8, '0')}`,
    });
  },

  async appendEvent(ev) {
    await addRecord('events', {
      ...ev,
      id: `${ev.sessionId}|${String(ev.seq).padStart(8, '0')}`,
    });
  },

  async getMeta(key, fallback = null) {
    const db = await openDb();
    const row = await request(tx(db, 'meta', 'readonly').get(key));
    return row ? row.value : fallback;
  },

  async setMeta(key, value) {
    await addRecord('meta', { key, value });
  },

  async clearAll() {
    const db = await openDb();
    for (const name of ['sessions', 'fixes', 'events', 'meta']) {
      await new Promise((resolve, reject) => {
        const t = db.transaction(name, 'readwrite');
        t.objectStore(name).clear();
        t.oncomplete = resolve;
        t.onerror = () => reject(t.error);
      });
    }
  },
};

/**
 * Replay the append-only event log into the current marker list. Mirrors the
 * desktop replay: add pushes, undo removes the marker it references (or the
 * last one for older logs without an id), clear_all empties the list, and
 * edit applies a patch (sign / adas / remark / manual verdict override) to
 * the marker it references - the raw capture is never rewritten.
 */
export function replayMarkers(events) {
  const markers = [];
  for (const ev of events) {
    if (ev.type === 'add' && ev.marker) {
      markers.push(ev.marker);
    } else if (ev.type === 'undo') {
      if (ev.markerId) {
        const i = markers.findIndex(m => m.id === ev.markerId);
        if (i >= 0) markers.splice(i, 1);
      } else {
        markers.pop();
      }
    } else if (ev.type === 'clear_all') {
      markers.length = 0;
    } else if (ev.type === 'edit' && ev.markerId && ev.patch) {
      const m = markers.find(x => x.id === ev.markerId);
      if (m) applyMarkerEdit(m, ev.patch);
    }
  }
  return markers;
}

/** Derive the mappable track from raw fixes (drops jumps/poor fixes). */
export function deriveTrack(fixes) {
  return fixes
    .filter(f => !f.jump && !f.poor)
    .map(f => ({ lat: f.lat, lon: f.lon, alt: f.alt, t: f.t, acc: f.acc }))
    .sort((a, b) => a.t - b.t);
}
