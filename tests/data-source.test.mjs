// Run with: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const DS = createRequire(import.meta.url)('../js/data-source.js');

// Fictive unit tab: title rows, header row, data. Columns read by name.
const UNIT = [
  'DEMO TITLE ROW,,,,,,,,',
  '1=MON 2=TUE 3=WED 4=THU 5=FRI 6=SAT 7=SUN | Daily = 1234567,,,,,,,,',
  'SI,Airline,H/W,Flight,ETA,ETD,Sealing,Truck Dep,Days,FLIGHT_OUT,FLIGHT_IN,CALLSIGN,ACTIVE,AUTO_STA,AUTO_STD,AUTO_DAYS,STATUS',
  '1,Demo Air One,Halal,ZZ101,06:10,08:40,05:00,06:00,1234567,,,,,,,,',
  '2,,,,,,,,,,,,,,,,',
  '3,"Demo, Two",Western,ZY0202,16:30,19:00,15:00,16:00,135,ZY203,ZY201,,,,,,',
  '4,Demo Air One,Halal,ZZ109,,09:00,05:15,06:15,0,,,,,,,,',
  '5,,,ZZ300,,,,,,,,,,10:00,12:00,246,Resolved',
  '6,,,ZZ400,,,,,,,,,,,,,',
  '7,Demo Air One,,ZZ500,07:00,09:00,,,daily,,,,NO,,,,',
  '8,Unknown Air,,QQ1,07:00,09:00,,,1,,,,,,,,',
  '9,Demo Air One,,1234,07:00,09:00,,,1,,,,,,,,',
  '10,Demo Air One,,ZZ0101,06:10,08:40,05:00,06:00,1,,,,,,,,',
].join('\r\n');
const AIRLINES = 'NAME,COLOR,IATA,ICAO,DEFAULT_PROFILE\nDemo Air One,#fff,ZZ,ZZZ,\n"Demo, Two",#000,ZY,ZZY,';
const RULES = 'KEY,VALUE,DESCRIPTION\nALERT_DEFAULT_MIN,15,x\nAIRPORT_ICAO,XXXX,x';
const BOX = 'UNIT,SI,FLIGHT,DAY,OVERRIDE\n,1,ZZ101,D-1,10:40\nOTHER,3,ZY202,D,11:00';

test('parseCSV handles quotes, escaped quotes and CRLF', () => {
  assert.deepEqual(DS.parseCSV('a,"b,c","d ""e"""\r\n1,2,3'), [['a', 'b,c', 'd "e"'], ['1', '2', '3']]);
});

test('parseDays', () => {
  assert.deepEqual(DS.parseDays('daily').length, 7);
  assert.deepEqual(DS.parseDays('0'), []);
  assert.deepEqual(DS.parseDays('531'), ['MON', 'WED', 'FRI']);
});

test('tab parsers find their header row by name', () => {
  const al = DS.parseAirlines(DS.parseCSV('A,B\nNAME,COLOR,IATA,ICAO\nDemo Air One,#fff,zz,zzz\n,,,'));
  assert.equal(al.length, 1);
  assert.equal(al[0].icao, 'ZZZ');
  assert.deepEqual(DS.parseSettings(DS.parseCSV('KEY,VALUE,DESCRIPTION\nALERT_DEFAULT_MIN,15,x')), { ALERT_DEFAULT_MIN: '15' });
  assert.deepEqual(DS.parseBoxTime(DS.parseCSV('SI,FLIGHT,DAY,OVERRIDE\n,ZZ101,d-1,10:40')),
    [{ unit: '', si: null, flight: 'ZZ101', day: 'D-1', override: '10:40' }]);
});

function build() {
  const raw = DS.readUnitRows(DS.parseCSV(UNIT, true));
  return DS.buildUnit(raw, { unit: 'DEMO', defaultUnit: 'DEMO', airlines: DS.parseAirlines(DS.parseCSV(AIRLINES)), settings: {}, boxTime: DS.parseBoxTime(DS.parseCSV(BOX)) });
}

