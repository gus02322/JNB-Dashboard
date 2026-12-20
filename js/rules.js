/*
 * Ops On Time rule engine: pure functions, no browser API (tested with node --test).
 * Every timing rule is read from the RULES tab of the Sheet (and RULES_<UNIT> overrides).
 * DEFAULTS below only apply when a key is missing from the Sheet.
 * Times are minutes from midnight of the flight's operating day (the day of its ETA).
 * An ETD earlier than the ETA is on the next day and is stored as ETD + 1440.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AngaRules = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const DAY = 1440;

  // Default value and plain description of every timing rule (also written to the RULES tab).
  const RULE_DEFS = [
    ['TURN_TRUCK_OFFSET_MIN', '-30', 'Profile TURN (strip & load): the truck never leaves before ETA + this offset, minutes'],
    ['TURN_TRUCK_ETD_OFFSET_MIN', '-180', 'Profile TURN (strip & load): Truck = ETD + this offset, minutes, but never before the ETA rule above'],
    ['DAYSTOP_TRUCK_OFFSET_MIN', '-180', 'Profile DAYSTOP: Load truck = ETD + this offset, minutes'],
    ['DAYSTOP_STRIP_OFFSET_MIN', '-30', 'Profile DAYSTOP: Strip truck (empties the aircraft) = ETA + this offset, minutes'],
    ['DAY_STOP_MIN_GROUND', '720', 'Scheduled ground time (STD - STA) from which a flight is a DAYSTOP, minutes'],
    ['TRUCKS_A380', '4', 'Truck allocation: trucks for an A380 when the flight has none set (1 to 4)'],
    ['TRUCKS_747', '3', 'Truck allocation: trucks for a Boeing 747 when the flight has none set (1 to 4)'],
    ['TRUCKS_WIDEBODY', '2', 'Truck allocation: trucks for another wide body (A330, A340, A350, 767, 777, 787) when the flight has none set (1 to 4)'],
    ['TRUCKS_NARROWBODY', '1', 'Truck allocation: trucks for a narrow body (A320 family, 737, regional) when the flight has none set (1 to 4)'],
    ['SEAL_TO_TRUCK_MIN', '30', 'Sealing = Truck - this many minutes (short haul)'],
    ['SEAL_TO_TRUCK_WIDE_MIN', '120', 'Sealing = Truck - this many minutes (long haul)'],
    ['HAUL_FILTER_MIN', '360', 'Long / short haul filter of the screens: flight time (minutes) from which a flight is long haul, when LONG_HAUL_MIN is empty'],
    ['LONG_HAUL_MIN', '', 'Flight time (minutes) from which a flight is long haul (Sealing gap SEAL_TO_TRUCK_WIDE_MIN, Box Time). Empty: HAUL_FILTER_MIN'],
    ['RECALC_THRESHOLD_MIN', '5', 'A live ETA moves the plan only when it differs by at least this many minutes'],
    ['TIGHT_SLOT_MIN', '30', 'Alert "Slot too tight" when a moved Sealing or Truck is less than this many minutes from now'],
    ['DAYSTOP_MARGIN_MIN', '60', 'DAYSTOP: alert when the live ETA leaves less than this many minutes before Truck'],
    ['BOX_LONG_HAUL_MIN', '720', 'Box Time = ETD minus this many minutes, long haul (D-1 when it falls the day before)'],
    ['BOX_SHORT_HAUL_MIN', '240', 'Box Time = ETD minus this many minutes, short haul (D-1 when it falls the day before)'],
    ['PREP_D1_WINDOW', '', 'Departures in this window (HH:MM-HH:MM, e.g. 06:00-13:00) are built the day before: Box Time on D-1 at PREP_D1_BOX_TIME. Empty: off'],
    ['PREP_D1_BOX_TIME', '20:00', 'Box Time on the day before (HH:MM) for the departures of PREP_D1_WINDOW'],
    ['CHECKER_TO_TRUCK_MIN', '120', 'Master production schedule: Flight checker done = Truck (Load) - this many minutes'],
    ['FOOD_TO_TRUCK_MIN', '120', 'Master production schedule: Food ready = Truck (Load) - this many minutes'],
    ['READY_DEPARTMENTS', 'Food production, Make & pack, Bar, Equipment, Checker', 'Departments that confirm a flight is ready (Ready buttons of the flight card), separated by commas'],
    ['TSU_END', '', 'Default TSU end when the airline has none: HH:MM, or minutes before the Box Time'],
    ['THEORETICAL_SPEED_KMH', '850', 'Theoretical position of a flight not seen yet: typical cruise speed, km/h'],
    ['THEORETICAL_MARGIN_MIN', '20', 'Theoretical position: taxi, climb and approach time added to the flight time, minutes'],
    ['DEP_EARLY_MAX_MIN', '30', 'A take-off seen more than this many minutes before the ETD is another aircraft with the same number: ignored'],
    ['DEP_LATE_MIN', '15', 'Departure not seen airborne this many minutes after the ETD: shown Not airborne'],
    ['HEALTH_GAP_MIN', '5', 'Data health: flag a Sheet time that differs from the rule by at least this many minutes'],
    ['ADB_STALE_MIN', '300', 'API ADB data older than this many minutes: the Updated time is shown as a warning'],
  ];
  const DEFAULTS = Object.fromEntries(RULE_DEFS.map(r => [r[0], r[1]]));

  /* ---------- times ---------- */

  // Accepts H:MM, HH:MM and HH:MM:SS. Anything else is null (never guessed).
  function t2m(t) {
    const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(t === undefined || t === null ? '' : t).trim());
    if (!m) return null;
    const h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
    return h < 24 && mi < 60 ? h * 60 + mi : null;
  }
  function m2t(m) {
    if (m === null || m === undefined || !Number.isFinite(m)) return '';
    const x = ((Math.round(m) % DAY) + DAY) % DAY;
    return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0');
  }
  // Signed difference a - b in minutes, folded to [-720, 720) (midnight safe).
  function diff(a, b) {
    if (a === null || b === null || a === undefined || b === undefined) return null;
    return ((((a - b) % DAY) + DAY + 720) % DAY) - 720;
  }
  function fmtOffset(min) {
    const s = min < 0 ? '-' : '+', a = Math.abs(min), h = Math.floor(a / 60), m = a % 60;
    return s + ' ' + (h ? h + 'h' + (m ? String(m).padStart(2, '0') : '') : m + ' min');
  }

  /* ---------- flight numbers ---------- */

  // Normalised flight number: uppercase, no spaces, no leading zeros (KP0073 = KP73).
  // Accepts IATA (2 characters) and ICAO (3 letters) prefixes.
  function normFlight(s) {
    const code = String(s || '').replace(/[\s-]+/g, '').toUpperCase();
    let m = /^([A-Z]{3})(\d{1,5})([A-Z]?)$/.exec(code), kind = 'ICAO';
    if (!m) { m = /^([A-Z0-9]{2})(\d{1,5})([A-Z]?)$/.exec(code); kind = 'IATA'; }
    if (!m || (kind === 'IATA' && /^\d\d$/.test(m[1]))) return null;
    const number = String(parseInt(m[2], 10));
    return { norm: m[1] + number + m[3], prefix: m[1], number, suffix: m[3], kind, raw: code };
  }
  function sameFlight(a, b) {
    const x = normFlight(a), y = normFlight(b);
    return !!(x && y && x.norm === y.norm);
  }

  // ICAO callsign candidates for a flight number. prefixes: IATA -> ICAO map from the Airlines tab.
  function callsigns(flight, prefixes) {
    const n = normFlight(flight);
    if (!n) return [];
    const icao = n.kind === 'ICAO' ? n.prefix : (prefixes || {})[n.prefix];
    if (!icao) return [];
    const digits = String(n.raw).slice(n.prefix.length).replace(/[A-Z]$/, '');
    const out = [icao + n.number + n.suffix];
    if (digits !== n.number) out.push(icao + digits + n.suffix);
    return out;
  }

  // Likely numbers of the inbound flight when FLIGHT_IN is unknown: number - 1, then number + 1
  // (an aircraft usually arrives under the departing number minus or plus one). Never shown as a fact:
  // live tracking only keeps the one actually flying to the airport.
  function neighbours(flight) {
    const n = normFlight(flight);
    if (!n) return [];
    const k = parseInt(n.number, 10);
    return [k - 1, k + 1].filter(x => x > 0).map(x => n.prefix + x + n.suffix);
  }

  /* ---------- rules ---------- */


  // "ETD-120", "ETA - 30", "-30" (reference given separately). Returns { ref, off } or null.
  function parseOffset(v, defaultRef) {
    const s = String(v || '').replace(/\s+/g, '').toUpperCase();
    const m = /^(ETA|ETD|STA|STD)?([+-]?\d+)$/.exec(s);
    if (!m) return null;
    const ref = m[1] ? (m[1] === 'STA' ? 'ETA' : m[1] === 'STD' ? 'ETD' : m[1]) : defaultRef;
    return ref ? { ref, off: parseInt(m[2], 10) } : null;
  }
  // "ET848:ETD-120|UA187:ETD-150" -> Map(norm -> value string)
  function parseExceptions(v) {
    const map = new Map();
    String(v || '').split('|').forEach(part => {
      const i = part.indexOf(':');
      if (i < 0) return;
      const n = normFlight(part.slice(0, i));
      if (n) map.set(n.norm, part.slice(i + 1).trim());
    });
    return map;
  }

  // Truck allocation: 1 to 4 trucks per flight (Augustin 18/12/2026).
  function trucksNum(n) { n = Math.round(Number(n)); return n >= 1 && n <= 4 ? n : null; }
  // Aircraft family from the type text of the API ("Airbus A380-800", "Boeing 777-300ER", "388", "B77W"...):
  // 'a380', 'b747', 'wide', 'narrow', or '' when unknown.
  function aircraftFamily(text) {
    const t = String(text || '').toUpperCase().trim();
    if (!t) return '';
    const famOf = code => { // Airbus "A3xx"/"A2xx" or Boeing "7x7" model code
      if (/^A38/.test(code)) return 'a380';
      if (/^74/.test(code)) return 'b747';
      if (/^A3(0|10|3|4|5)/.test(code) || /^7[678]/.test(code)) return 'wide';
      if (/^A(3[12]|2|1)/.test(code) || /^7[1235]/.test(code)) return 'narrow';
      return '';
    };
    // Full names and ICAO codes: "Airbus A350-900", "A359", "A20N", "Boeing 777-300ER", "B77W", "B38M"
    let m = /(?:^|[^A-Z0-9])(A3\d{2}|A3\d[A-Z]|A[12]\d[A-Z0-9])/.exec(t);
    if (m) return famOf(m[1]);
    m = /(?:^|[^0-9])(7[0-8]7)(?:[^0-9]|$)/.exec(t) || /(?:^|[^A-Z0-9])B(7[0-8])[0-9A-Z](?:[^A-Z0-9]|$)/.exec(t);
    if (m) return famOf(m[1]);
    if (/(?:^|[^A-Z0-9])B3[0-9X]M(?:[^A-Z0-9]|$)/.test(t)) return 'narrow'; // 737 MAX
    // IATA codes alone: "388", "359", "77W", "789", "74H", "320", "32N", "73H"
    m = /^(3\d|7\d)[0-9A-Z]$/.exec(t);
    if (m) return m[1] === '38' ? 'a380' : m[1] === '74' ? 'b747' : /^(3[0345]|7[678])$/.test(m[1]) ? 'wide' : /^(3[12]|7[1235])$/.test(m[1]) ? 'narrow' : '';
    if (/MD-?11|IL-?96/.test(t)) return 'wide';
    if (/EMBRAER|ERJ|E-?JET|E1[79]\d|E19\d|E2\d\d|CRJ|CANADAIR|ATR|DASH|DHC|Q400|SUPERJET|SSJ|C919|MD-?8\d|MD-?90|FOKKER|BAE|AVRO/.test(t)) return 'narrow';
    return '';
  }
  // Trucks for a flight: its own value (1 to 4) or the rule of its aircraft type. { n, source: 'manual' | 'aircraft' } or null.
  function truckAllocation(own, aircraft, R) {
    const m = trucksNum(String(own || '').trim() === '' ? NaN : own);
    if (m) return { n: m, source: 'manual' };
    const fam = aircraftFamily(aircraft), n = fam && R && R.trucks ? R.trucks[fam] : null;
    return n ? { n, source: 'aircraft', family: fam } : null;
  }

  // get(key) returns the Sheet value (string) or undefined. Missing or invalid keys use DEFAULTS.
  function readRules(get) {
    const raw = k => { const v = get ? get(k) : undefined; return v === undefined || v === null || String(v).trim() === '' ? DEFAULTS[k] : String(v).trim(); };
    const num = k => { const n = Number(String(raw(k)).replace(',', '.')); return Number.isFinite(n) ? n : Number(DEFAULTS[k]); };
    const time = k => { const t = t2m(raw(k)); return t === null ? t2m(DEFAULTS[k]) : t; };
    return {
      turnTruck: num('TURN_TRUCK_OFFSET_MIN'), turnTruckEtd: num('TURN_TRUCK_ETD_OFFSET_MIN'), dayStopTruck: num('DAYSTOP_TRUCK_OFFSET_MIN'), dayStopStrip: num('DAYSTOP_STRIP_OFFSET_MIN'), dayStopMinGround: num('DAY_STOP_MIN_GROUND'),
      sealToTruck: num('SEAL_TO_TRUCK_MIN'), sealToTruckWide: num('SEAL_TO_TRUCK_WIDE_MIN'),
      longHaul: raw('LONG_HAUL_MIN') === '' || !Number.isFinite(Number(raw('LONG_HAUL_MIN'))) ? null : Number(raw('LONG_HAUL_MIN')),
      threshold: num('RECALC_THRESHOLD_MIN'), tight: num('TIGHT_SLOT_MIN'),
      dayStopMargin: num('DAYSTOP_MARGIN_MIN'), healthGap: num('HEALTH_GAP_MIN'),
      haulFilter: num('HAUL_FILTER_MIN'),
      box: { long: Math.abs(num('BOX_LONG_HAUL_MIN')), short: Math.abs(num('BOX_SHORT_HAUL_MIN')) },
      d1Window: parseWindow(raw('PREP_D1_WINDOW')), d1Box: time('PREP_D1_BOX_TIME'),
      checkerToTruck: Math.abs(num('CHECKER_TO_TRUCK_MIN')), foodToTruck: Math.abs(num('FOOD_TO_TRUCK_MIN')),
      departments: parseDepartments(raw('READY_DEPARTMENTS')),
      trucks: { a380: trucksNum(num('TRUCKS_A380')), b747: trucksNum(num('TRUCKS_747')), wide: trucksNum(num('TRUCKS_WIDEBODY')), narrow: trucksNum(num('TRUCKS_NARROWBODY')) },
    };
  }

  // "06:00-13:00" -> { from: 360, to: 780 } (both included; from > to wraps past midnight). null when empty or unreadable.
  function parseWindow(v) {
    const m = /^(\d{1,2}:\d{2})\s*[-–à]\s*(\d{1,2}:\d{2})$/.exec(String(v || '').trim());
    if (!m) return null;
    const from = t2m(m[1]), to = t2m(m[2]);
    return from === null || to === null ? null : { from, to, text: m2t(from) + '-' + m2t(to) };
  }
  function inWindow(w, m) {
    if (!w || m === null || m === undefined) return false;
    const c = ((m % DAY) + DAY) % DAY;
    return w.from <= w.to ? c >= w.from && c <= w.to : c >= w.from || c <= w.to;
  }
  // "Food production, Make & pack" -> ['Food production', 'Make & pack'] (empty names dropped, duplicates once).
  function parseDepartments(v) {
    return [...new Set(String(v || '').split(/[,;|]+/).map(x => x.trim()).filter(Boolean))];
  }

  // Profile: RULE_PROFILE when set, otherwise from the scheduled ground time (STD - STA).
  // No STA (aircraft already on the ground, e.g. arrived the day before): DAYSTOP.
  function profileOf(row, R) {
    const eta = t2m(row.eta);
    let etd = t2m(row.etd);
    if (etd !== null && eta !== null && etd < eta) etd += DAY;
    const ground = eta !== null && etd !== null ? etd - eta : null;
    const manual = String(row.profile || '').trim().toUpperCase().replace(/[\s_-]/g, '');
    if (manual === 'TURN' || manual === 'DAYSTOP') return { profile: manual, source: 'manual', ground, eta, etd };
    if (ground !== null) return { profile: ground >= R.dayStopMinGround ? 'DAYSTOP' : 'TURN', source: 'ground time', ground, eta, etd };
    const dflt = String(row.defaultProfile || '').trim().toUpperCase().replace(/[\s_-]/g, '');
    if (dflt === 'TURN' || dflt === 'DAYSTOP') return { profile: dflt, source: 'airline default', ground, eta, etd };
    return { profile: 'DAYSTOP', source: eta === null ? 'no STA' : 'no STD', ground, eta, etd };
  }

  // Box Time slot from the rule (decided 14/12): ETD - BOX_LONG_HAUL_MIN (720) for a long haul flight,
  // ETD - BOX_SHORT_HAUL_MIN (240, decided 14/12) for a short haul one. etd may be >= 1440 (next day).
  // Returns { day: 'D' | 'D-1' | 'D+1', dayOff, m, haul } or null; D = the flight's operating day.
  // Built the day before (Harish, Gate Gourmet 18/12): a departure inside PREP_D1_WINDOW gets its Box Time
  // on the day before its departure, at PREP_D1_BOX_TIME, unless the rule already puts it earlier.
  function boxSlot(etd, long, R) {
    if (etd === null || etd === undefined) return null;
    const off = long ? R.box.long : R.box.short;
    let abs = etd - off, d1 = false;
    if (R.d1Window && inWindow(R.d1Window, etd) && R.d1Box !== null && R.d1Box !== undefined) {
      const prep = (Math.floor(etd / DAY) - 1) * DAY + R.d1Box;
      if (prep < abs) { abs = prep; d1 = true; }
    }
    const dayOff = Math.floor(abs / DAY);
    const out = { day: dayLabel(dayOff), dayOff, m: abs - dayOff * DAY, haul: long ? 'long' : 'short' };
    if (d1) out.d1Prep = true;
    return out;
  }
  function dayLabel(off) { return off === 0 ? 'D' : off < 0 ? 'D' + off : 'D+' + off; }
  // 'D', 'D-1', 'D+1'... to a day offset (0 when unreadable).
  function dayOffOf(day) { const m = /^D([+-]\d+)?$/i.exec(String(day || '').trim()); return m && m[1] ? parseInt(m[1], 10) : 0; }
  // Long haul (decided 12/12): by flight time only, never by aircraft type. Flight time = haulMin (DURATION_MIN,
  // else distance to the destination or from the origin), else durationMin; limit LONG_HAUL_MIN, else
  // HAUL_FILTER_MIN (360). Unknown flight time: short haul. Used for the Sealing gap and the Box Time.
  function isLongHaul(row, R) {
    let t = parseInt(row.haulMin, 10);
    if (!Number.isFinite(t)) t = parseInt(row.durationMin, 10);
    const lim = R.longHaul !== null && R.longHaul !== undefined ? R.longHaul : R.haulFilter;
    return Number.isFinite(t) && Number.isFinite(lim) && t >= lim;
  }

  // TSU end rule of an airline (Airlines tab, column TSU_END; RULES key TSU_END as fallback):
  // "HH:MM" = fixed time, or minutes before the Box Time ("120", "-120", "BOX-120"). null when empty or unreadable.
  function parseTsuRule(v) {
    const s = String(v === undefined || v === null ? '' : v).replace(/\s+/g, '').toUpperCase();
    if (!s) return null;
    const t = t2m(s);
    if (t !== null) return { kind: 'time', m: t, text: m2t(t) };
    const m = /^(?:BOX)?-?(\d{1,4})$/.exec(s);
    if (!m) return null;
    const off = parseInt(m[1], 10);
    return { kind: 'delay', off, text: 'Box Time - ' + off + ' min' };
  }
  // TSU end slot from the Box Time slot ({ day: 'D' | 'D-1', m }). A fixed time is placed on the Box Time day,
  // the day before when it would come after the Box Time. Returns { day: 'D' | 'D-1' | 'D-2'..., dayOff, m } or null.
  function tsuSlot(box, rule) {
    if (!box || !rule || box.m === null || box.m === undefined) return null;
    const boxDay = box.dayOff !== undefined ? box.dayOff : dayOffOf(box.day), boxAbs = boxDay * DAY + box.m;
    let abs = rule.kind === 'time' ? boxDay * DAY + rule.m : boxAbs - rule.off;
    if (rule.kind === 'time' && abs > boxAbs) abs -= DAY;
    const dayOff = Math.floor(abs / DAY), m = abs - dayOff * DAY;
    return { day: dayOff === 0 ? 'D' : 'D' + dayOff, dayOff, m };
  }

  // Full plan of one row. Manual Sealing / Truck in the Sheet win; the rule fills what is empty.
  // row: { flight, eta, etd, sealing, truck, profile, durationMin, aircraft, defaultProfile }
  // Rules R may be the unit rules or the airline's (Airlines tab columns over the unit rules).
  function computeRow(row, R) {
    const p = profileOf(row, R);
    const { eta, etd } = p;
    // Truck rule: from the profile (per flight exceptions removed 12/12).
    let tr = p.profile === 'TURN' ? { ref: 'ETA', off: R.turnTruck } : { ref: 'ETD', off: R.dayStopTruck }, trSrc = 'profile ' + p.profile;
    if (tr.ref === 'ETA' && eta === null) { tr = { ref: 'ETD', off: R.dayStopTruck }; trSrc = 'no STA: ETD rule'; }
    const refM = tr.ref === 'ETA' ? eta : etd;
    let truckRule = refM === null ? null : refM + tr.off;
    // Strip & load (decided 14/12): the truck leaves ETD - 3 h, never before ETA - 30 min (the aircraft must be there).
    const truckEtdFloor = p.profile === 'TURN' && tr.ref === 'ETA' && etd !== null ? etd + R.turnTruckEtd : null;
    if (truckEtdFloor !== null && truckRule !== null && truckEtdFloor > truckRule) { truckRule = truckEtdFloor; tr = { ref: 'ETD', off: R.turnTruckEtd }; trSrc = 'strip & load, not before ETA ' + fmtOffset(R.turnTruck); }
    else if (truckEtdFloor !== null) trSrc = 'strip & load, ETD ' + fmtOffset(R.turnTruckEtd) + ' is earlier';
    // Sealing rule: short or long haul gap before the truck.
    const wide = isLongHaul(row, R);
    const gap = Math.abs(wide ? R.sealToTruckWide : R.sealToTruck);
    const sealSrc = wide ? 'long haul' : 'short haul';
    const truckManual = t2m(row.truck), sealManual = t2m(row.sealing);
    const truck = truckManual !== null ? alignTo(truckManual, truckRule !== null ? truckRule : etd) : truckRule;
    const sealRule = truckRule === null ? null : truckRule - gap;
    const seal = sealManual !== null ? alignTo(sealManual, truck !== null ? truck - gap : etd) : (truck === null ? null : truck - gap);
    const box = boxSlot(etd, wide, R);
    // Master production schedule (Harish, Gate Gourmet 18/12): backwards from the truck (KDT).
    const checker = truck === null || !Number.isFinite(R.checkerToTruck) ? null : truck - R.checkerToTruck;
    const food = truck === null || !Number.isFinite(R.foodToTruck) ? null : truck - R.foodToTruck;
    // Day stop: a second truck, Strip (empties the aircraft), tied to the ETA. The Load truck above (ETD rule)
    // keeps the Sealing and the Box Time. Quick turn: one truck does both, no Strip.
    const stripManual = t2m(row.strip);
    const stripRule = p.profile === 'DAYSTOP' && eta !== null ? eta + R.dayStopStrip : null;
    const strip = p.profile !== 'DAYSTOP' ? null : stripManual !== null ? alignTo(stripManual, stripRule !== null ? stripRule : eta) : stripRule;
    return {
      profile: p.profile, profileSource: p.source, ground: p.ground, eta, etd, wide,
      truck, seal, truckRule, sealRule, box, strip, checker, food, stripRule, truckEtdFloor,
      stripSource: strip === null ? '' : stripManual !== null ? 'manual' : 'rule',
      stripText: strip === null ? '' : 'ETA ' + fmtOffset(R.dayStopStrip) + ' (day stop)',
      truckSource: truckManual !== null ? 'manual' : 'rule', sealSource: sealManual !== null ? 'manual' : 'rule',
      truckText: tr.ref + ' ' + fmtOffset(tr.off) + ' (' + trSrc + ')',
      sealText: 'Truck ' + fmtOffset(-gap) + ' (' + sealSrc + ')',
      sealGap: gap,
    };
  }

  // A clock time read from the Sheet, placed on the same side of midnight as a reference.
  function alignTo(m, ref) {
    if (ref === null || ref === undefined) return m;
    return ref + diff(m, ref);
  }

  /* ---------- live and simulated changes ---------- */

  // Plan after a live (or simulated) ETA. TURN: Truck, Sealing, ETD and Box Time D slide with the
  // ETA once the delay reaches the threshold. DAYSTOP: nothing moves, the margin is checked.
  // Returns { delay, moved, etd, truck, seal, box, d1Check, marginAlert, reason }.
  function applyEta(plan, etaLive, R) {
    const out = { delay: null, moved: false, eta: etaLive, etd: plan.etd, truck: plan.truck, seal: plan.seal, strip: plan.strip === undefined ? null : plan.strip, box: plan.box, checker: nz(plan.checker), food: nz(plan.food), d1Check: false, marginAlert: false, reason: '' };
    if (etaLive === null || etaLive === undefined || plan.eta === null) return out;
    const delay = etaLive - plan.eta;
    out.delay = delay;
    if (plan.profile === 'DAYSTOP') {
      out.reason = 'day stop: plan kept';
      // The Strip truck follows the arrival (same threshold as a quick turn); Load, Sealing, Box Time stay.
      if (out.strip !== null && Math.abs(delay) >= R.threshold) { out.strip = plan.strip + delay; out.reason = 'day stop: Strip truck ' + (delay > 0 ? '+' : '') + Math.round(delay) + ' min, Load kept'; }
      if (plan.truck !== null && plan.truck - etaLive < R.dayStopMargin) {
        out.marginAlert = true;
        out.reason = 'day stop: live ETA leaves ' + Math.round(plan.truck - etaLive) + ' min before Truck';
      }
      return out;
    }
    if (Math.abs(delay) < R.threshold) return out;
    out.moved = true;
    // Strip & load from the rule: ETD - 3 h stays, unless the new arrival makes ETA - 30 later (then it follows the ETA).
    if (plan.truckSource !== 'manual' && plan.truckEtdFloor !== null && plan.truckEtdFloor !== undefined && plan.truck !== null) {
      out.truck = Math.max(etaLive + R.turnTruck, plan.truckEtdFloor);
      out.moved = out.truck !== plan.truck;
    } else out.truck = plan.truck === null ? null : plan.truck + delay;
    if (out.truck !== null && plan.seal !== null && out.truck < plan.seal) out.truck = plan.seal; // never before the sealing
    // Sealing never moves with the arrival (time fixed by the client, decided 12/12), nor the Box Time
    // computed from it. The ETD never moves with the arrival either: only the airline changes it.
    if (plan.box && plan.box.day !== 'D') out.d1Check = true;
    out.reason = (delay > 0 ? 'delay +' : 'early ') + Math.round(delay) + ' min';
    return out;
  }

  // Plan after a departure delay (demo, Augustin 18/12): the aircraft arrived on time but leaves later.
  // Everything tied to the departure slides by the same minutes: ETD, Truck (Load), Sealing and the
  // Box Time computed from the Sealing. What belongs to the arrival stays: ETA, Strip truck.
  // A quick turn truck never leaves before the aircraft is there (ETA + truck offset), and never before the Sealing.
  function applyEtd(plan, etdNew, R) {
    const out = { delay: null, moved: false, eta: plan.eta, etd: plan.etd, truck: plan.truck, seal: plan.seal, strip: plan.strip === undefined ? null : plan.strip, box: plan.box, checker: nz(plan.checker), food: nz(plan.food), d1Check: false, marginAlert: false, reason: '' };
    if (etdNew === null || etdNew === undefined || plan.etd === null) return out;
    const delay = etdNew - plan.etd;
    out.delay = delay; out.etd = etdNew;
    if (!delay) return out;
    out.moved = true;
    if (plan.seal !== null) out.seal = plan.seal + delay;
    if (out.checker !== null) out.checker += delay;
    if (out.food !== null) out.food += delay;
    if (plan.truck !== null) {
      out.truck = plan.truck + delay;
      if (plan.profile === 'TURN' && plan.eta !== null && out.truck < plan.eta + R.turnTruck) out.truck = plan.eta + R.turnTruck;
      if (out.seal !== null && out.truck < out.seal) out.truck = out.seal;
    }
    if (plan.box && plan.box.day !== 'D') out.d1Check = true;
    out.reason = 'departure ' + (delay > 0 ? 'delay +' : 'early ') + Math.round(delay) + ' min';
    return out;
  }

  // Flights in one truck (IDS, Gate Gourmet 18/12): rows with the same TRUCK_GROUP code that fly on a common day
  // share one truck, the earliest of the group. A later truck of the group leaves with it; its Sealing (rule) and
  // master schedule steps come earlier by the same minutes. rows: [{ id, flight, truckGroup, days, plan }], changed in place.
  function shareTrucks(rows) {
    const key = r => String(r.truckGroup || '').trim().toUpperCase();
    const grouped = rows.filter(r => key(r) && r.plan && r.plan.truck !== null && r.plan.truck !== undefined);
    const base = new Map(grouped.map(r => [r, r.plan.truck]));
    grouped.forEach(r => {
      const mates = grouped.filter(o => o !== r && key(o) === key(r) && (!r.days || !o.days || r.days.some(d => o.days.includes(d))));
      if (!mates.length) return;
      const shared = Math.min(base.get(r), ...mates.map(o => base.get(o)));
      const delta = shared - base.get(r), p = r.plan;
      p.truckShared = { group: key(r), with: mates.map(o => o.flight), m: shared, moved: delta };
      if (!delta) return;
      p.truck = shared;
      if (p.truckEtdFloor !== null && p.truckEtdFloor !== undefined) p.truckEtdFloor = shared;
      if (p.sealSource !== 'manual' && p.seal !== null) p.seal += delta;
      if (p.checker !== null && p.checker !== undefined) p.checker += delta;
      if (p.food !== null && p.food !== undefined) p.food += delta;
      p.truckText = 'shared truck ' + key(r) + ' with ' + mates.map(o => o.flight).join(', ') + ' (own rule ' + p.truckText + ')';
    });
  }

  function nz(v) { return v === undefined || v === null ? null : v; }

  // Cancelled flight: every event struck, alerts off, Box Time "Hold production".
  function cancelPlan(plan) {
    return Object.assign({}, plan, { cancelled: true, holdProduction: true });
  }

  /* ---------- check against the Sheet ---------- */

  // Rule vs entered values for one row (minutes, rule minus Sheet). override: BoxTime OVERRIDE "HH:MM" or ''.
  function checkRow(row, R, override) {
    const plan = computeRow(row, R);
    const truckSheet = t2m(row.truck), sealSheet = t2m(row.sealing), ov = t2m(override);
    return {
      flight: row.flight, si: row.si, profile: plan.profile, profileSource: plan.profileSource, ground: plan.ground,
      eta: plan.eta, etd: plan.etd,
      truckSheet, truckRule: plan.truckRule, truckGap: diff(plan.truckRule, truckSheet), truckText: plan.truckText,
      sealSheet, sealRule: plan.sealRule, sealGap: diff(plan.sealRule, sealSheet), sealText: plan.sealText,
      boxDay: plan.box ? plan.box.day : '', boxRule: plan.box ? plan.box.m : null, boxOverride: ov, boxGap: plan.box ? diff(plan.box.m, ov) : null,
      wide: plan.wide,
    };
  }

  /* ---------- unit clock ---------- */

  // Minutes the time zone is ahead of UTC at a given instant (Intl, no library).
  // The formatter is kept per time zone: building one is slow, and the clock is read many times per redraw.
  const tzFormats = {};
  function tzOffsetMin(tz, at) {
    try {
      const d = new Date(at), f = tzFormats[tz] || (tzFormats[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
      const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
      return Math.round((asUtc - (d.getTime() - d.getMilliseconds())) / 60000);
    } catch (e) { return null; }
  }
  // now() returns a Date whose local getters read the unit's wall clock (TIMEZONE of the unit).
  const clock = {
    zone: '',
    setZone(tz) { clock.zone = tz && tzOffsetMin(tz, Date.now()) !== null ? tz : ''; },
    shiftMs(at) {
      if (!clock.zone) return 0;
      const unit = tzOffsetMin(clock.zone, at);
      return unit === null ? 0 : (unit + new Date(at).getTimezoneOffset()) * 60000;
    },
    now() { const t = Date.now(); return new Date(t + clock.shiftMs(t)); },
  };

  /* ---------- AeroDataBox day (AUTO_ live columns written by the relay) ---------- */

  // "yyyy-MM-dd HH:mm" to minutes from midnight of day (yyyy-MM-dd); null when unreadable.
  function dayMin(stamp, day) {
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(String(stamp || '').trim());
    if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(day || '')) return null;
    const t = t2m(m[2]);
    return t === null ? null : t + Math.round((Date.parse(m[1] + 'T00:00:00Z') - Date.parse(day + 'T00:00:00Z')) / 864e5) * DAY;
  }
  // Today's AeroDataBox view of a row, or null when the data is not for today (operating day).
  // eta / etd: actual, else revised, else scheduled (the airline's "expected" time); kind says which.
  function adbDay(a, today) {
    if (!a || !a.date || a.date !== today) return null;
    // An actual time later than the moment the board was read cannot be real (seen once: a UTC time
    // in the actual column, 10:32 for a landing at 05:32 local): it is left aside, revised or scheduled is used.
    const readAt = dayMin(a.checkedAt, today);
    const leg = (st, s, r, x) => {
      const sched = dayMin(s, today), revised = dayMin(r, today);
      let actual = dayMin(x, today);
      if (actual !== null && readAt !== null && actual > readAt + 5) actual = null;
      const best = actual !== null ? actual : revised !== null ? revised : sched;
      return { status: st || '', sched, revised, actual, time: best, kind: actual !== null ? 'actual' : revised !== null ? 'revised' : sched !== null ? 'scheduled' : '',
        delay: sched !== null && best !== null ? best - sched : null };
    };
    const arr = leg(a.arrStatus, a.arrSched, a.arrRevised, a.arrActual), dep = leg(a.depStatus, a.depSched, a.depRevised, a.depActual);
    const cancelled = /cancel/i.test(dep.status) || (!dep.status && /cancel/i.test(arr.status));
    const diverted = /divert/i.test(arr.status);
    const sameType = (x, y) => String(x).toUpperCase().replace(/[\s-]+/g, '') === String(y).toUpperCase().replace(/[\s-]+/g, '');
    return {
      arr, dep, cancelled, diverted, checkedAt: a.checkedAt || '', updatedUtc: a.updatedUtc || '',
      origin: a.origin || '', dest: a.dest || '', reg: a.reg || '', hex: a.hex || '', aircraft: a.aircraft || '', gate: a.gate || '', terminal: a.terminal || '',
      aircraftChange: a.prevAircraft && a.aircraft && !sameType(a.prevAircraft, a.aircraft) ? { from: a.prevAircraft, to: a.aircraft } : null,
    };
  }
  // Sheet time against the airline's scheduled time: 'ok', { sheet, airline, gap } or null (one is missing).
  function schedMatch(sheetM, airlineM) {
    if (sheetM === null || sheetM === undefined || airlineM === null || airlineM === undefined) return null;
    const gap = diff(airlineM, sheetM);
    return gap === 0 ? 'ok' : { sheet: sheetM, airline: airlineM, gap };
  }
  // Minutes between a "yyyy-MM-dd HH:mm" stamp and a wall clock Date (both in the unit time zone).
  function minutesSince(stamp, now) {
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(String(stamp || '').trim());
    if (!m || !now) return null;
    const a = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes());
    return Math.round((b - a) / 60000);
  }

  return {
    adbDay, schedMatch, minutesSince, dayMin,
    DAY, RULE_DEFS, DEFAULTS, t2m, m2t, diff, fmtOffset, normFlight, sameFlight, callsigns, neighbours, parseOffset, parseExceptions,
    parseTsuRule, tsuSlot, aircraftFamily, truckAllocation, parseWindow, inWindow, parseDepartments, shareTrucks,
    readRules, isLongHaul, profileOf, boxSlot, dayOffOf, computeRow, applyEta, applyEtd, cancelPlan, checkRow, tzOffsetMin, clock,
  };
});
