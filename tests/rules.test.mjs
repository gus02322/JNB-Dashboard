import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const R = require('../js/rules.js');

// Rules as a unit would set them in its RULES tab (fictive flight numbers).
const SHEET = {
  WIDEBODY_AIRLINES: 'XW,YW',
  TRUCK_EXCEPTIONS: 'XX848:ETD-120|YY187:ETD-150',
  SEAL_EXCEPTIONS: 'ZZ344:45',
  SEAL_TO_TRUCK_MIN: '60', // a unit that keeps 60 min (default 30 since 14/12)
};
const rules = R.readRules(k => SHEET[k]);
const t = R.m2t;

test('times: tolerant reader, midnight safe difference', () => {
  assert.equal(R.t2m('1:25'), 85);
  assert.equal(R.t2m('01:25:00'), 85);
  assert.equal(R.t2m('25:00'), null);
  assert.equal(R.t2m('daily'), null);
  assert.equal(R.diff(R.t2m('00:10'), R.t2m('23:50')), 20);
  assert.equal(R.diff(R.t2m('23:50'), R.t2m('00:10')), -20);
  assert.equal(t(-10), '23:50');
});

test('flight numbers: uppercase, no spaces, no leading zeros, IATA and ICAO', () => {
  assert.equal(R.normFlight('xx0073').norm, 'XX73');
  assert.equal(R.normFlight(' XX 73 ').norm, 'XX73');
  assert.equal(R.normFlight('XXA0073').kind, 'ICAO');
  assert.equal(R.normFlight('X20450').norm, 'X2450');
  assert.equal(R.normFlight('123'), null);
  assert.equal(R.normFlight('XX'), null);
  assert.ok(R.sameFlight('XX0073', 'XX73'));
  assert.deepEqual(R.callsigns('XX0073', { XX: 'XXA' }), ['XXA73', 'XXA0073']);
  assert.deepEqual(R.callsigns('XXA73', {}), ['XXA73']);
  assert.deepEqual(R.callsigns('QQ73', {}), []);
});

test('defaults apply when the Sheet has no value, invalid values fall back too', () => {
  const d = R.readRules(() => undefined);
  assert.equal(d.turnTruck, -30);
  assert.equal(d.dayStopTruck, -180);
  assert.deepEqual(d.box, { long: 720, short: 240 });
  const bad = R.readRules(k => (k === 'BOX_SHORT_HAUL_MIN' ? 'soon' : undefined));
  assert.equal(bad.box.short, 240);
});

test('profile TURN: Truck = ETA - 30, Sealing = Truck - 1h', () => {
  const p = R.computeRow({ flight: 'QQ852', eta: '11:25', etd: '13:10' }, rules);
  assert.equal(p.profile, 'TURN');
  assert.equal(t(p.truck), '10:55');
  assert.equal(t(p.seal), '09:55');
});

test('profile DAYSTOP from ground time: Truck = ETD - 3h', () => {
  const p = R.computeRow({ flight: 'QQ840', eta: '08:10', etd: '22:25' }, rules);
  assert.equal(p.profile, 'DAYSTOP');
  assert.equal(t(p.truck), '19:25');
  assert.equal(t(p.seal), '18:25');
});

test('no STA: day stop from the day before, Truck from ETD', () => {
  const p = R.computeRow({ flight: 'QQ62', eta: '', etd: '09:00' }, rules);
  assert.equal(p.profile, 'DAYSTOP');
  assert.equal(p.profileSource, 'no STA');
  assert.equal(t(p.truck), '06:00');
});

test('RULE_PROFILE overrides the ground time', () => {
  const p = R.computeRow({ flight: 'QQ852', eta: '11:25', etd: '13:10', profile: 'day stop' }, rules);
  assert.equal(p.profile, 'DAYSTOP');
  assert.equal(t(p.truck), '10:10');
});