test('unit build: manual values win, AUTO_* fill the gaps, inactive rows hidden', () => {
  const b = build();
  const by = f => b.rows.find(r => r.flight === f);
  assert.equal(by('ZY0202').flightIn, 'ZY201');
  assert.deepEqual(by('ZY0202').callsigns, ['ZZY201']);
  assert.equal(by('ZZ300').etd, '12:00');
  assert.equal(by('ZZ300').src.etd, 'auto');
  assert.equal(by('ZZ300').airline, 'Demo Air One'); // from the flight prefix
  assert.deepEqual(by('ZZ300').days, ['TUE', 'THU', 'SAT']);
  assert.equal(by('ZZ300').truck, '09:30'); // TURN rule filled the empty Truck
  assert.equal(by('ZZ300').src.truck, 'rule');
  assert.equal(by('ZZ101').status, 'Manual override');
  assert.equal(by('ZZ400').status, 'Unresolved');
  assert.deepEqual(by('ZZ500').days, []);
  assert.ok(!b.flights.some(f => f.flight === 'ZZ109' || f.flight === 'ZZ500' || f.flight === 'ZZ400'));
});

test('Box Time: BoxTime override for the matching unit, rule otherwise', () => {
  const b = build(), by = f => b.rows.find(r => r.flight === f);
  assert.equal(by('ZZ101').box.source, 'override');
  assert.equal(by('ZZ101').box.m, 10 * 60 + 40);
  assert.equal(by('ZY0202').box.source, 'rule'); // override belongs to another unit
  assert.equal(by('ZY0202').box.day, 'D');
});

test('data health: empty row, malformed number, unknown airline, Days = 0, duplicates, never a crash', () => {
  const msgs = build().health.map(h => h.level + ' ' + (h.flight || '') + ' ' + h.msg);
  const has = re => assert.ok(msgs.some(m => re.test(m)), 'missing: ' + re + '\n' + msgs.join('\n'));
  has(/^info .*Empty row \(SI 2\)/);
  has(/^error .*Malformed flight number "1234"/);
  has(/^warn QQ1 .*Unknown Air/);
  has(/^info ZZ109 .*DAYS = 0/);
  has(/^info ZZ500 .*ACTIVE = NO/);
  has(/^warn ZZ400 .*Unresolved/);
  has(/^error ZZ0101 .*Duplicate of ZZ101/);
  has(/^check ZZ101 .*Truck/);
  assert.doesNotThrow(() => DS.buildUnit([{ _row: 3, FLIGHT: 'ZZ1', ETA: 'xx', DAYS: '9' }], { unit: 'U', airlines: [], settings: {}, boxTime: [] }));
});

test('per-day statistics are computed', () => {
  const s = build().stats;
  assert.equal(s.length, 7);
  assert.ok(s.find(d => d.day === 'MON').flights >= 2);
});

function memStorage() { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)) }; }
const cfg = {
  SHEET_ID: 'SHEETID', DEFAULT_UNIT: 'DEMO', SHEET_TAB_GIDS: { DEMO: '0', Airlines: '11', BoxTime: '33' },
  LOCAL_DATA_URL: 'data/local-data.json', sheetTabUrl: g => 'https://pub/tab?gid=' + g,
};

