// Run with: node --test tests/*.test.mjs   (fictive data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const C = createRequire(import.meta.url)('../js/live-core.js');

const BOX = { long: 720, short: 240 };
const row = (eta, etd, sealing, truck) => ({ eta, etd, sealing, truck });

test('schedule puts an ETD earlier than the ETA on the next day', () => {
  const s = C.schedule(row('23:45', '00:45', '21:15', '22:00'));
  assert.equal(s.etd, 1440 + 45);
  assert.equal(s.nextDayEtd, true);
  assert.equal(C.schedule(row('', '09:00', '05:15', '06:15')).etd, 540); // departure only, no ETA
});

test('overnight turn: Sealing and Truck after midnight sit on the ETD day, in order after the ETA', () => {
  // ETA 21:15, ETD 06:45 the next day (strip & load, 9h30 on the ground)
  const s = C.schedule(row('21:15', '06:45', '03:15', '03:45'));
  assert.equal(s.seal, 1440 + C.t2m('03:15'));
  assert.equal(s.truck, 1440 + C.t2m('03:45'));
  assert.equal(s.nextDaySeal, true);
  assert.ok(s.eta < s.seal && s.seal < s.truck && s.truck < s.etd);
  // Sealing before midnight stays on the arrival day
  const e = C.schedule(row('21:15', '06:45', '23:30', '00:10'));
  assert.equal(e.seal, C.t2m('23:30'));
  assert.equal(e.truck, 1440 + 10);
  // Late evening arrival, departure just after midnight: a Sealing before the ETA stays on the arrival day
  const l = C.schedule(row('23:00', '00:30', '22:00', '22:30'));
  assert.equal(l.seal, C.t2m('22:00')); assert.equal(l.truck, C.t2m('22:30'));
  const m = C.schedule(row('23:00', '01:30', '23:50', '00:20'));
  assert.equal(m.seal, C.t2m('23:50')); assert.equal(m.truck, 1440 + 20);
  // Early departure: the truck the evening before (negative), never after the ETD
  const x = C.schedule(row('', '00:30', '21:00', '21:30'));
  assert.equal(x.truck, C.t2m('21:30') - 1440); assert.equal(x.seal, C.t2m('21:00') - 1440); assert.equal(x.prevDayTruck, true);
  // The rule plan gives the day when the row carries it
  assert.equal(C.schedule({ ...row('00:30', '04:30', '23:30', '01:30'), plan: { seal: -30, truck: 90 } }).seal, -30);
  // Same-day turn: nothing moves
  const d = C.schedule(row('10:00', '13:00', '09:30', '10:00'));
  assert.equal(d.seal, 570); assert.equal(d.nextDaySeal, false);
});

test('Box Time rule: long haul ETD - 12h, short haul ETD - 4h, D-1 when it falls the day before', () => {
  const lg = (...a) => ({ ...row(...a), long: true });
  assert.deepEqual(C.boxSlotFormula(row('16:15', '19:10', '13:45', '15:45'), BOX), { day: 'D', m: C.t2m('15:10') });
  assert.deepEqual(C.boxSlotFormula(lg('16:15', '19:10', '13:45', '15:45'), BOX), { day: 'D', m: C.t2m('07:10') });
  assert.deepEqual(C.boxSlotFormula(row('01:25', '02:00', '00:00', '01:00'), BOX), { day: 'D-1', m: C.t2m('22:00') });
  assert.deepEqual(C.boxSlotFormula(lg('06:00', '08:20', '05:20', '06:20'), BOX), { day: 'D-1', m: C.t2m('20:20') });
  assert.deepEqual(C.boxSlotFormula(row('23:45', '00:45', '21:15', '22:00'), BOX), { day: 'D', m: C.t2m('20:45') });
  assert.equal(C.boxSlotFormula(row('10:00', '', '08:00', '09:00'), BOX), null);
  assert.deepEqual(C.boxSettings((k, d) => d), BOX);
});

test('callsign candidates use the ICAO prefix and also try without leading zeros', () => {
  const px = { ZZ: 'ZZZ', Z9: 'ZNI' };
  assert.deepEqual(C.callsignCandidates('ZZ101', px), ['ZZZ101']);
  assert.deepEqual(C.callsignCandidates('ZZ0073', px), ['ZZZ0073', 'ZZZ73']);
  assert.deepEqual(C.callsignCandidates('Z9 12', px), ['ZNI12']);
  assert.deepEqual(C.callsignCandidates('QQ1', px), []);
});