test('exceptions removed (12/12): RULES exceptions, widebody airlines and row offsets are ignored', () => {
  // SHEET above still holds TRUCK_EXCEPTIONS, SEAL_EXCEPTIONS and WIDEBODY_AIRLINES: the plain profile rules apply.
  assert.equal(t(R.computeRow({ flight: 'XX848', eta: '03:55', etd: '08:20' }, rules).truck), '05:20'); // strip & load: ETD - 3h
  const z = R.computeRow({ flight: 'ZZ344', eta: '20:45', etd: '21:45' }, rules);
  assert.equal(t(z.seal), '19:15');
  assert.equal(t(R.computeRow({ flight: 'XW764', eta: '16:15', etd: '19:10' }, rules).seal), '15:10');
  const p = R.computeRow({ flight: 'XX848', eta: '03:55', etd: '08:20', truckOffset: 'ETA-45', sealToTruck: '90' }, rules);
  assert.equal(t(p.truck), '05:20');
  assert.equal(t(p.seal), '04:20');
  assert.ok(!R.RULE_DEFS.some(r => /EXCEPTIONS|WIDEBODY_AIRLINES/.test(r[0])));
});

test('flight time unknown: short haul, even for a widebody aircraft (12/12)', () => {
  assert.equal(t(R.computeRow({ flight: 'QQ1', eta: '16:15', etd: '19:10', aircraft: 'Airbus A350-900' }, rules).seal), '15:10');
  assert.equal(t(R.computeRow({ flight: 'QQ1', eta: '16:15', etd: '19:10', aircraft: 'Airbus A350-900', durationMin: '600' }, rules).seal), '14:10');
  assert.equal(t(R.computeRow({ flight: 'XW1', eta: '16:15', etd: '19:10', aircraft: 'Airbus A320' }, rules).seal), '15:10');
});

test('manual Sealing and Truck win over the rule', () => {
  const p = R.computeRow({ flight: 'QQ852', eta: '11:25', etd: '13:10', truck: '10:40', sealing: '' }, rules);
  assert.equal(p.truckSource, 'manual');
  assert.equal(t(p.truck), '10:40');
  assert.equal(t(p.seal), '09:40');
});

test('after midnight: ETD next day, Truck before midnight', () => {
  const p = R.computeRow({ flight: 'QQ711', eta: '23:45', etd: '00:45' }, rules);
  assert.equal(p.etd, 24 * 60 + 45);
  assert.equal(t(p.truck), '23:15');
  assert.equal(p.box.day, 'D');
});

test('Box Time: long haul ETD - 12h, short haul ETD - 4h, D-1 when it falls the day before', () => {
  const b = (etd, long) => R.boxSlot(R.t2m(etd), long, rules);
  assert.deepEqual(b('19:10', false), { day: 'D', dayOff: 0, m: R.t2m('15:10'), haul: 'short' });
  assert.deepEqual(b('19:10', true), { day: 'D', dayOff: 0, m: R.t2m('07:10'), haul: 'long' });
  assert.deepEqual(b('08:20', true), { day: 'D-1', dayOff: -1, m: R.t2m('20:20'), haul: 'long' });
  assert.deepEqual(b('02:00', false), { day: 'D-1', dayOff: -1, m: R.t2m('22:00'), haul: 'short' });
  assert.equal(b('04:00', false).day, 'D');
  assert.equal(R.boxSlot(null, false, rules), null);
  assert.equal(R.dayOffOf('D-1'), -1);
  assert.equal(R.dayOffOf('D'), 0);
});

test('long or short haul: flight time only, never the aircraft type (12/12)', () => {
  const r = R.readRules(k => ({ LONG_HAUL_MIN: '360' })[k]);
  assert.equal(R.isLongHaul({ haulMin: 420 }, r), true);
  assert.equal(R.isLongHaul({ haulMin: 120, aircraft: 'B77W' }, r), false);
  assert.equal(R.isLongHaul({ durationMin: '400' }, r), true);
  assert.equal(R.isLongHaul({ aircraft: 'B77W' }, r), false); // unknown flight time: short haul
  assert.equal(R.isLongHaul({ aircraft: 'A320' }, r), false);
  const dflt = R.readRules(() => undefined); // LONG_HAUL_MIN empty: HAUL_FILTER_MIN (360)
  assert.equal(R.isLongHaul({ haulMin: 360 }, dflt), true);
  assert.equal(R.isLongHaul({ haulMin: 359, aircraft: 'A388' }, dflt), false);
  assert.ok(!R.RULE_DEFS.some(d => d[0] === 'WIDEBODY_TYPES'));
});

