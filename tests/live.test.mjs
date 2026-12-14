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
});