test('?unit= picks the tab; gviz by name first, published CSV second, then cache, then local file', async () => {
  const storage = memStorage();
  let gviz = true, pub = true;
  const calls = [];
  const local = { csv: { RULES: RULES } };
  const fetch = async url => {
    calls.push(url);
    if (url === 'data/local-data.json') return { ok: true, json: async () => local };
    if (url.includes('/gviz/')) {
      if (!gviz) throw new Error('cors');
      const name = decodeURIComponent(/sheet=([^&]+)/.exec(url)[1]);
      if (name === 'DEMO') return { ok: true, text: async () => UNIT };
      return { ok: true, text: async () => '"Read me first"' }; // gviz returns the first tab for an unknown name
    }
    if (!pub) throw new Error('down');
    if (url.includes('gid=0')) return { ok: true, text: async () => UNIT };
    if (url.includes('gid=11')) return { ok: true, text: async () => AIRLINES };
    if (url.includes('gid=33')) return { ok: true, text: async () => BOX };
    return { ok: false, status: 404 };
  };
  const ds = DS.create(cfg, { fetch, storage, search: '?unit=demo' });
  assert.equal(ds.unit, 'DEMO');
  let st = await ds.refresh();
  assert.equal(st.tabs.flights.source, 'sheet');
  assert.equal(st.tabs.flights.via, 'gviz');
  assert.equal(st.tabs.airlines.via, 'pub'); // gviz answered with the wrong tab
  assert.equal(st.tabs.settings.source, 'local');
  assert.equal(ds.setting('ALERT_DEFAULT_MIN', 10), 15);
  assert.equal(ds.airlineForFlight('ZZ0109'), 'Demo Air One');
  assert.deepEqual(ds.icaoPrefixes(), { ZZ: 'ZZZ', ZY: 'ZZY' });

  gviz = false;
  st = await ds.refresh();
  assert.equal(st.tabs.flights.via, 'pub');
  const n = calls.length;
  await ds.refresh(); // gviz is skipped for a while after a failure
  assert.ok(!calls.slice(n).some(u => u.includes('/gviz/')));

  pub = false;
  st = await ds.refresh();
  assert.equal(st.tabs.flights.source, 'cache');
  assert.equal(st.tabs.flights.error, 'fetch');
  assert.ok(st.flights.length >= 3);
});

test('a missing unit tab is reported in data health, not a crash', async () => {
  const ds = DS.create(cfg, { fetch: async () => ({ ok: false, status: 404 }), storage: memStorage(), search: '?unit=NOPE' });
  const st = await ds.refresh();
  assert.equal(st.flights.length, 0);
  assert.ok(st.health.some(h => h.level === 'error' && /NOPE/.test(h.msg)));
});

test('unit names are sanitised', () => {
  const ds = DS.create(cfg, { fetch: async () => ({ ok: false }), storage: memStorage(), search: '?unit=<script>' });
  assert.equal(ds.unit, 'DEMO');
});

test('AeroDataBox live columns: kept per row, "No matching hours" in Data health when the Sheet differs', () => {
  const tab = [
    'FLIGHT,ETA,ETD,DAYS,AUTO_LIVE_DATE,AUTO_ARR_SCHED,AUTO_ARR_REVISED,AUTO_DEP_SCHED,AUTO_DEP_STATUS,AUTO_CHECKED_AT',
    'ZZ101,06:10,08:40,1234567,2026-10-06,2026-10-06 06:10,2026-10-06 06:40,2026-10-06 08:40,Expected,2026-10-06 04:00',
    'ZZ109,07:00,09:00,1234567,2026-10-06,2026-10-06 07:15,,2026-10-06 09:00,Expected,2026-10-06 04:00',
    'ZZ120,,21:55,1234567,2026-10-06,,,2026-10-06 22:30,Expected,2026-10-06 04:00',
  ].join('\n');
  const b = DS.buildUnit(DS.readUnitRows(DS.parseCSV(tab, true)), { unit: 'DEMO', defaultUnit: 'DEMO', airlines: DS.parseAirlines(DS.parseCSV(AIRLINES)), settings: {}, boxTime: [] });
  const r = b.rows.find(x => x.flight === 'ZZ101');
  assert.deepEqual([r.adb.date, r.adb.arrRevised, r.adb.depStatus, r.adb.checkedAt], ['2026-10-06', '2026-10-06 06:40', 'Expected', '2026-10-06 04:00']);
  assert.equal(r.eta, '06:10'); // the Sheet time stays the plan
  assert.ok(b.health.some(h => h.msg === 'No matching: theoretical ETD changed: 22:30 (Sheet 21:55, API ADB 2026-10-06)'));
  const msgs = b.health.filter(h => /No matching hours/.test(h.msg));
  assert.equal(msgs.length, 1);
  assert.match(msgs[0].msg, /^No matching hours: Sheet ETA 07:00, API ADB 07:15 \(2026-10-06\)$/);
  assert.equal(b.rows.find(x => x.flight === 'ZZ109').adb.depSched, '2026-10-06 09:00');
});