test('delay in TURN: only the Truck slides from the threshold; Sealing, Box Time and ETD stay fixed', () => {
  // 1h15 on the ground: ETA - 30 is later than ETD - 3h, the truck follows the arrival
  const plan = R.computeRow({ flight: 'QQ764', eta: '16:15', etd: '17:30', aircraft: 'B77W', durationMin: '600' }, rules);
  const small = R.applyEta(plan, plan.eta + 4, rules);
  assert.equal(small.moved, false);
  const d = R.applyEta(plan, plan.eta + 30, rules);
  assert.equal(d.moved, true);
  assert.equal(t(d.truck), '16:15');
  assert.equal(t(d.seal), '13:45');
  assert.equal(t(d.etd), '17:30');
  assert.equal(t(d.box.m), '05:30'); // long haul: ETD 17:30 - 12h
  const big = R.applyEta(plan, plan.eta + 150, rules);
  assert.equal(t(big.etd), '17:30'); // strip and load: a late arrival keeps the planned departure
});

test('delay on a D-1 flight: the slot does not move, it is marked Check', () => {
  const plan = R.computeRow({ flight: 'QQ852', eta: '06:25', etd: '08:10', aircraft: 'B77W', durationMin: '600' }, rules);
  assert.equal(plan.box.day, 'D-1');
  assert.equal(t(plan.box.m), '20:10');
  const d = R.applyEta(plan, plan.eta + 30, rules);
  assert.equal(d.box.day, 'D-1');
  assert.equal(d.box.m, plan.box.m);
  assert.equal(d.d1Check, true);
});

test('early arrival in TURN moves the plan earlier, ETD stays', () => {
  const plan = R.computeRow({ flight: 'QQ852', eta: '11:25', etd: '13:10' }, rules);
  const d = R.applyEta(plan, plan.eta - 20, rules);
  assert.equal(t(d.truck), '10:35');
  assert.equal(t(d.etd), '13:10');
});

test('DAYSTOP: nothing moves, alert when the ETA eats the margin', () => {
  const plan = R.computeRow({ flight: 'QQ840', eta: '08:10', etd: '22:25' }, rules);
  const ok = R.applyEta(plan, plan.eta + 60, rules);
  assert.equal(ok.moved, false);
  assert.equal(ok.truck, plan.truck);
  assert.equal(ok.marginAlert, false);
  const late = R.applyEta(plan, R.t2m('18:45'), rules);
  assert.equal(late.marginAlert, true);
  assert.equal(late.etd, plan.etd);
});

test('cancellation holds production', () => {
  const plan = R.cancelPlan(R.computeRow({ flight: 'QQ852', eta: '11:25', etd: '13:10' }, rules));
  assert.equal(plan.cancelled, true);
  assert.equal(plan.holdProduction, true);
});

test('checkRow lists the gaps between the Sheet and the rule', () => {
  const c = R.checkRow({ flight: 'QQ762', eta: '10:15', etd: '13:25', truck: '09:35', sealing: '08:35' }, rules, '10:00');
  assert.equal(c.truckGap, 50);   // rule ETD - 3h = 10:25 (later than ETA - 30), Sheet 09:35
  assert.equal(c.sealGap, 50);
  assert.equal(c.boxDay, 'D');
  assert.equal(c.boxGap, -35);  // rule: 13:25 - 4h (short haul) = 09:25
});

test('unit clock: offset of a fixed zone', () => {
  assert.equal(R.tzOffsetMin('UTC', Date.UTC(2026, 0, 1)), 0);
  assert.equal(R.tzOffsetMin('Etc/GMT-2', Date.UTC(2026, 0, 1)), 120);
  assert.equal(R.tzOffsetMin('Not/AZone', Date.now()), null);
});

