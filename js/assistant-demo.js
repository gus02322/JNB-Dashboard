// AI Assistant demo (menu > AI Assistant): a scripted chat showing what an AI assistant connected to
// Ops On Time through MCP could answer. No AI service and no API are called: each answer is built
// in the browser from the board's own data (todayEvents(), flights), then "typed" in the chat.
(function () {
  'use strict';
  const THR = () => AngaData.setting('RECALC_THRESHOLD_MIN', 5);
  const dayLabel = () => isToday(viewDate) ? 'today' : DAY_LABELS[viewDate.getDay()] + ' ' + viewDate.getDate() + ' ' + MON_LABELS[viewDate.getMonth()];
  const norm = s => String(s || '').toUpperCase().replace(/\s+/g, '').replace(/^([A-Z0-9]{2})0+(\d)/, '$1$2');
  const flightById = id => flights.find(f => f.id === id);
  const fl = (f, num) => `<a class="ai-fl" onclick="openFlightView('${esc(f.id)}')">${esc(num || f.flight)}</a>`;
  const timeChip = (ev) => ev.time !== ev.sched && !ev.cancelled ? `<b>${esc(ev.time)}</b> <s class="old-t">${esc(ev.sched)}</s>` : `<b>${esc(ev.time)}</b>`;
  const shift = ev => t2m(ev.time) - t2m(ev.sched);
  const cityOf = code => { const a = airportOf(code); return a && a.city ? a.city : ''; };
  const nowM = () => isToday(viewDate) ? nowMins() : 0;
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  // Flights running late: arrival or departure later than planned, or marked delayed.
  function delays() {
    const by = {}, all = todayEvents();
    const done = new Set(all.filter(e => e.type === 'etd' && e.live === 'dep').map(e => e.flightId));
    for (const ev of all) {
      if (ev.cancelled || (ev.type !== 'eta' && ev.type !== 'etd')) continue;
      if (ev.live === 'dep' || done.has(ev.flightId)) continue; // already gone: no longer a delay to act on
      const d = ev.late || shift(ev);
      if (d >= THR() || ev.status === 'delayed') {
        const cur = by[ev.flightId];
        if (!cur || d > cur.d) by[ev.flightId] = { ev, d: Math.max(d, 0) };
      }
    }
    return Object.values(by).sort((a, b) => b.d - a.d);
  }
  function eventsOf(id) { return todayEvents().filter(ev => ev.flightId === id); }
  function findFlight(text) {
    const words = String(text || '').toUpperCase().match(/[A-Z0-9]{2}\s?\d{1,4}[A-Z]?/g) || [];
    const day = viewDayOfWeek();
    for (const w of words) {
      const n = norm(w);
      const hit = flights.filter(f => norm(f.flight) === n || norm(f.flightIn) === n);
      if (hit.length) return hit.find(f => f.days.includes(day)) || hit[0];
    }
    return null;
  }
  // Flight used by the suggested truck question: a late flight with a truck, else the next truck.
  function sampleTruckFlight() {
    const d = delays().find(x => eventsOf(x.ev.flightId).some(e => e.type === 'truck'));
    if (d) return flightById(d.ev.flightId);
    const evs = todayEvents().filter(e => e.type === 'truck' && !e.cancelled);
    const next = evs.find(e => t2m(e.time) >= nowM()) || evs[0];
    return next ? flightById(next.flightId) : null;
  }

  // ---- Answers: each returns { tool, html } ----
  const A = {
    delays() {
      const list = delays();
      const tool = `get_delays(date="${dayLabel()}")`;
      if (!list.length) return { tool, html: `<p>No flight is running late ${dayLabel()}. Every arrival and departure on the board is on schedule.</p>` };
      let moved = false;
      const items = list.map(({ ev, d }) => {
        const f = flightById(ev.flightId), imp = eventsOf(ev.flightId).filter(e => (e.type === 'truck' || e.type === 'seal') && e.time !== e.sched && !e.cancelled);
        if (imp.length) moved = true;
        const what = ev.type === 'eta' ? 'arriving' : 'departing';
        const impTxt = imp.length ? `<br><span class="ai-dim">Recalculated: ${imp.map(e => esc(e.lbl) + ' ' + timeChip(e)).join(', ')}</span>` : '';
        return `<li>${fl(f, ev.flight)} <span class="ai-dim">${esc(f.airline)}</span> ${what} ${timeChip(ev)} <span class="ai-late">+${d} min</span>${impTxt}</li>`;
      }).join('');
      return { tool, html: `<p>${plural(list.length, 'flight')} ${list.length === 1 ? 'is' : 'are'} running late ${dayLabel()}:</p><ul>${items}</ul><p>The rest of the board is on time.${moved ? ' The trucks and sealings above have already been moved on the board.' : ''}</p>` };
    },
    truck(text) {
      const f = findFlight(text) || sampleTruckFlight();
      if (!f) return { tool: 'get_flight()', html: '<p>I could not find that flight on the board.</p>' };
      const evs = eventsOf(f.id), trucks = evs.filter(e => e.type === 'truck'), seal = evs.find(e => e.type === 'seal'), etd = evs.find(e => e.type === 'etd');
      const tool = `get_flight(flight="${f.flight}", date="${dayLabel()}")`;
      if (!trucks.length) return { tool, html: `<p>${fl(f)} has no truck departure ${dayLabel()}.</p>` };
      const lines = trucks.map(t => {
        const s = shift(t), why = s ? ` It was moved ${s > 0 ? 'later' : 'earlier'} by ${Math.abs(s)} min because the arrival changed.` : '';
        return `<p>The <b>${esc(t.lbl)}</b> for ${fl(f)} leaves at ${timeChip(t)}.${why}</p>`;
      }).join('');
      const city = cityOf(f.dest);
      const ctx = [seal ? 'sealing ' + timeChip(seal) : '', etd ? 'departure ' + timeChip(etd) + (city ? ' to ' + esc(city) : '') : ''].filter(Boolean).join(', ');
      return { tool, html: lines + (ctx ? `<p class="ai-dim">${esc(f.airline)}: ${ctx}.</p>` : '') };
    },
    next() {
      const m = nowM(), evs = todayEvents().filter(e => !e.cancelled && t2m(e.time) >= m && t2m(e.time) <= m + 60);
      const tool = `get_events(from="${fmtMins(m)}", to="${fmtMins(Math.min(m + 60, 1439))}")`;
      if (!evs.length) return { tool, html: '<p>Nothing is planned in the next hour.</p>' };
      const items = evs.map(e => `<li><b>${esc(e.time)}</b> ${esc(e.lbl)} ${fl(flightById(e.flightId), e.flight)} <span class="ai-dim">${esc(e.airline)}</span>${Math.abs(shift(e)) >= THR() ? ' <span class="ai-late">moved</span>' : ''}</li>`).join('');
      return { tool, html: `<p>${plural(evs.length, 'event')} in the next hour:</p><ul>${items}</ul>` };
    },
    summary() {
      const evs = todayEvents(), day = viewDayOfWeek(), fls = flights.filter(f => f.days.includes(day) && !f.demo);
      const n = t => evs.filter(e => e.type === t && !e.cancelled).length, late = delays(), cx = fls.filter(f => f.cancelled).length;
      const hours = {}; evs.forEach(e => { const h = Math.floor(t2m(e.time) / 60); hours[h] = (hours[h] || 0) + 1; });
      const peak = Object.entries(hours).sort((a, b) => b[1] - a[1])[0];
      const nx = evs.find(e => !e.cancelled && t2m(e.time) >= nowM());
      const als = new Set(fls.map(f => f.airline)).size;
      const html = `<p>Here is ${dayLabel()} at a glance:</p><ul>
        <li><b>${fls.length}</b> flights for <b>${als}</b> airlines: ${n('eta')} arrivals, ${n('etd')} departures</li>
        <li><b>${n('seal')}</b> sealings and <b>${n('truck')}</b> truck departures</li>
        <li>${late.length ? `<span class="ai-late">${plural(late.length, 'flight')} late</span>: ${late.map(x => fl(flightById(x.ev.flightId), x.ev.flight) + ' +' + x.d + ' min').join(', ')}` : 'No flight late'}${cx ? `, ${cx} cancelled` : ''}</li>
        ${peak ? `<li>Busiest hour: <b>${String(peak[0]).padStart(2, '0')}:00</b> (${plural(peak[1], 'event')})</li>` : ''}
        ${nx && isToday(viewDate) ? `<li>Next: <b>${esc(nx.time)}</b> ${esc(nx.lbl)} ${fl(flightById(nx.flightId), nx.flight)}</li>` : ''}</ul>`;
      return { tool: `get_day_summary(date="${dayLabel()}")`, html };
    },
    sealing() {
      const m = nowM(), evs = todayEvents().filter(e => e.type === 'seal' && !e.cancelled && t2m(e.time) >= m && t2m(e.time) <= m + 120);
      const tool = `get_events(type="sealing", from="${fmtMins(m)}", hours=2)`;
      if (!evs.length) return { tool, html: '<p>No sealing is due in the next 2 hours.</p>' };
      const items = evs.map(e => { const left = Math.round(t2m(e.time) - m); return `<li>${timeChip(e)} ${fl(flightById(e.flightId), e.flight)} <span class="ai-dim">${esc(e.airline)}</span>${isToday(viewDate) ? ` <span class="ai-dim">${left < 1 ? 'now' : 'in ' + fmtDur(left)}</span>` : ''}</li>`; }).join('');
      return { tool, html: `<p>${plural(evs.length, 'sealing')} due in the next 2 hours:</p><ul>${items}</ul>` };
    },
    draft() {
      const late = delays()[0];
      if (!late) return { tool: 'get_delays()', html: '<p>No flight is late right now, so there is no delay update to write.</p>' };
      const f = flightById(late.ev.flightId), evs = eventsOf(f.id);
      const tr = evs.filter(e => e.type === 'truck'), seal = evs.find(e => e.type === 'seal');
      const body = [`Hi team,`, ``, `${f.flight} (${f.airline}${late.ev.flight !== f.flight ? ', inbound ' + late.ev.flight : ''}) is running ${late.d} min late: ${late.ev.type === 'eta' ? 'new arrival' : 'new departure'} ${late.ev.time} instead of ${late.ev.sched}.`,
        ...tr.map(t => `${t.lbl}: ${t.time}${t.time !== t.sched ? ' (was ' + t.sched + ')' : ''}`),
        ...(seal ? [`Sealing: ${seal.time}${seal.time !== seal.sched ? ' (was ' + seal.sched + ')' : ''}`] : []), ``, `Thanks.`].join('\n');
      return { tool: `get_flight(flight="${late.ev.flight}") · draft_message(to="loading team")`,
        html: `<p>Here is a draft for the loading team about ${fl(f)}:</p><pre class="ai-draft">${esc(body)}</pre><p class="ai-dim">Draft only: nothing is sent.</p>` };
    },
    flight(text) {
      const f = findFlight(text);
      if (!f) return null;
      const evs = eventsOf(f.id), tool = `get_flight(flight="${f.flight}", date="${dayLabel()}")`;
      if (!evs.length) return { tool, html: `<p>${fl(f)} does not operate ${dayLabel()}.</p>` };
      return { tool, html: `<p>${fl(f)} <span class="ai-dim">${esc(f.airline)}</span> ${dayLabel()}:</p><ul>${evs.map(e => `<li>${esc(e.lbl)} ${timeChip(e)}</li>`).join('')}</ul>` };
    },
    help() {
      return { tool: null, html: '<p>In this demo I can answer about delays, truck departures, sealing, the next hour, a summary of the day, a given flight, or draft a delay message. Try one of the questions below.</p>' };
    },
  };

  function suggestions() {
    const tf = sampleTruckFlight();
    return [
      ['delays', 'Which flights are running late?'],
      ['truck', tf ? `When does the truck leave for ${tf.flight}?` : 'When does the next truck leave?', tf ? tf.flight : ''],
      ['next', "What's coming up in the next hour?"],
      ['sealing', 'Which sealings are due in the next 2 hours?'],
      ['summary', `Give me a summary of ${isToday(viewDate) ? 'today' : 'the day'}`],
      ['draft', 'Draft a delay update for the loading team'],
    ];
  }
  function intentOf(text) {
    const t = text.toLowerCase();
    if (/draft|message|email|write|tell the/.test(t)) return 'draft';
    if (/truck|strip|load/.test(t)) return 'truck';
    if (/seal/.test(t)) return 'sealing';
    if (/late|delay|behind|on time/.test(t)) return 'delays';
    if (/next|coming|upcoming|hour|soon/.test(t)) return 'next';
    if (/summary|summari|overview|today|glance|brief/.test(t)) return 'summary';
    if (findFlight(text)) return 'flight';
    return 'help';
  }

  let busy = false;
  const box = () => document.getElementById('ai-msgs');
  function scrollEnd() { const b = box(); if (b) b.scrollTop = b.scrollHeight; }
  function add(cls, html) { const d = document.createElement('div'); d.className = 'ai-msg ' + cls; d.innerHTML = html; box().appendChild(d); scrollEnd(); return d; }
  function ask(text, key) {
    if (busy || !text.trim()) return;
    busy = true; renderSuggest();
    add('ai-user', esc(text));
    const intent = key || intentOf(text);
    const ans = (A[intent] && A[intent](text)) || A.help();
    const bot = add('ai-bot', '');
    const wait = ms => new Promise(r => setTimeout(r, ms));
    (async () => {
      if (ans.tool) {
        bot.innerHTML = `<div class="ai-tool"><span class="ai-spin"></span>Calling <code>ops_on_time.${esc(ans.tool)}</code></div>`; scrollEnd();
        await wait(900);
        bot.innerHTML = `<div class="ai-tool done">✓ <code>ops_on_time.${esc(ans.tool)}</code></div>`;
      }
      const body = document.createElement('div'); body.className = 'ai-text'; body.innerHTML = '<span class="ai-typing"><i></i><i></i><i></i></span>'; bot.appendChild(body); scrollEnd();
      await wait(600);
      body.innerHTML = ans.html;
      const parts = [...body.querySelectorAll('p, li, pre')];
      parts.forEach(p => p.classList.add('ai-hide'));
      for (const p of parts) { await wait(p.tagName === 'LI' ? 160 : 260); p.classList.remove('ai-hide'); scrollEnd(); }
      busy = false; renderSuggest();
    })();
  }
  function renderSuggest() {
    const el = document.getElementById('ai-suggest'); if (!el) return;
    el.innerHTML = suggestions().map(([k, q]) => `<button type="button" class="ai-chip" ${busy ? 'disabled' : ''} data-k="${k}">${esc(q)}</button>`).join('');
    el.querySelectorAll('.ai-chip').forEach(b => { b.onclick = () => ask(b.textContent, b.dataset.k); });
  }
  function reset() {
    if (busy) return;
    box().innerHTML = '';
    add('ai-bot', `<div class="ai-text"><p>Hello. I am connected to the Ops On Time board through MCP, so I can read flights, ETAs, sealing and truck times for ${esc(unitName(AngaData.get().unit))}. Ask me anything about ${dayLabel()}'s operations.</p></div>`);
    renderSuggest();
  }
  function build() {
    if (!box()) return;
    if (!box().children.length) reset(); else renderSuggest();
    const st = document.getElementById('ai-unit'); if (st) st.textContent = unitName(AngaData.get().unit) || '';
  }
  function submit(e) { e.preventDefault(); const i = document.getElementById('ai-input'); const v = i.value; i.value = ''; ask(v); return false; }
  window.AiDemo = { build, reset, submit, ask };
})();