test('unit settings: AIRPORT_IATA alone takes the airport from the Airports tab, never the global one', () => {
  const airports = DS.parseAirports(DS.parseCSV('ICAO,IATA,NAME,LAT,LON\nXAAA,AAA,Demo A,-10.5,20.25\nXBBB,BBB,Demo B,1,2'));
  const base = { AIRPORT_ICAO: 'XBBB', AIRPORT_LAT: '1', AIRPORT_LON: '2', TIMEZONE: 'UTC' };
  const s = DS.unitSettings(base, { AIRPORT_IATA: 'aaa' }, airports);
  assert.deepEqual([s.AIRPORT_ICAO, s.AIRPORT_LAT, s.AIRPORT_LON, s.TIMEZONE], ['XAAA', '-10.5', '20.25', 'UTC']);
  const unknown = DS.unitSettings(base, { AIRPORT_IATA: 'ZZZ' }, airports);
  assert.equal(unknown.AIRPORT_ICAO, undefined); // not guessed
  assert.equal(DS.unitSettings(base, { AIRPORT_IATA: 'AAA', AIRPORT_ICAO: 'XCCC' }, airports).AIRPORT_ICAO, 'XCCC');
  assert.equal(DS.unitSettings(base, {}, airports).AIRPORT_ICAO, 'XBBB');
});

test('active unit chosen in the Sheet: the screen switches to it unless ?unit= is given', async () => {
  const store = new Map();
  const env = (search) => ({
    search, storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    fetch: async (url) => {
      const name = decodeURIComponent((/sheet=([^&]+)/.exec(url) || [])[1] || '');
      const tabs = { RULES: 'KEY,VALUE\nACTIVE_UNITS,BETA', AAA: 'FLIGHT\nZZ1', BETA: 'FLIGHT\nZZ2' };
      return { ok: true, text: async () => tabs[name] || '' };
    },
  });
  const cfg = { SHEET_ID: 'x', DEFAULT_UNIT: 'AAA', SHEET_TAB_GIDS: {} };
  const a = DS.create(cfg, env(''));
  assert.equal(a.unit, 'AAA');
  assert.equal((await a.refresh()).switchTo, 'BETA');
  assert.equal(DS.create(cfg, env('')).unit, 'BETA'); // remembered after the reload
  assert.equal((await DS.create(cfg, env('?unit=AAA')).refresh()).switchTo, ''); // explicit address wins
});

test('TSU end per airline and deadhead positions per flight', () => {
  const tab = 'FLIGHT,AIRLINE,DAYS,ETA,ETD,DEADHEAD\nZZ101,Demo Air One,1,16:15,19:10,"G1, G4"\nZY202,"Demo, Two",1,10:00,11:00,\n';
  const al = 'NAME,IATA,ICAO,TSU_END\nDemo Air One,ZZ,ZZZ,BOX-120\n"Demo, Two",ZY,ZZY,12:00\n';
  const b = DS.buildUnit(DS.readUnitRows(DS.parseCSV(tab, true)), { unit: 'U', defaultUnit: 'U', airlines: DS.parseAirlines(DS.parseCSV(al)), settings: {}, boxTime: [] });
  const [a, c] = b.flights;
  assert.deepEqual(a.deadhead, ['G1', 'G4']);
  assert.equal(a.tsu.from, 'airline');
  assert.equal(a.tsu.day, a.box.day);
  assert.equal(a.tsu.m, a.box.m - 120);
  assert.deepEqual(c.deadhead, []);
  assert.equal(c.tsu.m, 12 * 60);
  const none = DS.buildUnit(DS.readUnitRows(DS.parseCSV(tab, true)), { unit: 'U', defaultUnit: 'U', airlines: [], settings: {}, boxTime: [] });
  assert.equal(none.flights[0].tsu, null);
});