test('AeroDataBox day: actual, else revised, else scheduled; delay; other days ignored', () => {
  const raw = { date: '2026-10-06', arrStatus: 'EnRoute', arrSched: '2026-10-06 16:15', arrRevised: '2026-10-06 16:55',
    depStatus: 'Expected', depSched: '2026-10-06 19:10', depRevised: '', depActual: '' };
  const a = R.adbDay(raw, '2026-10-06');
  assert.deepEqual([a.arr.time, a.arr.kind, a.arr.delay], [16 * 60 + 55, 'revised', 40]);
  assert.deepEqual([a.dep.time, a.dep.kind, a.dep.delay], [19 * 60 + 10, 'scheduled', 0]);
  assert.equal(a.cancelled, false);
  assert.equal(R.adbDay(raw, '2026-10-07'), null);
  const landed = R.adbDay(Object.assign({}, raw, { arrActual: '2026-10-06 16:49' }), '2026-10-06');
  assert.deepEqual([landed.arr.time, landed.arr.kind], [16 * 60 + 49, 'actual']);
  // an actual time later than the board read cannot be real: revised is used instead
  const bad = R.adbDay(Object.assign({}, raw, { arrActual: '2026-10-06 21:32', checkedAt: '2026-10-06 17:26' }), '2026-10-06');
  assert.deepEqual([bad.arr.time, bad.arr.kind], [16 * 60 + 55, 'revised']);
  const ok = R.adbDay(Object.assign({}, raw, { arrActual: '2026-10-06 16:49', checkedAt: '2026-10-06 17:26' }), '2026-10-06');
  assert.equal(ok.arr.kind, 'actual');
  // departure after midnight: minutes beyond 1440 on the operating day
  const late = R.adbDay({ date: '2026-10-06', depSched: '2026-10-07 00:45' }, '2026-10-06');
  assert.equal(late.dep.time, 1440 + 45);
});

test('AeroDataBox day: cancelled or diverted, aircraft change', () => {
  const c = R.adbDay({ date: '2026-10-06', depStatus: 'Canceled', depSched: '2026-10-06 10:00' }, '2026-10-06');
  assert.equal(c.cancelled, true);
  const d = R.adbDay({ date: '2026-10-06', arrStatus: 'Diverted', depStatus: 'Expected' }, '2026-10-06');
  assert.deepEqual([d.diverted, d.cancelled], [true, false]);
  const x = R.adbDay({ date: '2026-10-06', aircraft: 'Boeing 777-300ER', prevAircraft: 'Airbus A350-900' }, '2026-10-06');
  assert.deepEqual(x.aircraftChange, { from: 'Airbus A350-900', to: 'Boeing 777-300ER' });
  assert.equal(R.adbDay({ date: '2026-10-06', aircraft: 'Airbus A350-900', prevAircraft: 'airbus a350 900' }, '2026-10-06').aircraftChange, null);
});

test('Sheet time against the airline schedule, freshness', () => {
  assert.equal(R.schedMatch(975, 975), 'ok');
  assert.deepEqual(R.schedMatch(975, 990), { sheet: 975, airline: 990, gap: 15 });
  assert.equal(R.schedMatch(null, 990), null);
  assert.equal(R.schedMatch(5, 1435).gap, -10);
  const now = new Date(2026, 9, 6, 12, 30);
  assert.equal(R.minutesSince('2026-10-06 08:00', now), 270);
  assert.equal(R.minutesSince('', now), null);
});

test('TSU end rule: fixed time or minutes before the Box Time', () => {
  assert.equal(R.parseTsuRule(''), null);
  assert.equal(R.parseTsuRule('abc'), null);
  assert.deepEqual(R.parseTsuRule('14:00'), { kind: 'time', m: 840, text: '14:00' });
  assert.equal(R.parseTsuRule('BOX-120').off, 120);
  assert.equal(R.parseTsuRule('-90').off, 90);
  assert.equal(R.parseTsuRule('45').off, 45);
});

