// ─── StayLog — shared helpers (v81) ─────────────────────────────────────────
// One copy of what app.js, cloud.js, sync.js and backup.js each used to keep
// their own of. Loaded first in index.html, cached by sw.js. No state of its
// own beyond the phone's device id in localStorage.
(function () {
  'use strict';
  const pad = n => String(n).padStart(2, '0');

  // The phone's own calendar date, YYYY-MM-DD. Never toISOString(): that is
  // UTC, a day behind in India between midnight and 5:30 AM.
  const localDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const localToday = () => localDay(new Date());

  // New ids: random UUIDs (v60). The fallback is only for a browser without
  // crypto.randomUUID (very old iOS); it is unique enough for one phone.
  const newId = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2);

  // This phone's id (staylog_device), made once and kept. sync_status records
  // it; a phone's own alerts name it.
  const DEVICE_KEY = 'staylog_device';
  function deviceId() {
    try { let d = localStorage.getItem(DEVICE_KEY); if (!d) { d = newId(); localStorage.setItem(DEVICE_KEY, d); } return d; }
    catch { return 'unknown'; }
  }
  // How sync_status names this device (shown to the owner: "iPhone").
  const deviceLabel = () => { const ua = navigator.userAgent || '';
    return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : 'this browser'; };
  // What to call this device in a sentence: "this iPhone", "this phone" (v70).
  const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const deviceWord = () => /iPad/.test(navigator.userAgent) ? 'iPad' : isIOS() ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'phone' : 'device';

  // bytes ⇄ base64 (in chunks, so a large backup does not overflow the stack)
  function b64(buf) {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf); let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  const unb64 = s => Uint8Array.from(atob(String(s || '')), c => c.charCodeAt(0));
  // the URL-safe form, without padding (invite codes, WebAuthn, VAPID keys)
  const b64url = buf => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64url = s => { s = String(s || ''); return unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)); };

  // Is the new model (the `stay` schema, sync.js) active on this phone? The
  // one test for it everywhere. Answers the account it is active for, or null,
  // so it reads as true / false too.
  const inNewModel = () => {
    const Y = window.StayLogSync;
    if (!Y || !Y.isActive || !Y.isActive()) return null;
    const m = Y.model && Y.model();
    return (m && m.account) || null;
  };

  window.StayLogUtil = { localDay, localToday, newId, deviceId, deviceLabel, deviceWord, isIOS, b64, unb64, b64url, unb64url, inNewModel };
})();
