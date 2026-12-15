// Run with: node --test tests/*.test.mjs   (fictive data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

test('a landing later than now, kept in the browser from a wrong airline reading, is forgotten', async () => {
  const store = {};
  globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  globalThis.AngaLiveCore = require('../js/live-core.js');
  const RU = globalThis.AngaRules = require('../js/rules.js');
  const now = RU.clock.now(), pad = n => String(n).padStart(2, '0');
  const iso = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  const nm = now.getHours() * 60 + now.getMinutes();
  if (nm > 1440 - 120) return; // too close to midnight for a landing "later than now" on the same day
  store.anga_live_state = JSON.stringify({ day: now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate(),
    flights: { f1: { landedAt: nm + 90, eta: nm + 90, landedBy: 'adb', confidence: 'landed', airborneSeen: true } } });
  const realTimeout = globalThis.setTimeout; // live tracking reschedules itself: its timers must not keep the test alive
  globalThis.setTimeout = (fn, ms) => { const t = realTimeout(fn, ms); if (t && t.unref) t.unref(); return t; };
  new Function(fs.readFileSync(new URL('../js/live.js', import.meta.url), 'utf8'))();
  const f = { id: 'f1', flight: 'ZZ92', eta: '00:10', etd: '23:50', plan: {}, days: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    adb: { date: iso, arrStatus: 'Arrived', arrSched: iso + ' 00:10', arrRevised: iso + ' 00:04', arrActual: '', checkedAt: iso + ' 00:30' } };
  globalThis.AngaLive.start({ setting: (k, d) => d, get: () => ({ flights: [f] }), onChange() {} }, {});
  await new Promise(r => realTimeout(r, 50));
  globalThis.setTimeout = realTimeout;
  const v = globalThis.AngaLive.forFlight(f);
  assert.notEqual(v.level, 'landed');
  assert.equal(v.eta, 4); // the airline revised time
  assert.equal(globalThis.AngaLive.airlineAt(), iso + ' 00:30'); // latest airline read: the top bar stays Live on it
});

test('tracking API refusing everything (429): landings and take-offs already read from the Sheet are still shown', async () => {
  const store = {};
  globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  globalThis.AngaLiveCore = require('../js/live-core.js');
  const RU = globalThis.AngaRules = require('../js/rules.js');
  const now = RU.clock.now(), pad = n => String(n).padStart(2, '0');
  const iso = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  const nm = now.getHours() * 60 + now.getMinutes();
  if (nm < 120) return; // too close to midnight for a landing earlier today
  const m2t = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  const eta = m2t(nm - 60), landed = m2t(nm - 50), etd = m2t(nm - 30), took = m2t(nm - 20);
  const etd3 = m2t(Math.min(nm + 30, 1439)), took3 = m2t(nm - 60); // taken off 90 min before its ETD: another aircraft
  const f1 = { id: 'f1', flight: 'ZZ10', eta, etd: '23:59', plan: {}, days: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] };
  const f2 = { id: 'f2', flight: 'ZZ20', eta: null, etd, plan: {}, days: f1.days };
  const f3 = { id: 'f3', flight: 'ZZ30', eta: null, etd: etd3, plan: {}, days: f1.days };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({
    cs: {}, point: null, routes: {}, errors: [{ id: 'ZZA10', status: 429 }, { id: 'ZZA20', status: 429 }],
    today: { date: iso, arr: { ['ZZ10|' + eta]: landed }, dep: { ['ZZ20|' + etd]: { at: took, day: iso, est: false }, ['ZZ30|' + etd3]: { at: took3, day: iso, est: true } } },
  }) });
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => { const t = realTimeout(fn, ms); if (t && t.unref) t.unref(); return t; };
  new Function(fs.readFileSync(new URL('../js/live.js', import.meta.url), 'utf8'))();
  const settings = { LIVE_RELAY_URL: 'https://relay.test/exec' };
  globalThis.AngaLive.start({ setting: (k, d) => (settings[k] ?? d), get: () => ({ flights: [f1, f2, f3] }), onChange() {}, icaoPrefixes: () => ({ ZZ: 'ZZA' }), unit: 'T' }, {});
  await new Promise(r => realTimeout(r, 50));
  globalThis.setTimeout = realTimeout;
  assert.equal(globalThis.AngaLive.status().state, 'fallback');
  const v1 = globalThis.AngaLive.forFlight(f1);
  assert.ok(v1 && v1.landed, 'landing kept');
  assert.equal(v1.landedAt, nm - 50);
  const v2 = globalThis.AngaLive.forFlight(f2);
  assert.ok(v2 && v2.departedAt === nm - 20, 'take-off kept');
  const v3 = globalThis.AngaLive.forFlight(f3);
  assert.ok(!v3 || v3.departedAt === undefined, 'take-off 90 min before the ETD ignored');
  delete globalThis.fetch;
});

test('one lookup refused by the tracking API: tracking used but not complete (top bar not Live on it)', async () => {
  const store = {};
  globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  globalThis.AngaLiveCore = require('../js/live-core.js');
  globalThis.AngaRules = require('../js/rules.js');
  const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const answers = [
    { cs: { ZZA10: [] }, routes: {}, errors: [{ id: 'ZZA20', status: 429 }] },
    { cs: { ZZA10: [], ZZA20: [] }, routes: {}, errors: [] },
  ];
  let call = 0;
  globalThis.fetch = async () => ({ ok: true, json: async () => answers[Math.min(call++, 1)] });
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => { const t = realTimeout(fn, ms); if (t && t.unref) t.unref(); return t; };
  new Function(fs.readFileSync(new URL('../js/live.js', import.meta.url), 'utf8'))();
  const settings = { LIVE_RELAY_URL: 'https://relay.test/exec' };
  globalThis.AngaLive.start({ setting: (k, d) => (settings[k] ?? d), get: () => ({ flights: [{ id: 'f1', flight: 'ZZ10', eta: null, etd: null, plan: {}, days }] }), onChange() {}, icaoPrefixes: () => ({}), unit: 'T' }, {});
  await new Promise(r => realTimeout(r, 50));
  assert.equal(globalThis.AngaLive.status().state, 'ok');
  assert.equal(globalThis.AngaLive.status().complete, false);
  globalThis.AngaLive.refreshNow();
  await new Promise(r => realTimeout(r, 50));
  globalThis.setTimeout = realTimeout;
  assert.equal(globalThis.AngaLive.status().complete, true);
  delete globalThis.fetch;
});