test('TSU end slot from the Box Time slot', () => {
  const t = R.t2m;
  // delay before a D slot
  assert.deepEqual(R.tsuSlot({ day: 'D', m: t('09:45') }, R.parseTsuRule('120')), { day: 'D', dayOff: 0, m: t('07:45') });
  // delay crossing midnight: D-1
  assert.deepEqual(R.tsuSlot({ day: 'D', m: t('01:00') }, R.parseTsuRule('BOX-120')), { day: 'D-1', dayOff: -1, m: t('23:00') });
  // D-1 Box Time minus a delay
  assert.deepEqual(R.tsuSlot({ day: 'D-1', m: t('14:00') }, R.parseTsuRule('-60')), { day: 'D-1', dayOff: -1, m: t('13:00') });
  // fixed time before the Box Time, same day
  assert.deepEqual(R.tsuSlot({ day: 'D-1', m: t('19:00') }, R.parseTsuRule('12:00')), { day: 'D-1', dayOff: -1, m: t('12:00') });
  // fixed time after the Box Time: the day before
  assert.deepEqual(R.tsuSlot({ day: 'D-1', m: t('11:00') }, R.parseTsuRule('16:00')), { day: 'D-2', dayOff: -2, m: t('16:00') });
  assert.equal(R.tsuSlot(null, R.parseTsuRule('12:00')), null);
  assert.equal(R.tsuSlot({ day: 'D', m: 600 }, null), null);
});

test('sealing gap: long haul by flight time only (LONG_HAUL_MIN, else HAUL_FILTER_MIN)', () => {
  const base = { flight: 'ZZ1', eta: '10:00', etd: '11:00', aircraft: 'B789' };
  assert.equal(R.computeRow(base, rules).sealGap, 60); // no flight time: short haul, whatever the aircraft
  assert.equal(R.computeRow(Object.assign({ durationMin: '480' }, base), rules).sealGap, 120);
  assert.match(R.computeRow(Object.assign({ durationMin: '480' }, base), rules).sealText, /long haul/);
  const lh = R.readRules(k => ({ LONG_HAUL_MIN: '240' })[k]);
  assert.equal(lh.longHaul, 240);
  assert.equal(R.computeRow(Object.assign({ durationMin: '120' }, base), lh).sealGap, 30);
  assert.match(R.computeRow(Object.assign({ durationMin: '120' }, base), lh).sealText, /short haul/);
  assert.equal(R.computeRow(Object.assign({ durationMin: '600' }, base, { aircraft: 'A320' }), lh).sealGap, 120);
  assert.equal(R.computeRow(base, lh).sealGap, 30); // no flight time: short haul (default 30)
  assert.equal(R.readRules(() => undefined).longHaul, null);
});

test('early arrival: the Sealing never moves earlier, the Truck follows the arrival', () => {
  const plan = R.computeRow({ flight: 'QQ5', eta: '16:15', etd: '17:30' }, rules);
  const e = R.applyEta(plan, plan.eta - 40, rules);
  assert.equal(e.moved, true);
  assert.equal(t(e.truck), '15:05');
  assert.equal(e.seal, plan.seal);
  assert.deepEqual(e.box, plan.box);
});

test('short haul sealing: default Truck - 30 min (14/12), still set per unit or airline', () => {
  const d = R.readRules(() => undefined);
  assert.equal(d.sealToTruck, 30);
  const p = R.computeRow({ flight: 'ZZ9', eta: '10:00', etd: '11:00' }, d);
  assert.equal(R.m2t(p.truck), '09:30');
  assert.equal(R.m2t(p.seal), '09:00');
});

test('short haul day stop: Box Time (ETD - 4h) comes before the sealing (Truck ETD - 3h, sealing - 30 min)', () => {
  const d = R.readRules(() => undefined);
  const p = R.computeRow({ flight: 'ZZ8', eta: '', etd: '18:00' }, d);
  assert.equal(R.m2t(p.seal), '14:30');
  assert.equal(R.m2t(p.box.m), '14:00');
  assert.ok(p.box.m < p.seal);
});

test('day stop threshold: 12 h on the ground by default (DAY_STOP_MIN_GROUND 720, decided 14/12)', () => {
  const d = R.readRules(() => undefined);
  assert.equal(d.dayStopMinGround, 720);
  assert.equal(d.dayStopStrip, -30);
  assert.equal(R.computeRow({ flight: 'QQ1', eta: '08:00', etd: '19:59' }, d).profile, 'TURN');
  assert.equal(R.computeRow({ flight: 'QQ1', eta: '08:00', etd: '20:00' }, d).profile, 'DAYSTOP');
  // about 4h30 on the ground (05:39 to 10:11): strip & load, one truck
  const turn = R.computeRow({ flight: 'QQ768', eta: '05:39', etd: '10:11' }, d);
  assert.equal(turn.profile, 'TURN');
  assert.equal(turn.strip, null);
});