test('Devices tab: one row per screen, lists split on commas', () => {
  const d = DS.parseDevices(DS.parseCSV('ID,NAME,TOKEN,PAGES,AIRLINES,ALERT_GOALS,ALERT_AIRLINES,ALERT_MIN\nTV1,Kitchen TV,k7x,"timeline,production",Demo Air One,"seal,truck",,20\n,,,,,,,'));
  assert.equal(d.length, 1);
  assert.deepEqual(d[0].pages, ['timeline', 'production']);
  assert.deepEqual(d[0].alertGoals, ['seal', 'truck']);
  assert.equal(d[0].alertMin, 20);
  assert.equal(d[0].token, 'k7x');
});

test('timing rules per airline (Airlines tab) win over the unit rules for its flights only', () => {
  const tab = 'FLIGHT,AIRLINE,DAYS,ETA,ETD,DURATION_MIN\nZZ101,Demo Air One,1,16:15,17:30,600\nZY202,Demo Two,1,16:15,17:30,600\n';
  const al = 'NAME,IATA,ICAO,SEAL_TO_TRUCK_WIDE_MIN,TURN_TRUCK_OFFSET_MIN,BOX_LONG_HAUL_MIN\nDemo Air One,ZZ,ZZZ,90,-20,600\nDemo Two,ZY,ZZY,,,\n';
  const b = DS.buildUnit(DS.readUnitRows(DS.parseCSV(tab, true)), { unit: 'U', defaultUnit: 'U', airlines: DS.parseAirlines(DS.parseCSV(al)), settings: { LONG_HAUL_MIN: '300' }, boxTime: [] });
  const [a, c] = b.flights;
  assert.equal(a.rulesFrom, 'airline');
  assert.equal(a.truck, '15:55'); // ETA - 20
  assert.equal(a.sealing, '14:25'); // long haul: Truck - 90
  assert.equal(a.box.m, 7 * 60 + 30); // long haul: ETD 17:30 - 10h (airline)
  assert.equal(c.rulesFrom, 'unit');
  assert.equal(c.truck, '15:45');
  assert.equal(c.sealing, '13:45');
  assert.equal(c.box.m, 5 * 60 + 30); // long haul: ETD 17:30 - 12h (unit)
});

test('night stop: the inbound landing the day before is kept for display (ETA "D-1 hh:mm" or AUTO_STA)', () => {
  const ctx = { unit: 'U', airlines: [], settings: {}, boxTime: [] };
  const b = DS.buildUnit([
    { _row: 3, FLIGHT: 'ZZ1', AUTO_STA: 'D-1 16:55', AUTO_STD: '12:40', AUTO_FLIGHT_IN: 'ZZ2', AUTO_DAYS: '1234567' },
    { _row: 4, FLIGHT: 'ZZ3', ETA: 'D-1 21:37', ETD: '07:15', FLIGHT_IN: 'ZZ8', DAYS: '1' },
    { _row: 5, FLIGHT: 'ZZ5', ETA: '05:30', ETD: '07:15', AUTO_STA: 'D-1 22:00', DAYS: '1' },
  ], ctx);
  const r = n => b.rows.find(x => x.flight === n);
  assert.deepEqual(r('ZZ1').nightStop, { time: '16:55', src: 'auto' });
  assert.equal(r('ZZ1').eta, '');
  assert.equal(r('ZZ1').flightIn, 'ZZ2');
  assert.equal(r('ZZ1').plan ? r('ZZ1').plan.profile : 'DAYSTOP', 'DAYSTOP');
  assert.deepEqual(r('ZZ3').nightStop, { time: '21:37', src: 'manual' });
  assert.equal(r('ZZ3').eta, '');
  assert.ok(!b.health.some(h => h.flight === 'ZZ3' && h.level === 'error'), 'a typed "D-1 hh:mm" ETA is not an error');
  assert.equal(r('ZZ5').nightStop, null, 'a same-day ETA wins');
});