const P = { lat: 0, lon: 0, maxPosAgeSec: 120, minGsKt: 150, approachMarginMin: 5, groundNm: 5, finalNm: 30, approachNm: 150 };

test('live ETA = distance / ground speed + margin, with confidence', () => {
  // 1 degree of latitude is 60 nm: at 240 kt that is 15 min, plus the 5 min margin.
  const r = C.liveEta({ lat: 1, lon: 0, gs: 240, alt_baro: 20000, seen_pos: 3 }, 600, P);
  assert.equal(r.usable, true);
  assert.ok(Math.abs(r.etaM - 620) < 0.2);
  assert.equal(r.confidence, 'approach');
  assert.equal(C.liveEta({ lat: 0.2, lon: 0, gs: 200, alt_baro: 3000 }, 600, P).confidence, 'final');
  assert.equal(C.liveEta({ lat: 5, lon: 0, gs: 450, alt_baro: 38000 }, 600, P).confidence, 'far');
});

test('live ETA is refused when the data cannot be trusted', () => {
  assert.equal(C.liveEta({ lat: 1, lon: 0, gs: 100, alt_baro: 5000 }, 600, P).reason, 'ground speed too low');
  assert.equal(C.liveEta({ lat: 1, lon: 0, gs: 300, alt_baro: 5000, seen_pos: 500 }, 600, P).reason, 'position too old');
  assert.equal(C.liveEta({ lat: 3, lon: 0, gs: 0, alt_baro: 'ground' }, 600, P).reason, 'on ground elsewhere');
  assert.equal(C.liveEta({ lat: 0.01, lon: 0, gs: 10, alt_baro: 'ground' }, 600, P).landed, true);
  assert.equal(C.liveEta({}, 600, P).usable, false);
});

test('threshold: small moves are ignored, larger ones applied', () => {
  assert.deepEqual(C.applyWithThreshold(600, 603, 5), { value: 600, changed: false });
  assert.deepEqual(C.applyWithThreshold(600, 606, 5), { value: 606, changed: true });
  assert.deepEqual(C.applyWithThreshold(600, null, 5), { value: 600, changed: false });
});

test('round5 and m2t never promise minute accuracy', () => {
  assert.equal(C.m2t(C.round5(612)), '10:10');
  assert.equal(C.m2t(1440 + 45), '00:45');
});

test('an aircraft flying away from the airport gives no ETA', () => {
  // 1 degree north of the airport: heading south (180) approaches, heading north (0) flies away.
  assert.equal(C.liveEta({ lat: 1, lon: 0, gs: 300, alt_baro: 20000, track: 180 }, 600, P).usable, true);
  assert.equal(C.liveEta({ lat: 1, lon: 0, gs: 300, alt_baro: 20000, track: 0 }, 600, P).reason, 'flying away from the airport');
  assert.equal(C.liveEta({ lat: 1, lon: 0, gs: 300, alt_baro: 20000 }, 600, P).usable, true); // no track: not refused
});

const LV = { posFreshMult: 2, refreshSec: 1200, posMediumMin: 30, posLowMin: 60, uncertaintyFactor: 0.15, approachMarginMin: 5 };

test('levels: never seen, live, lost, landed', () => {
  const now = 10_000_000;
  assert.equal(C.arrivalLevel({}, now, LV), null);
  assert.equal(C.arrivalLevel({ eta: 600, seenAt: now - 30 * 60e3 }, now, LV), 'live'); // 30 min <= 2 x 20 min
  assert.equal(C.arrivalLevel({ eta: 600, seenAt: now - 41 * 60e3 }, now, LV), 'lost');
  assert.equal(C.arrivalLevel({ eta: 600, seenAt: now - 90 * 60e3, landedAt: 590 }, now, LV), 'landed');
});