test('day stop: two trucks, Strip from the ETA and Load from the ETD; quick turn: one truck, no Strip', () => {
  const p = R.computeRow({ flight: 'QQ840', eta: '08:10', etd: '22:25' }, rules);
  assert.equal(t(p.strip), '07:40');
  assert.equal(p.stripSource, 'rule');
  assert.equal(t(p.truck), '19:25');
  assert.equal(R.computeRow({ flight: 'QQ852', eta: '11:25', etd: '13:10' }, rules).strip, null);
  // no STA (night stop): nothing to strip on the day
  assert.equal(R.computeRow({ flight: 'QQ62', eta: '', etd: '09:00' }, rules).strip, null);
  // STRIP typed in the Sheet wins; airline offset applies
  assert.equal(t(R.computeRow({ flight: 'QQ840', eta: '08:10', etd: '22:25', strip: '08:20' }, rules).strip), '08:20');
  const al = R.readRules(k => ({ DAYSTOP_STRIP_OFFSET_MIN: '15' })[k]);
  assert.equal(t(R.computeRow({ flight: 'QQ840', eta: '08:10', etd: '22:25' }, al).strip), '08:25');
});

test('day stop late arrival: the Strip truck follows the ETA, Load, Sealing and ETD stay', () => {
  const plan = R.computeRow({ flight: 'QQ840', eta: '08:10', etd: '22:25' }, rules);
  const late = R.applyEta(plan, plan.eta + 45, rules);
  assert.equal(t(late.strip), '08:25');
  assert.equal(late.truck, plan.truck);
  assert.equal(late.seal, plan.seal);
  assert.equal(late.etd, plan.etd);
  assert.equal(R.applyEta(plan, plan.eta + 3, rules).strip, plan.strip); // under the threshold
});

test('strip & load truck (decided 14/12): ETD - 3h, never before ETA - 30 min', () => {
  const d = R.readRules(() => undefined);
  assert.equal(d.turnTruckEtd, -180);
  // ~4h30 on the ground: the food goes on 3 h before take-off
  const p = R.computeRow({ flight: 'QQ768', eta: '05:39', etd: '10:11' }, d);
  assert.equal(p.profile, 'TURN');
  assert.equal(t(p.truck), '07:11');
  assert.match(p.truckText, /^ETD - 3h/);
  // 1h30 on the ground: ETD - 3h would be before the landing, the ETA rule wins
  const q = R.computeRow({ flight: 'QQ262', eta: '21:15', etd: '22:45' }, d);
  assert.equal(t(q.truck), '20:45');
  assert.match(q.truckText, /^ETA - 30 min/);
  // after midnight departure
  assert.equal(t(R.computeRow({ flight: 'QQ190', eta: '21:35', etd: '00:35' }, d).truck), '21:35');
  // settable per unit or airline
  const al = R.readRules(k => ({ TURN_TRUCK_ETD_OFFSET_MIN: '-120' })[k]);
  assert.equal(t(R.computeRow({ flight: 'QQ768', eta: '05:39', etd: '10:11' }, al).truck), '08:11');
});

test('strip & load late arrival: the truck stays at ETD - 3h until ETA - 30 gets later', () => {
  const d = R.readRules(() => undefined);
  const p = R.computeRow({ flight: 'QQ768', eta: '05:39', etd: '10:11' }, d); // truck 07:11
  const late = R.applyEta(p, p.eta + 60, d); // ETA 06:39, ETA - 30 = 06:09 < 07:11
  assert.equal(t(late.truck), '07:11');
  assert.equal(late.moved, false);
  const veryLate = R.applyEta(p, p.eta + 150, d); // ETA 08:09, ETA - 30 = 07:39
  assert.equal(t(veryLate.truck), '07:39');
  assert.equal(veryLate.moved, true);
  const early = R.applyEta(p, p.eta - 30, d);
  assert.equal(t(early.truck), '07:11');
  // Sheet truck typed by hand: it slides with the delay as before
  const m = R.computeRow({ flight: 'QQ768', eta: '05:39', etd: '10:11', truck: '06:00' }, d);
  assert.equal(t(R.applyEta(m, m.eta + 60, d).truck), '07:00');
});