test('applyEdits replays Settings edits over the Sheet rows (relay rules)', () => {
  const rows = DS.parseCSV('TITLE,,\nFLIGHT,DAYS,ACTIVE\nZZ101,,\nZZ0202,135,\n,,\nZZ300,1,', true);
  const out = DS.applyEdits(rows, [
    { action: 'saveRows', rows: [{ match: { FLIGHT: 'ZZ0101', DAYS: '' }, values: { ACTIVE: 'NO' } }, { match: { FLIGHT: 'GONE1', DAYS: '' }, values: { ACTIVE: 'NO' } }] },
    { action: 'saveRow', match: { FLIGHT: 'ZZ202', DAYS: '135' }, values: { ETA: '10:00', AUTO_STA: 'x' } },
    { action: 'saveRow', match: null, values: { FLIGHT: 'ZZ900', DAYS: '7' } },
    { action: 'deleteRow', match: { FLIGHT: 'ZZ300', DAYS: '1' } },
  ], 'FLIGHT');
  const t = DS.readUnitRows(out).map(o => [o.FLIGHT, o.ACTIVE || '', o.ETA || '', o.AUTO_STA || '']);
  assert.deepEqual(t, [['ZZ101', 'NO', '', ''], ['ZZ0202', '', '10:00', ''], ['ZZ900', '', '', '']]); // no row created for GONE1
  const kv = DS.parseSettings(DS.applyEdits([], [{ action: 'setKv', name: 'seal_to_truck_min', value: '45' }], 'KEY'));
  assert.equal(kv.SEAL_TO_TRUCK_MIN, '45');
});

test('with SHEET_WRITE off, edits stay on the device and nothing is posted', async () => {
  const storage = memStorage(), posts = [];
  const fetch = async (url, o) => {
    if (o && o.method === 'POST') { posts.push(url); return { ok: true, json: async () => ({ ok: true }) }; }
    if (url.includes('gid=0')) return { ok: true, text: async () => UNIT };
    if (url.includes('gid=11')) return { ok: true, text: async () => AIRLINES };
    if (url.includes('gid=22')) return { ok: true, text: async () => RULES + '\nLIVE_RELAY_URL,https://relay.example/x,' };
    return { ok: false, status: 404 };
  };
  const c = Object.assign({}, cfg, { SHEET_ID: '' });
  const ds = DS.create(c, { fetch, storage, search: '?unit=demo' });
  assert.equal(ds.writeSheet, false);
  let st = await ds.refresh();
  assert.ok(st.flights.some(f => f.flight === 'ZZ101'));
  const r = await ds.edit({ key: 'k', tab: 'DEMO', action: 'saveRow', match: { SI: '1', FLIGHT: 'ZZ101' }, values: { ACTIVE: 'NO' } });
  assert.deepEqual(r, { ok: true, local: true });
  assert.equal(posts.length, 0);
  st = await ds.refresh();
  assert.ok(!st.flights.some(f => f.flight === 'ZZ101'));
  assert.equal(ds.localEditCount(), 1);
  ds.clearLocalEdits();
  st = await ds.refresh();
  assert.ok(st.flights.some(f => f.flight === 'ZZ101'));
});

test('rules per flight (columns of its row) win over the airline and the unit rules', () => {
  const al = DS.parseAirlines(DS.parseCSV('NAME,IATA,ICAO,SEAL_TO_TRUCK_MIN,TSU_END\nDemo Air One,ZZ,ZZZ,40,14:00'));
  const raw = [
    { _row: 2, FLIGHT: 'ZZ101', AIRLINE: 'Demo Air One', ETA: '06:00', ETD: '07:30', DAYS: 'daily' },
    { _row: 3, FLIGHT: 'ZZ102', AIRLINE: 'Demo Air One', ETA: '06:00', ETD: '07:30', DAYS: 'daily', SEAL_TO_TRUCK_MIN: '55', TSU_END: '120' },
  ];
  const b = DS.buildUnit(raw, { unit: 'DEMO', airlines: al, settings: {}, boxTime: [] });
  const by = f => b.rows.find(r => r.flight === f);
  assert.equal(by('ZZ101').plan.sealGap, 40);
  assert.equal(by('ZZ101').rulesFrom, 'airline');
  assert.equal(by('ZZ102').plan.sealGap, 55);
  assert.equal(by('ZZ102').rulesFrom, 'flight');
  assert.equal(by('ZZ102').tsuRuleText, '120');
  assert.equal(by('ZZ102').tsuRuleFrom, 'flight');
});
