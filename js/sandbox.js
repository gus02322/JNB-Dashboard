/*
 * Ops On Time sandbox (Augustin, 20/12/2026): real flights of the schedule copied into a private board,
 * where every time can be changed. Pure functions, no browser API (tested with node --test).
 * Nothing here reads or writes the Sheet, the relay or AeroDataBox: the copies live on this device only.
 * Each copy is a Sheet row (same columns) rebuilt by AngaData.buildUnit, so it follows the real rules
 * of the site and of its airline.
 */
(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./data-source.js') : root.AngaDataSource);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AngaSandbox = api;
})(typeof window !== 'undefined' ? window : globalThis, function (DS) {
  const KEY = 'oot_sandbox';
  // Fields of the flight card, and the Sheet column each one writes on the copy.
  const FIELDS = {
    eta: 'ETA', etd: 'ETD', sealing: 'SEALING', truck: 'TRUCK', strip: 'STRIP',
    profile: 'RULE_PROFILE', trucks: 'TRUCKS', aircraft: 'AUTO_AIRCRAFT', duration: 'DURATION_MIN', tsuEnd: 'TSU_END',
  };
  // Times that follow the rules once the ETA or the ETD changes (unless set by hand in the sandbox).
  const RULE_TIMES = ['SEALING', 'TRUCK', 'STRIP'];
  const TIME = /^\d{1,2}:\d{2}$/;

  // 1430, 14h30, 14.30 and 14:30 are all read as 14:30.
  function normTime(v) { const m = /^(\d{1,2})[:hH.]?(\d{2})$/.exec(String(v || '').trim()); return m ? m[1].padStart(2, '0') + ':' + m[2] : String(v || '').trim(); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function load(storage) {
    try {
      const v = JSON.parse((storage && storage.getItem(KEY)) || '{}');
      return { seq: Number(v.seq) || 0, entries: Array.isArray(v.entries) ? v.entries : [] };
    } catch (e) { return { seq: 0, entries: [] }; }
  }
  function save(storage, sb) {
    try { storage && storage.setItem(KEY, JSON.stringify(sb)); return true; } catch (e) { return false; }
  }

  // A copy of a real flight (a row of state.flightRows). Its Sheet row is kept as it was read.
  function add(sb, real) {
    if (!real || !real.raw) return null;
    const sid = 's' + (++sb.seq);
    const e = { sid, src: real.id, flight: real.flight, raw: clone(real.raw), orig: clone(real.raw), set: [], box: null, sim: null };
    delete e.raw._row; delete e.orig._row;
    sb.entries.push(e);
    return e;
  }
  function duplicate(sb, sid) {
    const e = find(sb, sid); if (!e) return null;
    const c = clone(e); c.sid = 's' + (++sb.seq); sb.entries.push(c); return c;
  }
  function remove(sb, sid) { sb.entries = sb.entries.filter(e => e.sid !== sid); }
  function clear(sb) { sb.entries = []; }
  function find(sb, sid) { return sb.entries.find(e => e.sid === sid) || null; }

  // Change one field of a copy. '' puts it back: the schedule time (ETA, ETD) or the rule (the others).
  // A new ETA or ETD frees the Sealing, Truck and Strip typed in the Sheet, so they follow the rules again;
  // the ones set by hand in the sandbox stay. Returns false when the value is not understood.
  function setField(e, field, value) {
    const col = FIELDS[field];
    if (!e || !col) return false;
    let v = String(value === undefined || value === null ? '' : value).trim();
    if (['eta', 'etd', 'sealing', 'truck', 'strip'].includes(field)) { v = normTime(v); if (v && !TIME.test(v)) return false; }
    if (field === 'trucks' && v && !/^[1-4]$/.test(v)) return false;
    if (field === 'duration' && v && !/^\d+$/.test(v)) return false;
    if (field === 'profile') { v = v.toUpperCase(); if (v && v !== 'TURN' && v !== 'DAYSTOP') return false; }
    if (field === 'eta' || field === 'etd') {
      if (!v) v = String(e.orig[col] || '');
      RULE_TIMES.forEach(k => { if (!e.set.includes(k)) e.raw[k] = ''; });
      if (field === 'etd') e.box = e.box && e.box.set ? e.box : { rule: true };
    } else if (RULE_TIMES.includes(col)) {
      e.set = e.set.filter(k => k !== col); if (v) e.set.push(col);
    }
    e.raw[col] = v;
    return true;
  }
  // Food ready and Flight checker (master production schedule) are counted back from the truck: a time typed
  // here is kept as this flight's gap before the truck (FOOD_TO_TRUCK_MIN, CHECKER_TO_TRUCK_MIN on its row),
  // so it moves with the truck like the rule does. '' back to the rule. truckM: truck of the copy, minutes.
  const BEFORE_TRUCK = { food: 'FOOD_TO_TRUCK_MIN', checker: 'CHECKER_TO_TRUCK_MIN' };
  function setBeforeTruck(e, field, value, truckM) {
    const col = BEFORE_TRUCK[field];
    if (!e || !col) return false;
    const v = normTime(value);
    if (!v) { e.raw[col] = ''; e.set = e.set.filter(k => k !== col); return true; }
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    if (!m || !Number.isFinite(truckM)) return false;
    const t = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    if (t >= 1440 || parseInt(m[2], 10) >= 60) return false;
    const gap = ((((truckM - t) % 1440) + 1440) % 1440);
    e.raw[col] = String(gap);
    if (!e.set.includes(col)) e.set.push(col);
    return true;
  }
  // Box Time of a copy: 'HH:MM' set by hand (day D, D-1...), '' back to the rule (the BoxTime tab is ignored).
  function setBox(e, value, day) {
    const v = normTime(value);
    if (v && !TIME.test(v)) return false;
    e.box = v ? { set: true, m: v, day: day || 'D' } : { rule: true };
    return true;
  }
  // Delay or cancellation kept with the copy (played by the live simulation): { kind, min, side } or null.
  function setSim(e, sim) { e.sim = sim && (sim.kind === 'cancel' || Number.isFinite(sim.min)) ? { kind: sim.kind, min: sim.min || 0, side: sim.side === 'dep' ? 'dep' : 'arr' } : null; }
  // Back to the real flight as read from the Sheet.
  function restore(e) { e.raw = clone(e.orig); e.set = []; e.box = null; e.sim = null; }

  // The copies as flights of the board, built by the same code as the Sheet rows.
  // ctx: { unit, defaultUnit, airlines, settings, boxTime, airports } of the real site. Every copy is shown every day.
  function build(sb, ctx) {
    const out = [];
    sb.entries.forEach((e, i) => {
      const raw = Object.assign({}, e.raw, { _row: 90000 + i, DAYS: 'daily', ACTIVE: '' });
      let boxTime = ctx.boxTime || [];
      if (e.box && e.box.set) boxTime = [{ unit: ctx.unit, si: null, flight: raw.FLIGHT, override: e.box.m, day: e.box.day }];
      else if (e.box && e.box.rule) boxTime = [];
      const b = DS.buildUnit([raw], { unit: ctx.unit, defaultUnit: ctx.defaultUnit || '', airlines: ctx.airlines || [], settings: ctx.settings || {}, boxTime, airports: ctx.airports || [] });
      const f = b.rows[0];
      if (!f) return;
      f.id = 'sandbox:' + e.sid;
      f.sandbox = e.sid;
      f.srcId = e.src;
      f.setByHand = e.set.slice();
      out.push(f);
    });
    return out;
  }

  // Real flights that can be added: number or airline containing the text.
  function search(rows, text) {
    const q = String(text || '').trim().toUpperCase().replace(/\s+/g, '');
    return (rows || []).filter(f => !q || String(f.flight).toUpperCase().replace(/\s+/g, '').includes(q) || String(f.airline).toUpperCase().replace(/\s+/g, '').includes(q) || String(f.flightIn || '').toUpperCase().includes(q));
  }

  return { KEY, FIELDS, BEFORE_TRUCK, setBeforeTruck, load, save, add, duplicate, remove, clear, find, setField, setBox, setSim, restore, build, search };
});