test('truck allocation: own value 1 to 4, else the aircraft type rule, else none', () => {
  const RR = R.readRules(() => undefined);
  assert.deepEqual([['Airbus A380-800'], ['388'], ['Boeing 747-8'], ['B744'], ['Boeing 777-300ER'], ['A359'], ['789'], ['Airbus A320neo'], ['A21N'], ['Boeing 737-800'], ['B38M'], ['Embraer 190'], ['ATR 72'], [''], ['Cessna 208']]
    .map(([a]) => R.aircraftFamily(a)),
  ['a380', 'a380', 'b747', 'b747', 'wide', 'wide', 'wide', 'narrow', 'narrow', 'narrow', 'narrow', 'narrow', 'narrow', '', '']);
  assert.deepEqual(R.truckAllocation('', 'Airbus A380-800', RR), { n: 4, source: 'aircraft', family: 'a380' });
  assert.equal(R.truckAllocation('', 'Boeing 747-400', RR).n, 3);
  assert.equal(R.truckAllocation('', 'Boeing 787-9', RR).n, 2);
  assert.equal(R.truckAllocation('', 'Airbus A320', RR).n, 1);
  assert.deepEqual(R.truckAllocation('3', 'Airbus A320', RR), { n: 3, source: 'manual' });
  assert.equal(R.truckAllocation('', '', RR), null);
  assert.equal(R.truckAllocation('9', '', RR), null);
  const R2 = R.readRules(k => ({ TRUCKS_WIDEBODY: '3' })[k]);
  assert.equal(R.truckAllocation('', 'A333', R2).n, 3);
});

test('departure delay (demo): ETD, Truck, Sealing and Box Time shift by the same minutes; ETA and Strip stay', () => {
  const plan = R.computeRow({ flight: 'QQ764', eta: '16:15', etd: '17:30', aircraft: 'B77W', durationMin: '600' }, rules);
  const d = R.applyEtd(plan, plan.etd + 60, rules);
  assert.equal(d.moved, true);
  assert.equal(t(d.etd), '18:30');
  assert.equal(d.truck, plan.truck + 60);
  assert.equal(d.seal, plan.seal + 60);
  assert.equal(d.eta, plan.eta);
  const ds = R.computeRow({ flight: 'QQ840', eta: '08:10', etd: '22:25' }, rules);
  const e = R.applyEtd(ds, ds.etd + 60, rules);
  assert.equal(e.truck, ds.truck + 60);
  assert.equal(e.seal, ds.seal + 60);
  assert.equal(e.strip, ds.strip);
});

test('early departure (demo): a quick turn truck never leaves before the aircraft is there', () => {
  const plan = R.computeRow({ flight: 'QQ852', eta: '11:25', etd: '13:10' }, rules);
  const d = R.applyEtd(plan, plan.etd - 120, rules);
  assert.equal(t(d.etd), '11:10');
  assert.ok(d.truck >= plan.eta + rules.turnTruck);
  assert.ok(d.truck >= d.seal);
});

test('master production schedule (Gate Gourmet 18/12): Food ready and Flight checker backwards from the truck', () => {
  const d = R.readRules(() => undefined);
  const p = R.computeRow({ flight: 'QQ768', eta: '05:39', etd: '12:00' }, d); // truck ETD - 3h = 09:00
  assert.equal(t(p.truck), '09:00');
  assert.equal(t(p.checker), '07:00');
  assert.equal(t(p.food), '07:00');
  const own = R.readRules(k => ({ CHECKER_TO_TRUCK_MIN: '90', FOOD_TO_TRUCK_MIN: '150' })[k]);
  const q = R.computeRow({ flight: 'QQ768', eta: '05:39', etd: '12:00' }, own);
  assert.equal(t(q.checker), '07:30');
  assert.equal(t(q.food), '06:30');
  // a late arrival keeps them (like the Sealing); a departure delay moves them
  assert.equal(R.applyEta(p, p.eta + 45, d).checker, p.checker);
  const dep = R.applyEtd(p, p.etd + 30, d);
  assert.equal(t(dep.checker), '07:30');
  assert.equal(t(dep.food), '07:30');
});

