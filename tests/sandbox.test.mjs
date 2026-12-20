// Run with: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const req = createRequire(import.meta.url);
const DS = req('../js/data-source.js');
const SB = req('../js/sandbox.js');

const UNIT = [
  'SI,Airline,Flight,ETA,ETD,Sealing,Truck Dep,Days,ACTIVE',
  '1,Demo Air One,ZZ101,06:10,08:40,05:00,06:00,1,',
  '2,Demo Air One,ZZ200,07:00,21:00,,,1,NO',
].join('\n');
const AIRLINES = 'NAME,COLOR,IATA,ICAO\nDemo Air One,#fff,ZZ,ZZZ';
const BOX = 'UNIT,SI,FLIGHT,DAY,OVERRIDE\n,1,ZZ101,D,03:00';
const ctx = { unit: 'DEMO', defaultUnit: 'DEMO', airlines: DS.parseAirlines(DS.parseCSV(AIRLINES)), settings: {}, boxTime: DS.parseBoxTime(DS.parseCSV(BOX)), airports: [] };
const real = DS.buildUnit(DS.readUnitRows(DS.parseCSV(UNIT, true)), ctx).rows;
const mem = () => { const s = {}; return { getItem: k => s[k] || null, setItem: (k, v) => { s[k] = v; } }; };

test('a copy shows the real flight as read from the Sheet, every day, with its own id', () => {
  const sb = { seq: 0, entries: [] };
  SB.add(sb, real[0]);
  const [f] = SB.build(sb, ctx);
  assert.equal(f.id, 'sandbox:s1');
  assert.equal(f.flight, 'ZZ101');
  assert.equal(f.truck, '06:00');
  assert.equal(f.sealing, '05:00');
  assert.equal(f.days.length, 7);
  assert.equal(f.box.source, 'override');
  assert.notEqual(f.id, real[0].id);
});

test('an inactive real flight can still be added', () => {
  const sb = { seq: 0, entries: [] };
  SB.add(sb, real[1]);
  assert.equal(SB.build(sb, ctx)[0].days.length, 7);
});

test('a new ETA frees the times typed in the Sheet: they follow the rules again', () => {
  const sb = { seq: 0, entries: [] }, e = SB.add(sb, real[0]);
  assert.equal(SB.setField(e, 'etd', '10:40'), true);
  const [f] = SB.build(sb, ctx);
  assert.equal(f.etd, '10:40');
  assert.equal(f.src.truck, 'rule');
  assert.notEqual(f.truck, '06:00');
  assert.equal(f.box.source, 'rule'); // the BoxTime tab override is dropped once the ETD moves
});

test('a time set by hand in the sandbox stays when the ETA moves', () => {
  const sb = { seq: 0, entries: [] }, e = SB.add(sb, real[0]);
  SB.setField(e, 'truck', '07:15');
  SB.setField(e, 'eta', '06:40');
  const [f] = SB.build(sb, ctx);
  assert.equal(f.truck, '07:15');
  assert.equal(f.src.truck, 'manual');
  assert.equal(f.eta, '06:40');
});

test('empty value: ETA back to the schedule, truck back to the rule', () => {
  const sb = { seq: 0, entries: [] }, e = SB.add(sb, real[0]);
  SB.setField(e, 'eta', '09:00'); SB.setField(e, 'eta', '');
  SB.setField(e, 'truck', '07:15'); SB.setField(e, 'truck', '');
  const [f] = SB.build(sb, ctx);
  assert.equal(f.eta, '06:10');
  assert.equal(f.src.truck, 'rule');
});

test('times typed as 1430 or 14h30 are read as 14:30', () => {
  const sb = { seq: 0, entries: [] }, e = SB.add(sb, real[0]);
  assert.equal(SB.setField(e, 'truck', '0715'), true);
  assert.equal(SB.build(sb, ctx)[0].truck, '07:15');
  SB.setField(e, 'eta', '6h40');
  assert.equal(SB.build(sb, ctx)[0].eta, '06:40');
});

test('bad values are refused', () => {
  const e = SB.add({ seq: 0, entries: [] }, real[0]);
  assert.equal(SB.setField(e, 'eta', '25h'), false);
  assert.equal(SB.setField(e, 'trucks', '7'), false);
  assert.equal(SB.setField(e, 'profile', 'xx'), false);
  assert.equal(SB.setField(e, 'airline', 'Other'), false); // the airline of a real flight never changes
});

test('Box Time set by hand, then back to the rule', () => {
  const sb = { seq: 0, entries: [] }, e = SB.add(sb, real[0]);
  SB.setBox(e, '01:30', 'D');
  assert.equal(SB.build(sb, ctx)[0].box.m, 90);
  SB.setBox(e, '');
  assert.equal(SB.build(sb, ctx)[0].box.source, 'rule');
});

test('restore, duplicate, remove, save and load', () => {
  const st = mem(), sb = { seq: 0, entries: [] }, e = SB.add(sb, real[0]);
  SB.setField(e, 'eta', '09:00'); SB.setSim(e, { kind: 'delay', min: 30, side: 'dep' });
  const c = SB.duplicate(sb, e.sid);
  assert.equal(SB.build(sb, ctx).length, 2);
  SB.restore(e);
  assert.equal(e.sim, null);
  assert.equal(SB.build(sb, ctx)[0].eta, '06:10');
  SB.remove(sb, c.sid);
  SB.save(st, sb);
  const back = SB.load(st);
  assert.equal(back.entries.length, 1);
  assert.equal(back.seq, 2);
});

test('the real rows are never changed by the sandbox', () => {
  const before = JSON.stringify(real[0].raw);
  const sb = { seq: 0, entries: [] }, e = SB.add(sb, real[0]);
  SB.setField(e, 'eta', '11:11'); SB.setField(e, 'truck', '12:00');
  SB.build(sb, ctx);
  assert.equal(JSON.stringify(real[0].raw), before);
});

test('search by number or airline', () => {
  assert.equal(SB.search(real, 'zz 101').length, 1);
  assert.equal(SB.search(real, 'demo air').length, 2);
  assert.equal(SB.search(real, '').length, 2);
});

test('Food ready and Flight checker typed by hand stay that far before the truck', () => {
  const sb = { seq: 0, entries: [] }, e = SB.add(sb, real[0]);
  let [f] = SB.build(sb, ctx);
  assert.equal(SB.setBeforeTruck(e, 'food', '03:30', f.plan.truck), true); // truck 06:00 → 150 min before
  assert.equal(SB.setBeforeTruck(e, 'checker', '0515', f.plan.truck), true);
  [f] = SB.build(sb, ctx);
  assert.equal(f.plan.food, 3 * 60 + 30);
  assert.equal(f.plan.checker, 5 * 60 + 15);
  SB.setField(e, 'truck', '07:00');
  [f] = SB.build(sb, ctx);
  assert.equal(f.plan.food, 4 * 60 + 30); // follows the truck
  SB.setBeforeTruck(e, 'food', '');
  [f] = SB.build(sb, ctx);
  assert.equal(f.plan.food, 7 * 60 - 120); // back to the rule (120 min)
  assert.equal(SB.setBeforeTruck(e, 'food', 'xx', 360), false);
});