test('dead reckoning stays consistent with the last live ETA', () => {
  // Last seen 2 degrees north (120 nm) at 480 kt. ETA 600, now 590, margin 5: 5 min left = 40 nm.
  const r = C.deadReckon({ lat: 2, lon: 0, gs: 480 }, { lat: 0, lon: 0 }, 600, 590, 20, LV);
  assert.ok(Math.abs(r.distNm - 40) < 1e-9);
  assert.ok(Math.abs(r.lat - 40 / 60) < 0.01 && Math.abs(r.lon) < 1e-9);
  assert.ok(Math.abs(r.uncKm - 0.15 * 480 * 20 / 60 * 1.852) < 1e-9);
  assert.equal(r.confidence, 'high');
  assert.equal(r.arrived, false);
  const late = C.deadReckon({ lat: 2, lon: 0, gs: 480 }, { lat: 0, lon: 0 }, 600, 620, 70, LV);
  assert.equal(late.distNm, 0);
  assert.equal(late.arrived, true);
  assert.equal(late.confidence, 'low');
  assert.equal(C.confidenceFromAge(45, LV), 'medium');
});

test('map fraction and arrival status', () => {
  assert.equal(C.mapFraction(0, 9000), 1);
  assert.equal(C.mapFraction(4500, 9000), 0.5);
  assert.equal(C.mapFraction(20000, 9000), 0);
  assert.equal(C.arrivalStatus(700, 600, null, 5).text, 'ETA in 1h 40m');
  assert.equal(C.arrivalStatus(700, 697, null, 5).text, 'Due now');
  assert.equal(C.arrivalStatus(700, 720, null, 5).text, 'Landing not reported yet');
  assert.equal(C.arrivalStatus(700, 720, 712, 5).text, 'Landed 11:52 (live)');
});

test('median ignores non numbers, schedule estimate only inside the flight', () => {
  assert.equal(C.median([5, 1, 100, 3]), 4);
  assert.equal(C.median([7, NaN, 2, 9]), 7);
  assert.equal(C.median([]), null);
  const e = C.scheduleEstimate({ lat: 10, lon: 0 }, { lat: 0, lon: 0 }, 700, 640, 240);
  assert.ok(Math.abs(e.fraction - 0.75) < 1e-9);
  assert.equal(C.scheduleEstimate({ lat: 10, lon: 0 }, { lat: 0, lon: 0 }, 700, 300, 240), null);
});

test('theoretical position: great circle at cruise speed, never before the theoretical take-off', () => {
  const origin = { lat: 0, lon: 10 }, airport = { lat: 0, lon: 0 }; // about 1 113 km
  const p = { speedKmh: 850, marginMin: 20 };
  const eta = 12 * 60;
  const far = C.theoreticalPosition(origin, airport, eta, eta - 200, p);
  assert.equal(far.state, 'notdeparted');
  const mid = C.theoreticalPosition(origin, airport, eta, eta - 50, p);
  assert.equal(mid.state, 'enroute');
  assert.ok(Math.abs(mid.distKm - 40 / 60 * 850) < 1);
  assert.ok(mid.lon > 0 && mid.lon < 10);
  assert.equal(C.theoreticalPosition(origin, airport, eta, eta - 5, p).state, 'arriving');
  assert.equal(C.theoreticalPosition(null, airport, eta, eta, p), null);
});

test('routeProgress: ET848 JNB to ADD, km flown and to go, plane placed on the route', () => {
  const jnb = { lat: -26.1392, lon: 28.2460 }, add = { lat: 8.9779, lon: 38.7993 };
  // A point about 915 km before Addis Ababa on the route
  const p = C.routeProgress(jnb, add, { lat: 0.9, lon: 36.4, gs: 0, ageMin: 0 });
  assert.ok(p.totalKm > 4000 && p.totalKm < 4100, 'route about 4,060 km');
  assert.ok(Math.abs(p.leftKm - 935) < 60, 'about 935 km to go, got ' + Math.round(p.leftKm));
  assert.ok(p.frac > 0.7 && p.frac < 0.85, 'about three quarters done');
});

test('routeProgress: an old position is moved forward at its speed, never past the destination', () => {
  const a = { lat: 0, lon: 0 }, b = { lat: 0, lon: 10 };
  const fresh = C.routeProgress(a, b, { lat: 0, lon: 5, gs: 480, ageMin: 0 });
  const old = C.routeProgress(a, b, { lat: 0, lon: 5, gs: 480, ageMin: 30 });
  assert.ok(Math.abs((fresh.leftKm - old.leftKm) - 480 * 1.852 / 2) < 1, '30 min at 480 kt');
  const way = C.routeProgress(a, b, { lat: 0, lon: 9.9, gs: 480, ageMin: 120 });
  assert.equal(way.leftKm, 0); assert.equal(way.frac, 1);
});