test('built the day before (Gate Gourmet 18/12): departures in PREP_D1_WINDOW get a D-1 Box Time', () => {
  assert.deepEqual(R.parseWindow('06:00-13:00'), { from: 360, to: 780, text: '06:00-13:00' });
  assert.equal(R.parseWindow(''), null);
  assert.equal(R.parseWindow('6h'), null);
  const off = R.readRules(() => undefined);
  assert.equal(off.d1Window, null);
  const on = R.readRules(k => ({ PREP_D1_WINDOW: '06:00-13:00' })[k]);
  // 08:00 short haul: rule 04:00 D, built the day before at 20:00
  const a = R.boxSlot(480, false, on);
  assert.equal(a.day, 'D-1'); assert.equal(t(a.m), '20:00'); assert.equal(a.d1Prep, true);
  // outside the window: unchanged
  const b = R.boxSlot(14 * 60, false, on);
  assert.equal(b.day, 'D'); assert.equal(t(b.m), '10:00'); assert.equal(b.d1Prep, undefined);
  // long haul already earlier the day before (12:00 - 12h = 00:00 D... 07:00 - 12h = 19:00 D-1): kept
  const c = R.boxSlot(7 * 60, true, on);
  assert.equal(c.day, 'D-1'); assert.equal(t(c.m), '19:00'); assert.equal(c.d1Prep, undefined);
  // overnight turn: departure 07:00 the next day (ETD + 1440): Box Time the evening of the arrival day (D)
  const n = R.boxSlot(1440 + 420, false, on);
  assert.equal(n.day, 'D'); assert.equal(t(n.m), '20:00');
  // window across midnight
  assert.equal(R.inWindow(R.parseWindow('22:00-02:00'), 60), true);
  assert.equal(R.inWindow(R.parseWindow('22:00-02:00'), 600), false);
});

test('flights in one truck (Gate Gourmet 18/12): same TRUCK_GROUP on a common day share the earliest truck', () => {
  const d = R.readRules(() => undefined);
  const mk = (flight, eta, etd, group, days) => ({ id: flight, flight, truckGroup: group, days, plan: R.computeRow({ flight, eta, etd }, d) });
  const a = mk('QQ1', '06:00', '10:00', 'T1', [1, 2]), b = mk('QQ2', '07:00', '11:00', 't1', [2]), c = mk('QQ3', '06:30', '09:30', 'T1', [5]), e = mk('QQ4', '07:00', '12:00', '', [1]);
  R.shareTrucks([a, b, c, e]);
  assert.equal(t(a.plan.truck), '07:00'); // the earliest of QQ1 / QQ2 (QQ3 never flies with them)
  assert.equal(t(b.plan.truck), '07:00');
  assert.equal(b.plan.truckShared.moved, -60);
  assert.deepEqual(b.plan.truckShared.with, ['QQ1']);
  assert.equal(t(b.plan.seal), '06:30'); // sealing by the rule comes earlier with the truck
  assert.equal(t(b.plan.checker), '05:00');
  assert.equal(c.plan.truckShared, undefined);
  assert.equal(e.plan.truckShared, undefined);
  // a late arrival of QQ2 keeps the shared truck until the aircraft itself needs a later one
  assert.equal(t(R.applyEta(b.plan, b.plan.eta + 20, d).truck), '07:00');
  assert.equal(t(R.applyEta(b.plan, b.plan.eta + 60, d).truck), '07:30');
});

test('ready departments: list from READY_DEPARTMENTS', () => {
  assert.deepEqual(R.readRules(() => undefined).departments, ['Food production', 'Make & pack', 'Bar', 'Equipment', 'Checker']);
  assert.deepEqual(R.parseDepartments('Hot kitchen; Cold kitchen, Hot kitchen'), ['Hot kitchen', 'Cold kitchen']);
});
