/*
 * Ops On Time data source.
 * The only module that knows where data comes from: one Google Sheet, one tab per unit.
 * Each tab is read by name (gviz CSV), then from the published CSV (gid), then from the last good
 * read kept on this device, then from an optional non-versioned local file.
 * Reads never write. Edits from the Settings page: with SHEET_WRITE on (config.js) they go through the relay
 * (doPost, EDIT_KEY password); with it off (demo) they are kept on this device and replayed over every read.
 * edit({ tab, action, ... }) then refresh().
 * Public API: refresh(), get(), onChange(cb), setting(key, fallback), unit, airlineForFlight(), icaoPrefixes(), edit().
 */
(function (root, factory) {
  const api = factory(root.AngaRules || (typeof require === 'function' ? require('./rules.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.AngaDataSource = api; root.AngaData = api.create(root.ANGA_CONFIG, {
    fetch: (...a) => root.fetch(...a),
    storage: root.localStorage,
    search: root.location ? root.location.search : '',
  }); }
})(typeof window !== 'undefined' ? window : globalThis, function (R) {
  const DAY_NUM_MAP = { '1': 'MON', '2': 'TUE', '3': 'WED', '4': 'THU', '5': 'FRI', '6': 'SAT', '7': 'SUN' };
  const ALL_WEEK = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
  const CACHE_PREFIX = 'oot_csv_';
  const LEGACY_AIRLINES_KEY = 'cop_airlines';
  const GVIZ_RETRY_MS = 15 * 60 * 1000;
  const UNIT_KEY = 'oot_unit';

  /* ---------- parsing (pure) ---------- */

  // RFC 4180 CSV: quoted fields, "" escapes, commas and newlines inside quotes.
  // keepEmpty keeps blank rows so that row numbers match the Sheet.
  function parseCSV(text, keepEmpty) {
    const rows = [];
    let row = [], cur = '', inQ = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
        } else cur += c;
      } else if (c === '"') inQ = true;
      else if (c === ',') { row.push(cur.trim()); cur = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cur.trim()); rows.push(row); row = []; cur = '';
      } else cur += c;
    }
    if (cur !== '' || row.length) { row.push(cur.trim()); rows.push(row); }
    return keepEmpty ? rows : rows.filter(r => r.some(v => v !== ''));
  }

  function parseDays(str) {
    const s = String(str || '').replace(/\s/g, '');
    if (!s || s === '0') return [];
    if (s.toLowerCase() === 'daily' || s === '1234567') return ALL_WEEK.slice();
    return [...new Set([...s].map(c => DAY_NUM_MAP[c]).filter(Boolean))].sort((a, b) => ALL_WEEK.indexOf(a) - ALL_WEEK.indexOf(b));
  }
  function daysValid(str) { const s = String(str || '').replace(/\s/g, ''); return !s || /^(daily|[0-7]+)$/i.test(s); }

  // Header names: uppercase, spaces and slashes to underscores ("Truck Dep" -> TRUCK_DEP).
  function headKey(h) { return String(h || '').trim().toUpperCase().replace(/[\s/.-]+/g, '_').replace(/^_|_$/g, ''); }
  const ALIASES = {
    FLIGHT: ['FLIGHT', 'FLIGHT_NO', 'FLIGHT_NUMBER'], AIRLINE: ['AIRLINE'], MEAL: ['H_W', 'MEAL', 'MEAL_TYPE'],
    ETA: ['ETA', 'STA'], ETD: ['ETD', 'STD'], SEALING: ['SEALING', 'SEAL'], TRUCK: ['TRUCK_DEP', 'TRUCK', 'TRUCK_DEPARTURE'],
    TRUCKS: ['TRUCKS', 'TRUCK_ALLOCATION', 'TRUCKS_ALLOCATION', 'NB_TRUCKS'],
    TRUCK_GROUP: ['TRUCK_GROUP', 'SHARED_TRUCK', 'TRUCK_PAIR'],
  };
  function canon(k) { for (const [c, list] of Object.entries(ALIASES)) if (list.includes(k)) return c; return k; }

  // Generic tab: header row found by a required column (gviz may add a label row on top).
  function parseTable(rows, required) {
    const keep = rows.filter(r => r.some(v => v !== ''));
    const hi = required ? keep.findIndex(r => r.map(headKey).includes(required)) : 0;
    if (hi < 0 || !keep.length) return [];
    const head = keep[hi].map(h => h.trim().toUpperCase());
    return keep.slice(hi + 1).map(r => {
      const o = {};
      head.forEach((h, i) => { if (h) o[h] = (r[i] || '').trim(); });
      return o;
    });
  }

  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''); }

  // Timing rules an airline can set for its own flights (Airlines tab columns, empty = unit rule).
  const AIRLINE_RULES = ['SEAL_TO_TRUCK_MIN', 'SEAL_TO_TRUCK_WIDE_MIN', 'TURN_TRUCK_OFFSET_MIN', 'TURN_TRUCK_ETD_OFFSET_MIN', 'DAYSTOP_TRUCK_OFFSET_MIN', 'DAYSTOP_STRIP_OFFSET_MIN', 'DAY_STOP_MIN_GROUND', 'BOX_LONG_HAUL_MIN', 'BOX_SHORT_HAUL_MIN', 'CHECKER_TO_TRUCK_MIN', 'FOOD_TO_TRUCK_MIN'];
  function parseAirlines(rows) {
    return parseTable(rows, 'NAME').filter(o => o.NAME).map(o => ({
      rules: Object.fromEntries(AIRLINE_RULES.filter(k => o[k] !== undefined && String(o[k]).trim() !== '').map(k => [k, String(o[k]).trim()])),
      id: slug(o.NAME), name: o.NAME, color: o.COLOR || '', iata: (o.IATA || '').toUpperCase(), icao: (o.ICAO || '').toUpperCase(),
      callsign: o.CALLSIGN || '', defaultProfile: (o.DEFAULT_PROFILE || '').toUpperCase(), tsuEnd: o.TSU_END || '',
    }));
  }

  function parseSettings(rows) {
    const s = {};
    parseTable(rows, 'KEY').forEach(o => { if (o.KEY) s[o.KEY.toUpperCase()] = o.VALUE || ''; });
    return s;
  }

  // Optional "Devices" tab: one row per screen (TV, computer), found by its TOKEN (?device=TOKEN).
  function parseDevices(rows) {
    const list = v => String(v || '').split(/[,;|]+/).map(x => x.trim()).filter(Boolean);
    return parseTable(rows, 'ID').filter(o => o.ID).map(o => ({
      id: o.ID, name: o.NAME || '', token: o.TOKEN || '', pages: list(o.PAGES).map(x => x.toLowerCase()), airlines: list(o.AIRLINES),
      alertGoals: list(o.ALERT_GOALS).map(x => x.toLowerCase()), alertAirlines: list(o.ALERT_AIRLINES),
      alertMin: o.ALERT_MIN ? parseInt(o.ALERT_MIN, 10) || null : null, notes: o.NOTES || '',
    }));
  }

  // Optional "Airports" tab (only used by the schedule based estimate, off by default).
  function parseAirports(rows) {
    return parseTable(rows, 'ICAO').filter(o => o.ICAO && o.LAT && o.LON).map(o => ({ icao: o.ICAO.toUpperCase(), iata: (o.IATA || '').toUpperCase(), lat: parseFloat(o.LAT), lon: parseFloat(o.LON),
      // CITY and AIRPORT_NAME (optional columns): shown on the flight sheet; NAME is the older short label.
      city: o.CITY || o.NAME || '', name: o.AIRPORT_NAME || '' }))
      .filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lon));
  }

  // BoxTime tab: optional overrides. UNIT empty = default unit.
  function parseBoxTime(rows) {
    return parseTable(rows, 'FLIGHT').filter(o => o.FLIGHT).map(o => ({
      unit: (o.UNIT || '').toUpperCase(),
      si: o.SI ? parseInt(o.SI, 10) : null,
      flight: o.FLIGHT,
      day: (o.DAY || '').toUpperCase(),
      override: o.OVERRIDE || '',
    }));
  }

  // Raw rows of a unit tab, read by header name. Every row keeps its Sheet row number.
  function readUnitRows(rows) {
    const hi = rows.findIndex(r => r.map(headKey).map(canon).includes('FLIGHT'));
    if (hi < 0) return null;
    const head = rows[hi].map(h => canon(headKey(h)));
    const out = [];
    rows.slice(hi + 1).forEach((r, i) => {
      if (!r.some(v => v !== '')) return;
      const o = { _row: hi + 2 + i };
      head.forEach((h, j) => { if (h && o[h] === undefined) o[h] = (r[j] || '').trim(); });
      out.push(o);
    });
    return out;
  }

  /* ---------- unit build: effective values, plan, data health (pure) ---------- */

  const time = v => (R.t2m(v) === null ? '' : R.m2t(R.t2m(v)));
  // Night stop arrival: "D-1 21:40" (the aircraft lands the evening before the departure day). Returns "21:40" or ''.
  const prevDayTime = v => { const m = /^D\s*-\s*1\s+(\d{1,2}:\d{2})$/i.exec(String(v || '').trim()); return m ? time(m[1]) : ''; };

  // ctx: { unit, defaultUnit, airlines, settings, boxTime }. Returns { rows, flights, health, stats }.
  function buildUnit(raw, ctx) {
    const rules = R.readRules(k => ctx.settings[k]);
    // Flight time for long / short haul: DURATION_MIN, else the great-circle distance to the destination
    // (the departing leg, AUTO_DEST), else from the origin, at THEORETICAL_SPEED_KMH. null when unknown.
    const hub = { lat: parseFloat(ctx.settings.AIRPORT_LAT), lon: parseFloat(ctx.settings.AIRPORT_LON) };
    const speed = parseFloat(ctx.settings.THEORETICAL_SPEED_KMH) || 850;
    const apByCode = c => { const k = String(c || '').toUpperCase(); return k ? (ctx.airports || []).find(a => a.icao === k || a.iata === k) || null : null; };
    function haulMinutes(duration, dest, origin) {
      const d = parseInt(duration, 10);
      if (Number.isFinite(d) && d > 0) return d;
      const a = apByCode(dest) || apByCode(origin);
      if (!a || !Number.isFinite(hub.lat) || !Number.isFinite(hub.lon)) return null;
      const r = Math.PI / 180, h = Math.sin((a.lat - hub.lat) * r / 2) ** 2 + Math.cos(hub.lat * r) * Math.cos(a.lat * r) * Math.sin((a.lon - hub.lon) * r / 2) ** 2;
      return Math.round(2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h))) / speed * 60);
    }
    const airlines = ctx.airlines || [];
    const byName = new Map(airlines.map(a => [a.name.toLowerCase(), a]));
    const prefixes = icaoMap(airlines);
    const health = [];
    const flag = (level, o, msg) => health.push({ level, row: o ? o._row : null, si: o && o.SI ? o.SI : '', flight: o ? o.FLIGHT || '' : '', msg });
    const rows = [];

    (raw || []).forEach(o => {
      const flightRaw = o.FLIGHT || '';
      if (!flightRaw) {
        if (Object.keys(o).some(k => k !== '_row' && k !== 'SI' && o[k])) flag('error', o, 'No FLIGHT number: row ignored');
        else flag('info', o, 'Empty row' + (o.SI ? ' (SI ' + o.SI + ')' : '') + ': ignored');
        return;
      }
      const n = R.normFlight(flightRaw);
      if (!n) { flag('error', o, 'Malformed flight number "' + flightRaw + '": row ignored'); return; }
      const auto = k => o['AUTO_' + k] || '';
      ['ETA', 'ETD', 'SEALING', 'TRUCK'].forEach(k => { if (o[k] && R.t2m(o[k]) === null && !(k === 'ETA' && prevDayTime(o[k]))) flag('error', o, k + ' "' + o[k] + '" is not a time (HH:MM): ignored'); });
      if (!daysValid(o.DAYS)) flag('error', o, 'DAYS "' + o.DAYS + '" not understood (use 1 to 7, daily or 0)');
      const eta = time(o.ETA) || time(auto('STA')), etd = time(o.ETD) || time(auto('STD'));
      // Night stop: no arrival on the day, the inbound lands the day before (ETA "D-1 hh:mm" typed, else AUTO_STA).
      // Display only: the flight keeps the no-STA plan (day stop), nothing is computed from this time.
      const nsTime = eta ? '' : prevDayTime(o.ETA) || (time(o.ETA) ? '' : prevDayTime(auto('STA')));
      const nightStop = nsTime ? { time: nsTime, src: prevDayTime(o.ETA) ? 'manual' : 'auto' } : null;
      const manualTimes = !!(time(o.ETA) || time(o.ETD));
      const daysText = o.DAYS !== undefined && o.DAYS !== '' ? o.DAYS : auto('DAYS');
      let days = parseDays(daysText);
      const active = String(o.ACTIVE || '').trim().toUpperCase();
      const cancelled = active === 'CANCELLED' || active === 'CANCELED';
      if (active === 'NO' || active === 'FALSE' || active === '0') { days = []; flag('info', o, 'ACTIVE = NO: not shown'); }
      else if (String(daysText).trim() === '0') flag('info', o, 'DAYS = 0: not shown');
      else if (!daysText && (eta || etd)) { days = ALL_WEEK.slice(); flag('warn', o, 'No DAYS: shown every day'); }
      // airline: AIRLINE column, then AUTO_AIRLINE, then the Airlines tab by flight prefix
      let airlineName = o.AIRLINE || auto('AIRLINE');
      let al = airlineName ? byName.get(airlineName.toLowerCase()) : null;
      const byPrefix = airlines.find(a => (n.kind === 'IATA' ? a.iata : a.icao) === n.prefix && (a.iata || a.icao));
      if (!airlineName && byPrefix) { al = byPrefix; airlineName = byPrefix.name; }
      if (airlineName && !al) flag('warn', o, 'Airline "' + airlineName + '" is not in the Airlines tab');
      if (al && !al.iata && !al.icao) flag('warn', o, 'Airline "' + al.name + '" has no IATA / ICAO code: tracking uses the flight prefix ' + n.prefix + (byPrefix ? ' (' + byPrefix.name + ', ' + (byPrefix.icao || '?') + ')' : ''));
      else if (al && al.iata && n.kind === 'IATA' && al.iata !== n.prefix) flag('warn', o, 'Flight prefix ' + n.prefix + ' does not match ' + al.name + ' (' + al.iata + ')');
      const flightIn = o.FLIGHT_IN || auto('FLIGHT_IN');
      // FLIGHT_IN unknown: the departing number, then number - 1 and + 1 are tried (live tracking keeps
      // only the aircraft really flying to the airport, with a matching route).
      const inCalls = R.callsigns(flightIn || flightRaw, prefixes);
      const inGuess = flightIn ? [] : R.neighbours(flightRaw).flatMap(x => R.callsigns(x, prefixes).slice(0, 1));
      const extra = [o.CALLSIGN, auto('CALLSIGN')].map(c => String(c || '').toUpperCase().replace(/\s+/g, '')).filter(c => /^[A-Z0-9]{3,8}$/.test(c));
      if (!inCalls.length && !extra.length && days.length) flag('warn', o, 'No ICAO code for prefix ' + n.prefix + ': live tracking impossible (add it to Airlines or fill CALLSIGN)');
      const status = o.STATUS || (manualTimes ? 'Manual override' : eta || etd ? 'Resolved' : 'Unresolved');
      if (!eta && !etd) flag(days.length || !daysText ? 'warn' : 'info', o, 'Unresolved: no ETA / ETD (manual or automatic) yet');
      const row = {
        flight: flightRaw, eta, etd, sealing: time(o.SEALING), truck: time(o.TRUCK), strip: time(o.STRIP),
        profile: o.RULE_PROFILE || '',
        aircraft: auto('AIRCRAFT'), durationMin: o.DURATION_MIN || '', haulMin: haulMinutes(o.DURATION_MIN, auto('DEST'), o.ORIGIN_ICAO || auto('ORIGIN')), airlineIata: al ? al.iata : '', airlineIcao: al ? al.icao : '', defaultProfile: al ? al.defaultProfile : '',
      };
      // Airline timing rules (Airlines tab) over the unit rules.
      // Rules of this flight (same columns on its row, set in Settings > Rules per flight) over the airline's.
      const own = Object.fromEntries(AIRLINE_RULES.filter(k => String(o[k] || '').trim() !== '').map(k => [k, String(o[k]).trim()]));
      const hasAl = al && Object.keys(al.rules || {}).length, hasOwn = Object.keys(own).length;
      const rowRules = hasAl || hasOwn ? R.readRules(k => (own[k] !== undefined ? own[k] : al && al.rules && al.rules[k] !== undefined ? al.rules[k] : ctx.settings[k])) : rules;
      const plan = R.computeRow(row, rowRules);
      // Truck allocation (1 to 4): the flight's TRUCKS column, else the rule of its aircraft type (API), else none.
      const trucks = R.truckAllocation(o.TRUCKS, row.aircraft, rowRules);
      if (String(o.TRUCKS || '').trim() && !(trucks && trucks.source === 'manual')) flag('warn', o, 'TRUCKS "' + o.TRUCKS + '" not understood (1 to 4)');
      if (o.ETA && !time(o.ETA) && auto('STA')) flag('info', o, 'Using AUTO_STA ' + auto('STA'));
      if (nightStop) flag('info', o, 'Arrives the day before (D-1 ' + nightStop.time + '): night stop');
      const si = o.SI && /^\d+$/.test(o.SI) ? parseInt(o.SI, 10) : null;
      // AeroDataBox live columns (relay): kept raw, read for today by the live runtime.
      const adb = auto('LIVE_DATE') ? {
        date: auto('LIVE_DATE'), arrStatus: auto('ARR_STATUS'), arrSched: auto('ARR_SCHED'), arrRevised: auto('ARR_REVISED'), arrActual: auto('ARR_ACTUAL'),
        depStatus: auto('DEP_STATUS'), depSched: auto('DEP_SCHED'), depRevised: auto('DEP_REVISED'), depActual: auto('DEP_ACTUAL'),
        origin: auto('ORIGIN'), dest: auto('DEST'), reg: auto('REG'), hex: auto('HEX'), aircraft: auto('AIRCRAFT'), prevAircraft: auto('AIRCRAFT_PREV'),
        terminal: auto('TERMINAL'), gate: auto('GATE'), updatedUtc: auto('UPDATED_UTC'), checkedAt: auto('CHECKED_AT'),
      } : null;
      // Sheet time against the airline's scheduled time: equal = OK, else "No matching hours".
      if (adb) [['ETA', eta, adb.arrSched], ['ETD', etd, adb.depSched]].forEach(([k, mine, theirs]) => {
        const m = R.schedMatch(R.t2m(mine), R.t2m(String(theirs).slice(11, 16)));
        if (m && m !== 'ok') flag('check', o, k === 'ETD'
          ? 'No matching: theoretical ETD changed: ' + String(theirs).slice(11, 16) + ' (Sheet ' + mine + ', API ADB ' + adb.date + ')'
          : 'No matching hours: Sheet ' + k + ' ' + mine + ', API ADB ' + String(theirs).slice(11, 16) + ' (' + adb.date + ')');
      });
      rows.push({
        id: ctx.unit + ':' + (si !== null ? 'si' + si : 'r' + o._row) + ':' + n.norm,
        unit: ctx.unit, row: o._row, si, norm: n.norm,
        airline: airlineName || n.prefix, mealType: (o.MEAL || '').toLowerCase(), flight: flightRaw,
        eta, etd, sealing: time(o.SEALING) || R.m2t(plan.seal), truck: time(o.TRUCK) || R.m2t(plan.truck), strip: plan.strip === null ? '' : time(o.STRIP) || R.m2t(plan.strip), nightStop,
        days, flightOut: o.FLIGHT_OUT || '', flightIn, callsigns: [...new Set(inCalls.concat(extra))], inGuess, outCallsigns: R.callsigns(o.FLIGHT_OUT || flightRaw, prefixes),
        originIcao: (o.ORIGIN_ICAO || auto('ORIGIN') || '').toUpperCase(), durationMin: o.DURATION_MIN ? parseInt(o.DURATION_MIN, 10) || null : null, haulMin: row.haulMin,
        status, notes: o.NOTES || '', cancelled, aircraft: row.aircraft, adb, trucks, truckGroup: String(o.TRUCK_GROUP || '').trim().toUpperCase(),
        src: { eta: time(o.ETA) ? 'manual' : eta ? 'auto' : '', etd: time(o.ETD) ? 'manual' : etd ? 'auto' : '', sealing: plan.sealSource, truck: plan.truckSource,
          days: o.DAYS ? 'manual' : auto('DAYS') ? 'auto' : '', flightIn: o.FLIGHT_IN ? 'manual' : auto('FLIGHT_IN') ? 'auto' : '' },
        plan, input: row, raw: o, rulesFrom: hasOwn ? 'flight' : rowRules === rules ? 'unit' : 'airline', rowRules, ownRules: own,
        // TSU end rule of the flight (its TSU_END column), else the airline's (Airlines tab), else RULES TSU_END; deadhead galley positions.
        tsuRuleText: o.TSU_END || (al && al.tsuEnd) || ctx.settings.TSU_END || '',
        tsuRuleFrom: o.TSU_END ? 'flight' : al && al.tsuEnd ? 'airline' : ctx.settings.TSU_END ? 'RULES' : '',
        deadhead: String(o.DEADHEAD || o.DEADHEAD_POSITIONS || '').split(/[,;|]+/).map(x => x.trim()).filter(Boolean),
      });
    });

    // Flights in one truck (TRUCK_GROUP): the earliest truck of the group for all, Sealing by the rule follows.
    R.shareTrucks(rows.filter(f => f.days.length));
    rows.forEach(f => {
      if (!f.plan.truckShared || !f.plan.truckShared.moved) return;
      f.truck = R.m2t(f.plan.truck);
      if (f.plan.sealSource !== 'manual') f.sealing = R.m2t(f.plan.seal);
      health.push({ level: 'info', row: f.row, si: f.si || '', flight: f.flight, msg: 'Shared truck ' + f.plan.truckShared.group + ' with ' + f.plan.truckShared.with.join(', ') + ': truck ' + f.truck + ' (' + f.plan.truckShared.moved + ' min)' });
    });
    // Box Time: rule for every flight, BoxTime tab as override (UNIT, then SI or FLIGHT).
    rows.forEach(f => {
      const b = (ctx.boxTime || []).find(x => (x.unit ? x.unit === ctx.unit : ctx.unit === ctx.defaultUnit) &&
        (x.si !== null && f.si !== null ? x.si === f.si : R.sameFlight(x.flight, f.flight)));
      const rule = f.plan.box, ov = b ? R.t2m(b.override) : null;
      f.box = ov !== null ? { day: b.day || (rule ? rule.day : 'D'), dayOff: R.dayOffOf(b.day || (rule ? rule.day : 'D')), m: ov, source: 'override', rule } : rule ? Object.assign({ source: 'rule', rule }, rule) : null;
      const tr = R.parseTsuRule(f.tsuRuleText);
      if (f.tsuRuleText && !tr) health.push({ level: 'warn', row: f.row, si: f.si || '', flight: f.flight, msg: 'TSU_END "' + f.tsuRuleText + '" not understood (use HH:MM or minutes before the Box Time)' });
      f.tsu = tr && f.box ? Object.assign({ rule: tr.text, from: f.tsuRuleFrom }, R.tsuSlot(f.box, tr)) : null;
    });

    // duplicates and rule gaps (active rows only)
    const act = rows.filter(f => f.days.length);
    const overlap = (a, b) => a.days.some(d => b.days.includes(d));
    act.forEach((f, i) => act.slice(i + 1).forEach(g => {
      if (!overlap(f, g)) return;
      const ref = x => (x.si !== null ? 'SI ' + x.si : 'row ' + x.row);
      if (f.norm === g.norm && f.eta === g.eta && f.etd === g.etd) health.push({ level: 'error', row: g.row, si: g.si || '', flight: g.flight, msg: 'Duplicate of ' + f.flight + ' (' + ref(f) + ')' });
      else if (f.norm !== g.norm && f.airline === g.airline && f.eta && f.eta === g.eta && f.etd === g.etd) health.push({ level: 'warn', row: g.row, si: g.si || '', flight: g.flight, msg: 'Same airline, ETA, ETD and days as ' + f.flight + ' (' + ref(f) + '): duplicate?' });
    }));
    // rule gaps on every row, inactive ones included (they may be switched on again)
    rows.forEach(f => {
      const c = R.checkRow(Object.assign({ si: f.si }, f.input), f.rowRules || rules, f.box && f.box.source === 'override' ? R.m2t(f.box.m) : '');
      const say = (what, gap, sheet, rule, text, extra) => {
        if (gap === null || Math.abs(gap) < rules.healthGap) return;
        health.push({ level: 'check', row: f.row, si: f.si || '', flight: f.flight,
          msg: what + ' ' + R.m2t(sheet) + (extra || '') + ' is ' + Math.abs(gap) + ' min ' + (gap > 0 ? 'earlier' : 'later') + ' than the rule (' + R.m2t(rule) + ', ' + text + ')' + (f.days.length ? '' : ' [inactive row]') });
      };
      const beforeEta = c.truckSheet !== null && c.eta !== null && /^ETA/.test(c.truckText) ? ((d) => ' (' + Math.abs(d) + ' min ' + (d >= 0 ? 'before' : 'after') + ' ETA)')(R.diff(c.eta, c.truckSheet)) : '';
      say('Truck', c.truckGap, c.truckSheet, c.truckRule, c.truckText, beforeEta);
      say('Sealing', c.sealGap, c.sealSheet, c.sealRule, c.sealText);
      if (c.boxOverride !== null) say('Box Time override', c.boxGap, c.boxOverride, c.boxRule, c.boxDay + ' rule');
    });
    // origin airport needed for the theoretical position of a flight not seen yet
    const known = new Set((ctx.airports || []).map(a => a.icao));
    rows.forEach(f => {
      if (!f.days.length || !f.eta) return;
      if (f.originIcao && !known.has(f.originIcao)) health.push({ level: 'info', row: f.row, si: f.si || '', flight: f.flight, msg: 'Origin ' + f.originIcao + ' is not in the Airports tab: no theoretical position' });
    });
    // one IATA code on several Airlines rows
    const seen = {};
    airlines.forEach(a => { if (a.iata) (seen[a.iata] = seen[a.iata] || []).push(a.name); });
    Object.entries(seen).forEach(([code, names]) => { if (names.length > 1) health.push({ level: 'info', row: null, si: '', flight: code, msg: 'IATA ' + code + ' is on ' + names.length + ' Airlines rows (' + names.join(', ') + '): codes taken from ' + names[0] }); });

    const order = { error: 0, warn: 1, check: 2, info: 3 };
    health.sort((a, b) => order[a.level] - order[b.level] || (a.row || 0) - (b.row || 0));
    return { rows, flights: rows.filter(f => f.days.length), health, stats: stats(rows), rules };
  }

  // Flights and events per weekday (replaces the old manual stats tab).
  function stats(rows) {
    return ALL_WEEK.map(d => {
      const fl = rows.filter(f => f.days.includes(d));
      return { day: d, flights: fl.length, events: fl.reduce((n, f) => n + ['eta', 'etd', 'sealing', 'truck'].filter(k => f[k]).length, 0) };
    });
  }

  // RULES, then RULES_<UNIT> on top. A unit tab that gives only AIRPORT_IATA gets its ICAO code and
  // coordinates from the Airports tab (the global airport of RULES is not used for it).
  function unitSettings(base, unitRules, airports) {
    const s = Object.assign({}, base, unitRules);
    const iata = String(unitRules.AIRPORT_IATA || '').trim().toUpperCase();
    if (iata && !unitRules.AIRPORT_ICAO) {
      const a = (airports || []).find(x => x.iata === iata);
      if (a) Object.assign(s, { AIRPORT_ICAO: a.icao, AIRPORT_LAT: String(a.lat), AIRPORT_LON: String(a.lon) });
      else ['AIRPORT_ICAO', 'AIRPORT_LAT', 'AIRPORT_LON'].forEach(k => { if (!unitRules[k]) delete s[k]; });
    }
    return s;
  }

  function icaoMap(airlines) {
    const m = {};
    (airlines || []).forEach(a => { if (a.iata && a.icao && !m[a.iata]) m[a.iata] = a.icao; });
    return m;
  }

  /* ---------- edits kept on this device (no write to the Sheet) ---------- */
  // While SHEET_WRITE is off (config.js), Settings edits are not sent to the relay: they are kept on this
  // device and replayed on every read, over the Sheet rows, with the relay's rules (setKv, saveRow,
  // deleteRow, saveRows; rows found by every match field, flight numbers compared normalised).
  const LOCAL_EDITS_KEY = 'oot_local_edits_v1';
  const LOCAL_ACTIONS = ['setKv', 'saveRow', 'deleteRow', 'saveRows'];
  function editKeyCol(tab) { return /^RULES/.test(tab) ? 'KEY' : tab === 'Airlines' ? 'NAME' : tab === 'Devices' ? 'ID' : 'FLIGHT'; }
  function sameCell(a, b) {
    const x = String(a || '').trim().toUpperCase().replace(/\s+/g, ''), y = String(b || '').trim().toUpperCase().replace(/\s+/g, '');
    if (x === y) return true;
    return !!(R && R.normFlight && R.normFlight(x) && R.normFlight(y) && R.sameFlight(x, y));
  }
  // rows: CSV rows (blank rows kept). Returns new rows with the edits applied, in order.
  function applyEdits(rows, edits, keyCol) {
    const out = rows.map(r => r.slice());
    let hi = out.findIndex(r => r.map(headKey).map(canon).includes(keyCol));
    if (hi < 0) { out.splice(0, out.length, keyCol === 'KEY' ? ['KEY', 'VALUE'] : [keyCol]); hi = 0; }
    const head = out[hi].map(h => canon(headKey(h)));
    const colOf = k => { const c = canon(headKey(k)); let i = head.indexOf(c); if (i < 0) { i = head.length; head.push(c); out[hi].push(c); } return i; };
    const findRow = match => {
      const keys = Object.keys(match || {});
      if (!keys.length) return -1;
      const found = [];
      for (let r = hi + 1; r < out.length; r++) {
        if (!out[r].some(v => String(v).trim() !== '')) continue;
        if (keys.every(k => { const c = head.indexOf(canon(headKey(k))); return c >= 0 ? sameCell(out[r][c], match[k]) : String(match[k] || '') === ''; })) found.push(r);
      }
      return found.length === 1 ? found[0] : found.length ? -2 : -1;
    };
    const save = (match, values, upsert) => {
      const cols = Object.keys(values || {}).filter(k => !/^AUTO_/.test(canon(headKey(k))) && canon(headKey(k)) !== 'STATUS');
      if (!cols.length) return;
      let r = match ? findRow(match) : -1;
      if (r === -2 || (r === -1 && match && !upsert)) return; // unclear or vanished row: the edit is dropped
      if (r === -1) { r = out.length; out.push([]); }
      cols.forEach(k => { const c = colOf(k), v = values[k]; while (out[r].length <= c) out[r].push(''); out[r][c] = String(v === undefined || v === null ? '' : v).trim(); });
    };
    (edits || []).forEach(e => {
      if (e.action === 'setKv') { const n = String(e.name || '').trim().toUpperCase(); if (n) save({ KEY: n }, { KEY: n, VALUE: e.value === undefined ? '' : e.value }, true); }
      else if (e.action === 'saveRow') save(e.match || null, e.values, false);
      // saveRows (import): a row not found is added, but only when it carries its key (FLIGHT): a show/hide
      // tick on a row that is gone never creates an empty row.
      else if (e.action === 'saveRows') (e.rows || []).forEach(x => {
        const found = x.match && findRow(x.match) >= 0;
        if (found || Object.keys(x.values || {}).some(k => canon(headKey(k)) === keyCol && String(x.values[k] || '').trim())) save(found ? x.match : null, x.values, false);
      });
      else if (e.action === 'deleteRow') { const r = findRow(e.match); if (r >= 0) out[r] = out[r].map(() => ''); }
    });
    return out;
  }

  /* ---------- data source instance ---------- */

  function cleanUnit(u) { const s = String(u || '').trim().toUpperCase(); return /^[A-Z0-9_]{1,40}$/.test(s) ? s : ''; }

  function create(cfg, env) {
    const listeners = [];
    // Unit shown: ?unit= in the address, else the active unit chosen in the Sheet (ACTIVE_UNITS in RULES,
    // remembered on this device and followed at each refresh), else DEFAULT_UNIT of config.js.
    const explicit = cleanUnit(new URLSearchParams(env.search || '').get('unit'));
    let remembered = '';
    try { remembered = cleanUnit(env.storage && env.storage.getItem(UNIT_KEY)); } catch (e) { remembered = ''; }
    const unit = explicit || remembered || cleanUnit(cfg.DEFAULT_UNIT) || 'MAIN';
    const gids = cfg.SHEET_TAB_GIDS || {};
    let localFile, gvizDownUntil = 0;
    const writeSheet = cfg.SHEET_WRITE === true;
    function localEdits() { try { return JSON.parse((env.storage && env.storage.getItem(LOCAL_EDITS_KEY)) || '{}') || {}; } catch (e) { return {}; } }
    function saveLocalEdits(all) { try { env.storage && env.storage.setItem(LOCAL_EDITS_KEY, JSON.stringify(all)); return true; } catch (e) { return false; } }
    function localCount() { return Object.values(localEdits()).reduce((n, l) => n + (Array.isArray(l) ? l.length : 0), 0); }
    // CSV rows of a tab with this device's edits on top.
    function rowsOf(name, text, keepEmpty) {
      const rows = parseCSV(text || '', true), list = localEdits()[name];
      const r = list && list.length ? applyEdits(rows, list, editKeyCol(name)) : rows;
      return keepEmpty ? r : r.filter(x => x.some(v => v !== ''));
    }
    const state = { unit, flights: [], flightRows: [], airlines: [], settings: {}, boxTime: [], airports: [], apiUsage: {}, globalRules: {}, unitRules: {}, devices: [], tabs: {}, health: [], stats: [], rules: null, syncedAt: null };

    // Tab definitions: name in the Sheet, validator (a gviz read of a missing tab returns the first tab).
    const TABS = {
      flights: { name: unit, valid: t => readUnitRows(parseCSV(t, true)) !== null },
      airlines: { name: 'Airlines', valid: t => parseAirlines(parseCSV(t)).length > 0 },
      settings: { name: 'RULES', valid: t => Object.keys(parseSettings(parseCSV(t))).length > 0 },
      unitRules: { name: 'RULES_' + unit, valid: t => parseCSV(t).some(r => r.map(headKey).includes('KEY')), optional: true },
      boxTime: { name: 'BoxTime', valid: t => parseCSV(t).some(r => r.map(headKey).includes('OVERRIDE')), optional: true },
      airports: { name: 'Airports', valid: t => parseAirports(parseCSV(t)).length > 0, optional: true },
      devices: { name: 'Devices', valid: t => parseCSV(t).some(r => r.map(headKey).includes('TOKEN')), optional: true },
      usage: { name: 'ApiUsage', valid: t => parseCSV(t).some(r => r.map(headKey).includes('KEY')), optional: true },
    };

    function gvizUrl(name) {
      return 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(cfg.SHEET_ID) + '/gviz/tq?tqx=out:csv&headers=0&sheet=' + encodeURIComponent(name);
    }
    function readCache(name) {
      try {
        const raw = env.storage && env.storage.getItem(CACHE_PREFIX + name);
        if (raw) return JSON.parse(raw);
      } catch (e) { /* ignore corrupt cache */ }
      return null;
    }
    function writeCache(name, text, at) {
      try { env.storage && env.storage.setItem(CACHE_PREFIX + name, JSON.stringify({ at, text })); } catch (e) { /* quota */ }
    }
    function readLocalFile() {
      if (!localFile) {
        localFile = env.fetch(cfg.LOCAL_DATA_URL, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
      }
      return localFile;
    }
    async function get(url) {
      const r = await env.fetch(url + (url.includes('?') ? '&' : '?') + 'cachebust=' + Date.now());
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }

    // One tab: gviz by name, then published CSV by gid, then cache, then local file.
    async function loadTab(key) {
      const tab = TABS[key], gid = gids[tab.name];
      let error = null;
      const tries = [];
      if (cfg.SHEET_ID && !tab.onlyGid && Date.now() >= gvizDownUntil) tries.push(['gviz', gvizUrl(tab.name)]);
      if (gid !== undefined && gid !== null && gid !== '' && cfg.sheetTabUrl) tries.push(['pub', cfg.sheetTabUrl(gid)]);
      for (const [via, url] of tries) {
        try {
          const text = await get(url);
          if (tab.valid(text)) {
            const at = Date.now();
            writeCache(tab.name, text, at);
            return { text, source: 'sheet', via, at, error: null };
          }
          error = error || 'not found';
        } catch (e) {
          if (via === 'gviz') gvizDownUntil = Date.now() + GVIZ_RETRY_MS; // no link sharing: skip gviz for a while
          error = error || 'fetch';
        }
      }
      if (!tries.length) error = 'not-configured';
      const cached = readCache(tab.name);
      if (cached && cached.text) return { text: cached.text, source: 'cache', at: cached.at, error };
      const local = await readLocalFile();
      if (local && local.csv && local.csv[tab.name]) return { text: local.csv[tab.name], source: 'local', at: null, error };
      return { text: '', source: 'none', at: null, error: tab.optional && error !== 'fetch' ? null : error };
    }

    async function refresh() {
      const keys = Object.keys(TABS);
      const res = await Promise.all(keys.map(loadTab));
      const by = {};
      keys.forEach((k, i) => { by[k] = res[i]; state.tabs[k] = { name: TABS[k].name, source: res[i].source, via: res[i].via || '', at: res[i].at, error: res[i].error }; });
      let airlines = parseAirlines(rowsOf(TABS.airlines.name, by.airlines.text));
      if (!airlines.length) { // colours saved by earlier versions of the app on this device
        try { const legacy = env.storage && env.storage.getItem(LEGACY_AIRLINES_KEY); if (legacy) { airlines = JSON.parse(legacy); state.tabs.airlines.source = 'cache'; } } catch (e) { /* ignore */ }
      }
      state.airports = parseAirports(parseCSV(by.airports.text));
      state.globalRules = parseSettings(rowsOf(TABS.settings.name, by.settings.text));
      state.unitRules = parseSettings(rowsOf(TABS.unitRules.name, by.unitRules.text));
      state.devices = parseDevices(parseCSV(by.devices.text));
      const settings = unitSettings(state.globalRules, state.unitRules, state.airports);
      state.airlines = airlines;
      state.settings = settings;
      state.boxTime = parseBoxTime(parseCSV(by.boxTime.text));
      // Active unit chosen in the Sheet: the screen follows it (the page reloads on the new unit).
      const sheetUnit = cleanUnit(String(settings.ACTIVE_UNITS || settings.ACTIVE_UNIT || '').split(/[,;\s]+/)[0]);
      state.sheetUnit = sheetUnit;
      state.switchTo = !explicit && sheetUnit && sheetUnit !== unit ? sheetUnit : '';
      if (state.switchTo) { try { env.storage && env.storage.setItem(UNIT_KEY, sheetUnit); } catch (e) { /* private mode */ } }
      state.apiUsage = parseSettings(parseCSV(by.usage.text));
      const raw = readUnitRows(rowsOf(TABS.flights.name, by.flights.text, true));
      const built = buildUnit(raw || [], { unit, defaultUnit: cleanUnit(cfg.DEFAULT_UNIT), airlines, settings, boxTime: state.boxTime, airports: state.airports });
      if (!raw && by.flights.text === '') built.health.unshift({ level: 'error', row: null, si: '', flight: '', msg: 'Tab "' + unit + '" could not be read (' + (by.flights.error || 'empty') + ')' });
      state.flightRows = built.rows;
      state.flights = built.flights;
      state.health = built.health;
      state.stats = built.stats;
      state.rules = built.rules;
      if (by.flights.source === 'sheet') state.syncedAt = by.flights.at;
      listeners.forEach(cb => { try { cb(state); } catch (e) { console.error(e); } });
      return state;
    }

    function setting(key, fallback) {
      const v = state.settings[String(key).toUpperCase()];
      if (v === undefined || v === '') return fallback;
      if (typeof fallback === 'number') { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? n : fallback; }
      return v;
    }

    // Airline of a flight number, looked up in every row (inactive rows included).
    function airlineForFlight(flight) {
      const r = state.flightRows.find(x => R.sameFlight(x.flight, flight));
      return r ? r.airline : '';
    }

    async function write() { throw new Error('The dashboard never writes to the Sheet.'); }

    // One edit through the relay (Settings page). text/plain avoids the CORS preflight Apps Script refuses.
    // req: { key, tab, action: setKv | saveRow | deleteRow | saveRows, ... }. Resolves to the relay answer.
    async function edit(req) {
      if (!writeSheet && LOCAL_ACTIONS.includes(req && req.action)) {
        const tab = String(req.tab || ''), all = localEdits(), e = Object.assign({}, req);
        if (!tab) return { ok: false, error: 'No tab' };
        delete e.key; delete e.tab;
        all[tab] = (all[tab] || []).concat([e]).slice(-3000);
        return saveLocalEdits(all) ? { ok: true, local: true } : { ok: false, error: 'This browser refused to keep the change (storage full or private mode)' };
      }
      const url = String(state.settings.LIVE_RELAY_URL || '').trim();
      if (!/^https:\/\//.test(url)) return { ok: false, error: 'No LIVE_RELAY_URL in RULES: edits need the relay' };
      try {
        const r = await env.fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(req) });
        const out = await r.json();
        return out && typeof out === 'object' ? out : { ok: false, error: 'Bad answer' };
      } catch (e) { return { ok: false, error: 'Relay not reached (' + (e && e.message || e) + ')' }; }
    }

    return {
      refresh, setting, airlineForFlight, write, edit, unit, writeSheet,
      // Edits kept on this device (SHEET_WRITE off): how many, and forget them all.
      localEditCount: localCount,
      clearLocalEdits: () => { saveLocalEdits({}); },
      icaoPrefixes: () => icaoMap(state.airlines),
      sheetUrl: () => (cfg.SHEET_ID ? 'https://docs.google.com/spreadsheets/d/' + cfg.SHEET_ID + '/edit' : ''),
      get: () => state,
      onChange: cb => { listeners.push(cb); },
    };
  }

  return { AIRLINE_RULES, create, unitSettings, parseCSV, parseDays, parseTable, parseAirlines, parseSettings, parseBoxTime, parseAirports, parseDevices, readUnitRows, buildUnit, stats, ALL_WEEK, applyEdits };
});
