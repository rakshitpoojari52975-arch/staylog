/* The Edge Functions are single files with no imports (so each pastes into
   the dashboard), so a few helpers are copied between them. This test fails
   if a copy drifts from the others:
     - v80: sameText, the constant-time compare every secret goes through
       (notify, ical-sync and billing; no other compare of a secret in them)
     - v81: CORS and json (all five functions); the REST client, fnv,
       icalBookingId and inPool (notify and ical-sync; fnv and icalBookingId
       also as cloud.js has them, which makes the same booking ids). */
const fs = require('fs'), path = require('path');
const F = n => fs.readFileSync(path.join(__dirname, '..', 'supabase', 'functions', n, 'index.ts'), 'utf8');
let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (info !== undefined ? '  → ' + JSON.stringify(info) : '')); } };

// The text of a top-level declaration, from its first line to the closing line at column 0.
function decl(src, re) {
  const m = re.exec(src); if (!m) return null;
  const lines = src.slice(m.index).split('\n'), out = [];
  for (const l of lines) { out.push(l); if (out.length > 1 && /^[}\]]/.test(l)) break; if (out.length === 1 && /;\s*$/.test(l)) break; }
  return out.join('\n');
}
const src = { notify: F('notify'), 'ical-sync': F('ical-sync'), billing: F('billing') };

console.log('\n— sameText, the one compare for secrets —');
const st = Object.fromEntries(Object.entries(src).map(([k, s]) => [k, decl(s, /^export function sameText\(/m)]));
ok('every function has it', Object.values(st).every(Boolean), Object.keys(st).filter(k => !st[k]));
ok('…word for word the same', new Set(Object.values(st)).size === 1);
ok('no other compare of a secret (sameSecret is gone)', Object.values(src).every(s => !/sameSecret/.test(s)));
ok('no secret compared with === or !==', Object.values(src).every(s => !/(SECRET|secret)[^\n]{0,40}(===|!==)|(===|!==)[^\n]{0,40}(SECRET\b|_SECRET)/.test(s.replace(/\/\/.*$/gm, ''))));
// and it works: equal, unequal, different lengths, empty
const fn = new Function(st.billing.replace(/^export /, '').replace(/: string/g, '').replace(/\): boolean/, ')') + '; return sameText;')();
ok('it compares: equal / unequal / different lengths / empty against something',
  fn('abc', 'abc') && !fn('abc', 'abd') && !fn('abc', 'abcd') && !fn('', 'x') && fn('ñ', 'ñ'));
ok('a missing secret is refused before comparing (empty = empty would match)',
  /!env\.PUSH_CRON_SECRET \|\| !sameText/.test(src.notify) && /secret && sameText\(given, secret\)/.test(src['ical-sync'])
  && /!env\.PUSH_CRON_SECRET \|\| !sameText/.test(src.billing));

console.log('\n— the other copied helpers (v81) —');
const all = { ...src, 'staff-login': F('staff-login'), 'team-invite': F('team-invite') };
// a block from the line matching `start` to the first line (after it) matching `end`, inclusive
function block(text, start, end) {
  const lines = text.split('\n'); const i = lines.findIndex(l => start.test(l)); if (i < 0) return null;
  for (let j = i; j < lines.length; j++) if (end.test(lines[j]) && (j > i || end === ONE)) return lines.slice(i, j + 1).join('\n');
  return null;
}
const ONE = /$/;
const same = (name, files, start, end, norm = x => x) => {
  const got = Object.fromEntries(files.map(f => [f, block(all[f], start, end)]));
  const missing = files.filter(f => !got[f]);
  ok(`${name}: in ${files.join(', ')}`, !missing.length, missing);
  ok(`${name}: word for word the same`, !missing.length && new Set(files.map(f => norm(got[f]))).size === 1,
    missing.length ? undefined : files.map(f => f + ': ' + norm(got[f]).length + ' chars'));
};
const FIVE = ['notify', 'ical-sync', 'billing', 'staff-login', 'team-invite'];
same('CORS', FIVE, /^const CORS: Record<string, string> = \{$/, /^\};$/);
same('json', FIVE, /^const json = \(body: unknown, status = 200\) =>$/, /^  new Response\(/);
same('the REST client', ['notify', 'ical-sync'], /^  const base = String\(env\.SUPABASE_URL/, /^  \};$/);
same('fnv', ['notify', 'ical-sync'], /^export function fnv\(str, seed\) \{$/, /^\}$/);
same('icalBookingId', ['notify', 'ical-sync'], /^export const icalBookingId = /, ONE);
same('inPool', ['notify', 'ical-sync'], /^export async function inPool</, /^\}$/);
{ const cloud = fs.readFileSync(path.join(__dirname, '..', 'cloud.js'), 'utf8');
  const dedent = t => (t || '').split('\n').map(l => l.replace(/^  /, '')).join('\n');   // cloud.js is inside an IIFE
  const unexport = t => (t || '').replace(/^export /gm, '');
  const c = dedent(block(cloud, /^  function fnv\(str, seed\) \{$/, /^  \}$/)) + '\n' + dedent(block(cloud, /^  const icalBookingId = /, ONE));
  const n = unexport(block(src.notify, /^export function fnv\(str, seed\) \{$/, /^\}$/)) + '\n' + unexport(block(src.notify, /^export const icalBookingId = /, ONE));
  ok('fnv and icalBookingId as cloud.js has them (the same booking ids on the phone and the server)', c === n && c.length > 100); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
