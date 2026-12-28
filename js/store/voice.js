// The user's voice profile (Voice studio): one recording of their own
// voice, the consent they gave, and what the browser measured from it.
// It lives in a database of its own ("zecomposer-voice"), so the song
// library's database and its version are never touched. Nothing here is
// uploaded; only the user's own local AI server gets the take, and only
// when they ask for a real clone.
//
// Record: { id, createdAt, consent: { own: true, sentence, date },
//   take: Blob (audio/wav, mono), sampleRate, analysis }

const DB = 'zecomposer-voice';
const STORE = 'profile';
const KEY = 'current';
const VERSION = 1;
const ID_RE = /^[a-z0-9]{6,32}$/;

let dbp = null;
let memory = null; // fallback when IndexedDB is blocked (private mode)
let current; // undefined = not loaded yet, null = none
const listeners = new Set();
let channel = null;

function open() {
  if (memory) return Promise.resolve(null);
  if (!dbp) {
    dbp = new Promise((resolve) => {
      let req;
      try { req = indexedDB.open(DB, VERSION); } catch { memory = new Map(); resolve(null); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => {
        const db = req.result;
        // A newer version in another tab: let it upgrade.
        db.onversionchange = () => { db.close(); dbp = null; };
        resolve(db);
      };
      req.onerror = () => { memory = new Map(); resolve(null); };
      req.onblocked = () => { memory = new Map(); resolve(null); };
    });
  }
  return dbp;
}

function run(mode, fn) {
  return open().then((db) => {
    if (!db) return fn(null);
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      let out;
      const r = fn(t.objectStore(STORE));
      if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error || new Error('Storage error'));
      t.onabort = () => reject(t.error || new Error('Storage was full or blocked'));
    });
  });
}

function bus() {
  if (channel || typeof BroadcastChannel !== 'function') return channel;
  try {
    channel = new BroadcastChannel('zecomposer-voice');
    channel.unref?.(); // Node (tests): don't keep the process alive
    // Another tab saved or deleted the profile: read it again.
    channel.onmessage = () => { current = undefined; getVoiceProfile().then(notify, notify); };
  } catch { channel = null; }
  return channel;
}
function notify() { for (const fn of listeners) { try { fn(current ?? null); } catch { /* ignore */ } } }
function announce() { notify(); try { bus()?.postMessage('changed'); } catch { /* ignore */ } }

export function onVoiceChange(fn) { bus(); listeners.add(fn); return () => listeners.delete(fn); }

function valid(rec) {
  return !!rec && typeof rec === 'object' && typeof rec.id === 'string' && ID_RE.test(rec.id)
    && rec.take instanceof Blob && rec.analysis && typeof rec.analysis === 'object'
    && rec.consent?.own === true;
}

// The profile, or null. Cached after the first read.
export async function getVoiceProfile() {
  bus();
  if (current !== undefined) return current;
  let rec = null;
  try { rec = memory ? memory.get(KEY) : await run('readonly', (s) => s && s.get(KEY)); } catch { rec = null; }
  if (memory && !rec) rec = memory.get(KEY) || null;
  current = valid(rec) ? rec : null;
  return current;
}

// What is known without waiting: the profile's id, null for none, or
// undefined before the first read.
export function knownVoiceId() { return current === undefined ? undefined : current?.id || null; }

export function newVoiceId() {
  const a = new Uint8Array(8); crypto.getRandomValues(a);
  return 'v' + [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function saveVoiceProfile(rec) {
  if (!valid(rec)) throw new Error('This voice take is incomplete, so it was not saved.');
  const value = { id: rec.id, createdAt: rec.createdAt || Date.now(), consent: rec.consent, take: rec.take, sampleRate: rec.sampleRate, analysis: rec.analysis };
  try {
    if (memory) memory.set(KEY, value);
    else await run('readwrite', (s) => (s ? s.put(value, KEY) : (memory.set(KEY, value), null)));
  } catch (e) {
    throw new Error(/quota/i.test(String(e?.name || e?.message)) ? 'Your browser storage is full, so the voice take could not be saved.' : 'Could not save your voice: ' + (e?.message || e));
  }
  current = value;
  announce();
  return value;
}

export async function deleteVoiceProfile() {
  if (memory) memory.delete(KEY);
  else await run('readwrite', (s) => (s ? s.delete(KEY) : (memory.delete(KEY), null)));
  current = null;
  announce();
}

// For tests: forget the cached copy.
export function _resetVoiceCache() { current = undefined; }
