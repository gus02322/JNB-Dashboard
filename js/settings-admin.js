/*
 * Ops On Time Settings: editing the Sheet from the app (business rules, flights, airlines, devices, Excel import)
 * and the per-screen Device profile (?device=TOKEN).
 * Every edit goes through AngaData.edit, then the data is read again: kept in this browser while SHEET_WRITE is off
 * (demo), else written to the Sheet by the relay (password = EDIT_KEY script property).
 * Loaded before the main script of index.html: uses its globals (flights, esc, showToast, alertSettings...) at call time only.
 */

/* ---------- write helper ---------- */
function editKey(){try{return sessionStorage.getItem('oot_edit_key')||'';}catch(e){return '';}}
function setEditKey(v){try{sessionStorage.setItem('oot_edit_key',String(v||''));}catch(e){}}
let _editBusy=false;
async function sheetEdit(req,okMsg){
  if(_editBusy){showToast('Saving, wait…');return false;}
  _editBusy=true;document.body.classList.add('saving');
  try{
    const out=await AngaData.edit(Object.assign({key:editKey()},req));
    if(!out.ok){showToast('Not saved: '+(out.error||'error'));if(/password|EDIT_KEY/i.test(out.error||'')){settingsTab='system';setSettingsTab('system');}return false;}
    showToast(out.local?(okMsg||'Saved')+' · on this screen only':(okMsg||'Saved in the Sheet'));
    await fetchGSheet();
    renderConfig();renderUnitPanels();
    return true;
  }finally{_editBusy=false;document.body.classList.remove('saving');}
}
// Two-click confirmation for destructive buttons (no browser dialog).
function armed(btn){if(btn.dataset.armed==='1')return true;btn.dataset.armed='1';const t=btn.textContent;btn.textContent='Confirm?';btn.classList.add('armed');setTimeout(()=>{btn.dataset.armed='';btn.textContent=t;btn.classList.remove('armed');},3000);return false;}
function fval(id){const el=document.getElementById(id);return el?String(el.value||'').trim():'';}

/* ---------- business rules (no API / system key) ---------- */
const PROFILE_LBL={TURN:'Strip & load',DAYSTOP:'Day stop'};
const BIZ_GROUPS=[
  ['Truck departure',['DAY_STOP_MIN_GROUND','TURN_TRUCK_ETD_OFFSET_MIN','TURN_TRUCK_OFFSET_MIN','DAYSTOP_STRIP_OFFSET_MIN','DAYSTOP_TRUCK_OFFSET_MIN']],
  ['Truck allocation',['TRUCKS_NARROWBODY','TRUCKS_WIDEBODY','TRUCKS_747','TRUCKS_A380']],
  ['Sealing',['SEAL_TO_TRUCK_MIN','SEAL_TO_TRUCK_WIDE_MIN','LONG_HAUL_MIN','HAUL_FILTER_MIN']],
  ['Master production schedule',['CHECKER_TO_TRUCK_MIN','FOOD_TO_TRUCK_MIN']],
  ['Box Time',['BOX_LONG_HAUL_MIN','BOX_SHORT_HAUL_MIN','PREP_D1_WINDOW','PREP_D1_BOX_TIME']],
  ['Ready by department',['READY_DEPARTMENTS']],
  ['TSU and Deadhead',['TSU_END']],
  ['Live changes and alerts',['RECALC_THRESHOLD_MIN','TIGHT_SLOT_MIN','DAYSTOP_MARGIN_MIN','ALERT_DEFAULT_MIN']],
  ['Data checks',['HEALTH_GAP_MIN']],
];
// Rules hidden from users (still read from the Sheet when filled there).
const HIDDEN_RULES=['WIDEBODY_AIRLINES','WIDEBODY_TYPES','TRUCK_EXCEPTIONS','SEAL_EXCEPTIONS'];
// Plain labels shown to users: [label, help]. The rule code stays in the tooltip.
const BIZ_LABELS={
  TURN_TRUCK_ETD_OFFSET_MIN:['Strip & load: when the truck leaves','One truck empties the aircraft and loads the outbound meals in the same visit. It leaves this many minutes before the departure. Example: -180 = 3 h before take-off. Never earlier than the limit below.'],
  TURN_TRUCK_OFFSET_MIN:['Strip & load: earliest truck vs arrival','The strip & load truck never leaves before this many minutes before (-) or after (+) the arrival: the aircraft must be there. Example: -30 = not before 30 min before landing. On a short turn, or when the aircraft is late, the truck follows the arrival.'],
  DAYSTOP_STRIP_OFFSET_MIN:['Day stop: when the Strip truck leaves','Day stop: a first truck empties the aircraft after landing. It leaves this many minutes before (-) or after (+) the arrival. Example: -30 = 30 min before the aircraft lands. Moves with a late arrival. No sealing for this truck.'],
  DAYSTOP_TRUCK_OFFSET_MIN:['Day stop: when the Load truck leaves','Day stop: a second truck brings the meals and drinks before take-off. It leaves this many minutes before the departure. Example: -180 = 3 h before take-off. The sealing and the Box Time depend on it. A late arrival does not move it.'],
  DAY_STOP_MIN_GROUND:['Ground time that makes a flight a day stop','A flight scheduled on the ground at least this many minutes is a day stop (two trucks: Strip, then Load); shorter, it is a strip & load (one truck). Example: 720 = 12 h (a 5 h turn is still a strip & load). A flight can be set by hand in Flights > Ground profile.'],
  TRUCKS_NARROWBODY:['Trucks for a narrow body','Number of trucks (1 to 4) for an A320 family, 737, 757 or regional aircraft, when the flight has no truck allocation of its own (Flights). Aircraft type from the API; unknown type: nothing shown.'],
  TRUCKS_WIDEBODY:['Trucks for a wide body','Number of trucks (1 to 4) for an A330, A340, A350, 767, 777 or 787, when the flight has no truck allocation of its own (Flights).'],
  TRUCKS_747:['Trucks for a Boeing 747','Number of trucks (1 to 4) for a 747, when the flight has no truck allocation of its own (Flights).'],
  TRUCKS_A380:['Trucks for an A380','Number of trucks (1 to 4) for an A380 (main deck and upper deck), when the flight has no truck allocation of its own (Flights).'],
  SEAL_TO_TRUCK_MIN:['Sealing before the truck, short haul','The trolleys are sealed this many minutes before the truck leaves, for short haul flights.'],
  SEAL_TO_TRUCK_WIDE_MIN:['Sealing before the truck, long haul','The trolleys are sealed this many minutes before the truck leaves, for long haul flights (more services on board).'],
  HAUL_FILTER_MIN:['Long haul from this flight time (filter, sealing and Box Time)','A flight of at least this many minutes is long haul for the screens\' Long haul / Short haul filter, the sealing time and the Box Time. Used when the setting above is empty.'],
  LONG_HAUL_MIN:['Flight time from which a flight is long haul','A flight of at least this many minutes is long haul and uses the long haul sealing time. Empty: the long / short haul filter value below is used. Flight time not known: short haul.'],
  BOX_LONG_HAUL_MIN:['Box Time before departure, long haul','The Box Time of a long haul flight is this many minutes before its departure time (ETD). Example: 720 = 12 h before. When it falls the day before, it is shown as D-1.'],
  BOX_SHORT_HAUL_MIN:['Box Time before departure, short haul','The Box Time of a short haul flight is this many minutes before its departure time (ETD). Example: 240 = 4 h before. When it falls the day before, it is shown as D-1.'],
  CHECKER_TO_TRUCK_MIN:['Flight checker done before the truck','The flight checker has checked the trolleys this many minutes before the truck leaves (Load truck in a day stop). Example: 120 = 2 h before. With the truck at ETD - 3 h: checker at ETD - 5 h.'],
  FOOD_TO_TRUCK_MIN:['Food ready before the truck','The food production is ready this many minutes before the truck leaves (Load truck in a day stop). Example: 120 = 2 h before.'],
  PREP_D1_WINDOW:['Built the day before: departures in this window','Flights leaving in this time window (HH:MM-HH:MM, e.g. 06:00-13:00) are made and packed the day before: their Box Time is on D-1. Empty: off.'],
  PREP_D1_BOX_TIME:['Built the day before: Box Time','Box Time on the day before (HH:MM) for the flights of the window above. A rule that already gives an earlier Box Time keeps it.'],
  READY_DEPARTMENTS:['Departments that confirm "Ready"','Each department gets a Ready button on the flight card. Names separated by commas. Example: Food production, Make & pack, Bar, Equipment, Checker.'],
  TSU_END:['TSU end when the airline has none','When the TSU production must be finished: a time (HH:MM) or minutes before the Box Time. Used for airlines without their own TSU end.'],
  RECALC_THRESHOLD_MIN:['Smallest arrival change that moves the plan','A new arrival time moves the truck (quick turn) only when it differs by at least this many minutes. Avoids small jumps on screen.'],
  TIGHT_SLOT_MIN:['"Slot too tight" alert','When a new arrival moves a truck departure to less than this many minutes from now, a "Slot too tight" alert is shown.'],
  DAYSTOP_MARGIN_MIN:['Day stop: late arrival alert','For a day stop, an alert is shown when the arrival leaves less than this many minutes before the truck leaves.'],
  ALERT_DEFAULT_MIN:['Alert lead time on a new screen','How many minutes before an event a screen alerts, until its own setting is changed.'],
  HEALTH_GAP_MIN:['Check of the times typed in the Sheet','A sealing or truck time typed in the Sheet that differs from what the rules give by at least this many minutes is listed in System > Data health, to check for a typing error or a rule to adjust. Nothing changes on screen.'],
};
function bizLabel(k){return BIZ_LABELS[k]||[k,bizDef(k)[1]];}
const BIZ_EXTRA={ALERT_DEFAULT_MIN:['15','Default alert lead time on a new screen, minutes']};
const BIZ_TIME=['PREP_D1_BOX_TIME'];
let rulesTarget=null;
function bizDef(k){const d=AngaRules.RULE_DEFS.find(r=>r[0]===k);return d?[d[1],d[2]]:BIZ_EXTRA[k]||['',''];}
function bizCheck(k,v){
  if(v==='')return '';
  if(BIZ_TIME.includes(k))return AngaRules.t2m(v)===null?'Use HH:MM':'';
  if(k==='TSU_END')return AngaRules.parseTsuRule(v)?'':'Use HH:MM or minutes before the Box Time';
  if(k==='PREP_D1_WINDOW')return AngaRules.parseWindow(v)?'':'Use HH:MM-HH:MM, e.g. 06:00-13:00';
  if(k==='READY_DEPARTMENTS')return AngaRules.parseDepartments(v).length?'':'At least one department name';
  if(/_EXCEPTIONS$/.test(k))return v.split('|').every(p=>/^[A-Z0-9]{2,3}\d{1,5}[A-Z]?:/i.test(p.trim()))?'':'Use FLIGHT:value separated by |';
  if(/^WIDEBODY_/.test(k))return '';
  if(/^TRUCKS_/.test(k))return /^[1-4]$/.test(v)?'':'1 to 4 trucks';
  if(/^BOX_(LONG|SHORT)_HAUL_MIN$/.test(k))return /^\d{1,4}$/.test(v)&&parseInt(v,10)<=4320?'':'Minutes before the departure, 0 to 4320 (72 h)';
  return /^-?\d{1,5}$/.test(v)?'':'Whole minutes';
}
function renderBusinessRules(){
  const el=document.getElementById('cfg-brules');if(!el)return;
  const st=AngaData.get(),unitTab='RULES_'+st.unit;
  if(!rulesTarget)rulesTarget=unitTab;
  const G=st.globalRules||{},U=st.unitRules||{};
  const row=k=>{
    const [dflt,desc]=bizDef(k),inUnit=U[k]!==undefined&&U[k]!=='',inAll=G[k]!==undefined&&G[k]!=='';
    const eff=inUnit?U[k]:inAll?G[k]:dflt,from=inUnit?unitTab:inAll?'RULES':'default';
    const mine=rulesTarget===unitTab?(U[k]||''):(G[k]||'');
    const wide=/_EXCEPTIONS$/.test(k);
    const [lbl,help]=bizLabel(k);
    return `<tr><td title="${esc(k)}"><b>${esc(lbl)}</b><div class="biz-desc">${esc(help)}</div></td>
      <td class="biz-eff">${esc(eff===''?'(off)':eff)}<div class="biz-from">${esc(from)}</div></td>
      <td><input class="biz-in${wide?' wide':''}" id="biz-${k}" value="${esc(mine)}" placeholder="${esc(rulesTarget===unitTab?(inAll?G[k]:dflt)||'empty':dflt||'empty')}" onkeydown="if(event.key==='Enter')saveBizRule('${k}')"></td>
      <td><button class="cfg-link" onclick="saveBizRule('${k}')">Save</button></td></tr>`;
  };
  el.innerHTML=`<div class="biz-head">Save for <select id="biz-target" onchange="rulesTarget=this.value;renderBusinessRules()">
      <option value="${esc(unitTab)}"${rulesTarget===unitTab?' selected':''}>this site only (${esc(unitName(st.unit))})</option>
      <option value="RULES"${rulesTarget==='RULES'?' selected':''}>all sites</option></select>
      <span class="biz-note">A unit value wins over RULES. Empty box + Save = back to the next level. API and system settings are not here.</span></div>
    ${BIZ_GROUPS.map(([g,keys])=>`<h3 class="biz-group">${esc(g)}</h3><div class="cfg-table-wrap" style="max-height:none"><table class="cfg-table biz-table"><tr><th>Rule</th><th>In use</th><th>New value</th><th></th></tr>${keys.map(row).join('')}</table></div>`).join('')}`;
}
function saveBizRule(k){
  const v=fval('biz-'+k).replace(/\s*\|\s*/g,'|'),err=bizCheck(k,v);
  if(err){showToast(bizLabel(k)[0]+': '+err);return;}
  sheetEdit({tab:rulesTarget,action:'setKv',name:k,value:v},bizLabel(k)[0]+': saved');
}

/* ---------- flights ---------- */
const FLIGHT_FIELDS=[
  ['FLIGHT','Flight','ZZ101'],['AIRLINE','Airline',''],['DAYS','Days','1234567 or daily'],['ETA','ETA','HH:MM'],['ETD','ETD','HH:MM'],
  ['SEALING','Sealing','HH:MM'],['TRUCK','Truck (Strip & Load, or Load in a day stop)','HH:MM'],['TRUCKS','Truck allocation (trucks for this aircraft)','1 to 4'],['TRUCK_GROUP','Shared truck (same code = same truck)','e.g. T1'],['FLIGHT_IN','Inbound flight',''],['RULE_PROFILE','Ground profile',''],
  ['DURATION_MIN','Flight time (min)','long / short haul'],['DEADHEAD','Deadhead positions (empty galley spaces for clean equipment)','G1, G4'],['ACTIVE','Active',''],['NOTES','Notes',''],
];
let flightEditing=null;
function flightRowById(id){return (AngaData.get().flightRows||[]).find(f=>f.id===id);}
function flightMatch(f){const o=f.raw||{};return o.SI?{SI:o.SI,FLIGHT:o.FLIGHT}:{FLIGHT:o.FLIGHT,DAYS:o.DAYS||''};}
function flightHint(f,k){
  if(!f)return '';
  const auto={ETA:f.src.eta==='auto'&&f.eta,ETD:f.src.etd==='auto'&&f.etd,DAYS:f.src.days==='auto'&&(f.raw.AUTO_DAYS||''),FLIGHT_IN:f.src.flightIn==='auto'&&f.flightIn}[k];
  if(auto)return 'From API: '+auto;
  if(k==='SEALING'&&f.src.sealing==='rule'&&f.sealing)return 'Rule: '+f.sealing;
  if(k==='TRUCK'&&f.src.truck==='rule'&&f.truck)return 'Rule: '+f.truck;
  if(k==='TRUCKS'&&f.trucks&&f.trucks.source!=='manual')return 'Auto: '+f.trucks.n+' ('+(f.aircraft||'')+')';
  if(k==='TRUCK_GROUP'&&f.plan&&f.plan.truckShared)return 'With '+f.plan.truckShared.with.join(', ');
  if(k==='RULE_PROFILE'&&f.plan)return 'Auto: '+(PROFILE_LBL[f.plan.profile]||f.plan.profile)+(f.plan.ground!==null&&f.plan.ground!==undefined?' ('+Math.floor(f.plan.ground/60)+'h'+String(f.plan.ground%60).padStart(2,'0')+' on the ground)':'');
  return '';
}
// Fields the API (ADB) fills: never edited by hand once the API gives them (Charles, 15/12/2026).
const API_FIELDS={ETA:'AUTO_STA',ETD:'AUTO_STD',DAYS:'AUTO_DAYS',FLIGHT_IN:'AUTO_FLIGHT_IN'};
function apiLocked(f,k){return !!(f&&API_FIELDS[k]&&String((f.raw||{})[API_FIELDS[k]]||'').trim());}
function openFlightForm(id){
  flightEditing=id||'new';
  const f=id?flightRowById(id):null,o=f?f.raw:{},box=document.getElementById('cfg-flight-form');if(!box)return;
  const names=(AngaData.get().airlines||[]).map(a=>a.name).sort();
  const input=([k,l,ph])=>{
    const v=o[k]||'',hint=flightHint(f,k);
    let ctl;
    if(apiLocked(f,k)){const shown=v||String(o[API_FIELDS[k]]||'');
      return `<label class="ff-locked" title="Given by the API: not editable"><span>${esc(l)} 🔒</span><input id="ff-${k}" value="${esc(shown)}" readonly tabindex="-1"><em class="src-a">From API${v&&v!==o[API_FIELDS[k]]?' (schedule '+esc(o[API_FIELDS[k]])+')':''}</em></label>`;}
    if(k==='RULE_PROFILE')ctl=`<select id="ff-${k}"><option value="">Auto: ground time${f&&f.plan&&f.plan.profileSource!=='manual'?' ('+esc(PROFILE_LBL[f.plan.profile]||f.plan.profile)+')':''}</option>${['TURN','DAYSTOP'].map(p=>`<option value="${p}"${String(v).toUpperCase()===p?' selected':''}>${PROFILE_LBL[p]}</option>`).join('')}</select>`;
    else if(k==='TRUCKS')ctl=`<select id="ff-${k}"><option value="">${f&&f.trucks&&f.trucks.source!=='manual'?'Auto: '+f.trucks.n:'Auto (aircraft type)'}</option>${[1,2,3,4].map(n=>`<option value="${n}"${String(v).trim()===String(n)?' selected':''}>${n}</option>`).join('')}</select>`;
    else if(k==='ACTIVE')ctl=`<select id="ff-${k}">${[['','Yes'],['NO','No'],['CANCELLED','Cancelled']].map(([x,t])=>`<option value="${x}"${String(v).toUpperCase()===x||(x===''&&!['NO','CANCELLED'].includes(String(v).toUpperCase()))?' selected':''}>${t}</option>`).join('')}</select>`;
    else ctl=`<input id="ff-${k}" value="${esc(v)}" placeholder="${esc(hint||ph)}"${k==='AIRLINE'?' list="ff-airlines"':''}>`;
    return `<label><span>${esc(l)}</span>${ctl}${hint?`<em class="${/^From API/.test(hint)?'src-a':'src-r'}">${esc(hint)}</em>`:''}</label>`;
  };
  box.innerHTML=`<div class="ff-title">${f?'Edit '+esc(f.flight)+(f.si?' (SI '+esc(f.si)+')':''):'New flight'} <span class="biz-note">🔒 = given by the API, not editable. Empty time = filled by the API or the rule</span></div>
    <datalist id="ff-airlines">${names.map(n=>`<option value="${esc(n)}">`).join('')}</datalist>
    <div class="ff-grid">${FLIGHT_FIELDS.map(input).join('')}</div>
    <div class="ff-actions"><button class="btn-primary" onclick="saveFlightForm()">Save</button><button class="cfg-link" onclick="closeFlightForm()">Cancel</button></div>`;
  box.style.display='';box.scrollIntoView({block:'nearest'});
  const sec=document.getElementById('cfg-flights-sec');if(sec)sec.classList.add('form-open');
}
function closeFlightForm(){flightEditing=null;const b=document.getElementById('cfg-flight-form');if(b){b.style.display='none';b.innerHTML='';}const sec=document.getElementById('cfg-flights-sec');if(sec)sec.classList.remove('form-open');}
function saveFlightForm(){
  const f=flightEditing&&flightEditing!=='new'?flightRowById(flightEditing):null,o=f?f.raw:{},values={};
  for(const [k] of FLIGHT_FIELDS){
    if(apiLocked(f,k))continue; // read only: never written
    let v=fval('ff-'+k);
    if(['ETA','ETD','SEALING','TRUCK'].includes(k)&&v){const m=AngaRules.t2m(v);if(m===null){showToast(k+': use HH:MM');return;}v=AngaRules.m2t(m);}
    if(k==='DAYS'&&v&&!/^(daily|[0-7]+)$/i.test(v.replace(/\s/g,''))){showToast('Days: 1 to 7, daily or 0');return;}
    if(k==='DURATION_MIN'&&v&&!/^\d{1,4}$/.test(v)){showToast('Flight time: whole minutes');return;}
    if(k==='TRUCK_GROUP'){v=v.toUpperCase().replace(/\s+/g,'');if(v&&!/^[A-Z0-9_-]{1,12}$/.test(v)){showToast('Shared truck: a short code, letters and digits (e.g. T1)');return;}}
    if(String(o[k]||'')!==v&&(f||v))values[k]=v;
  }
  if(!f&&!values.FLIGHT){showToast('Flight number needed');return;}
  if((values.FLIGHT||o.FLIGHT)&&!AngaRules.normFlight(values.FLIGHT||o.FLIGHT)){showToast('Flight number not understood');return;}
  if(!Object.keys(values).length){closeFlightForm();return;}
  const st=AngaData.get();
  sheetEdit({tab:st.unit,action:'saveRow',match:f?flightMatch(f):null,values},(f?f.flight+' saved':values.FLIGHT+' added')+' in '+unitName(st.unit)).then(ok=>{if(ok)closeFlightForm();});
}
function deleteFlight(id,btn){
  const f=flightRowById(id);if(!f||!armed(btn))return;
  const st=AngaData.get();
  sheetEdit({tab:st.unit,action:'deleteRow',match:flightMatch(f)},f.flight+' deleted from '+unitName(st.unit));
}

/* ---------- airlines: names only (codes and colours stay in the Sheet); TSU end per airline in Rules ---------- */
let airlinesAll=false;
function renderAirlinesAdmin(){
  const el=document.getElementById('cfg-airlines');if(!el)return;
  const st=AngaData.get(),used=new Set((st.flightRows||[]).map(f=>f.airline));
  const all=(st.airlines||[]).slice().sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  const list=airlinesAll?all:all.filter(a=>used.has(a.name));
  const airport=AngaData.setting('AIRPORT_IATA','')||AngaData.setting('AIRPORT_ICAO','')||st.unit;
  el.innerHTML=`<div class="biz-head"><span class="biz-note">${airlinesAll?'All airlines':'Airlines at '+esc(airport)} · ${list.length} · offered when a flight is added</span>
      <button class="cfg-link" onclick="airlinesAll=!airlinesAll;renderAirlinesAdmin()">${airlinesAll?'Only this airport':'Show all'}</button></div>
    <div class="sel-list" style="max-height:420px">${list.map(a=>`<div class="sel-row" style="cursor:default"><span class="al-dot" style="background:${esc(a.color||'#888')}"></span>${esc(a.name)}</div>`).join('')||'<div class="dev-empty">No airline</div>'}</div>`;
}
function addAirline(){
  const name=fval('af-NAME');if(!name){showToast('Name needed');return;}
  if((AngaData.get().airlines||[]).some(a=>a.name.toLowerCase()===name.toLowerCase())){showToast(name+' is already in the list');return;}
  sheetEdit({tab:'Airlines',action:'saveRow',match:null,values:{NAME:name}},name+' added');
}
// Rules per airline: Airlines tab columns (empty = general rule). [column, header, kind]
const AL_RULES=[
  ['SEAL_TO_TRUCK_MIN','Sealing before truck, short haul (min)','num'],
  ['SEAL_TO_TRUCK_WIDE_MIN','Sealing before truck, long haul (min)','num'],
  ['DAY_STOP_MIN_GROUND','Day stop from this ground time (min)','num'],
  ['TURN_TRUCK_ETD_OFFSET_MIN','Strip & load: truck vs departure (min)','num'],
  ['TURN_TRUCK_OFFSET_MIN','Strip & load: earliest truck vs arrival (min)','num'],
  ['DAYSTOP_STRIP_OFFSET_MIN','Day stop: Strip truck vs arrival (min)','num'],
  ['DAYSTOP_TRUCK_OFFSET_MIN','Day stop: Load truck vs departure (min)','num'],
  ['BOX_LONG_HAUL_MIN','Box Time before ETD, long haul (min)','num'],
  ['BOX_SHORT_HAUL_MIN','Box Time before ETD, short haul (min)','num'],
  ['CHECKER_TO_TRUCK_MIN','Flight checker before truck (min)','num'],
  ['FOOD_TO_TRUCK_MIN','Food ready before truck (min)','num'],
  ['TSU_END','TSU end (HH:MM or min before Box)','tsu'],
];
function unitAirlinesList(){const st=AngaData.get(),used=new Set((st.flightRows||[]).map(f=>f.airline));return (st.airlines||[]).filter(a=>used.has(a.name)).sort((a,b)=>a.name.localeCompare(b.name));}
function airlineRuleValue(a,k){return k==='TSU_END'?(a.tsuEnd||''):((a.rules||{})[k]||'');}
function renderAirlineRules(){
  const el=document.getElementById('cfg-al-rules');if(!el)return;
  const list=unitAirlinesList(),gen=k=>{const v=AngaData.setting(k,'');return v!==''?v:bizDef(k)[0]||'';};
  el.innerHTML=`<div class="cfg-table-wrap" style="max-height:none"><table class="cfg-table al-rules"><tr><th>Airline</th>${AL_RULES.map(r=>`<th class="wrap">${esc(r[1])}</th>`).join('')}<th></th></tr>
    ${list.map((a,i)=>`<tr><td class="wrap"><b>${esc(a.name)}</b></td>${AL_RULES.map(([k])=>`<td><input class="biz-in" id="alr-${i}-${k}" value="${esc(airlineRuleValue(a,k))}" placeholder="${esc(gen(k)||'-')}"></td>`).join('')}<td><button class="cfg-link" onclick="saveAirlineRules(${i})">Save</button></td></tr>`).join('')||`<tr><td colspan="${AL_RULES.length+2}">No airline</td></tr>`}</table></div>`;
}
function saveAirlineRules(i){
  const a=unitAirlinesList()[i];if(!a)return;
  const values={};
  for(const [k,lbl,kind] of AL_RULES){
    const v=fval('alr-'+i+'-'+k);
    if(v!==''){
      if(kind==='tsu'&&!AngaRules.parseTsuRule(v)){showToast(lbl+': HH:MM or minutes before the Box Time');return;}
      if(kind!=='tsu'&&!/^-?\d{1,4}$/.test(v)){showToast(lbl+': whole minutes');return;}
      if(kind==='box'&&parseInt(v,10)>0){showToast('The Box Time is always before the sealing: use a negative number (e.g. -240)');return;}
    }
    if(v!==airlineRuleValue(a,k))values[k]=v;
  }
  if(!Object.keys(values).length){showToast('Nothing changed');return;}
  sheetEdit({tab:'Airlines',action:'saveRow',match:{NAME:a.name},values},a.name+': rules saved');
}

/* ---------- rules per flight: same columns on the flight's row (empty = airline rule, then general rule) ---------- */
let flRulesQuery='',flRulesExtra=[];
function flightRuleValue(f,k){return String((f.raw||{})[k]||'').trim();}
function flightHasRules(f){return AL_RULES.some(([k])=>flightRuleValue(f,k)!=='');}
function flightRuleRows(){
  const all=AngaData.get().flightRows||[],q=flightSearchKey(flRulesQuery);
  const found=q?all.filter(f=>[f.flight,f.flightIn,(f.raw||{}).FLIGHT].some(x=>flightSearchKey(x).includes(q))).slice(0,20):[];
  const keep=all.filter(f=>flightHasRules(f)||flRulesExtra.includes(f.id));
  return [...new Map(keep.concat(found).map(f=>[f.id,f])).values()];
}
function airlineOrGeneral(f,k){
  const a=(AngaData.get().airlines||[]).find(x=>x.name===f.airline);
  const av=a?airlineRuleValue(a,k):'';if(av!=='')return av;
  const v=AngaData.setting(k,'');return v!==''?v:bizDef(k)[0]||'';
}
function renderFlightRules(){
  const el=document.getElementById('cfg-fl-rules');if(!el)return;
  const rows=flightRuleRows(),had=document.activeElement&&document.activeElement.id==='flr-q';
  el.innerHTML=`<div class="biz-head"><input id="flr-q" type="search" placeholder="Find a flight to give it its own rules (e.g. AC101)" value="${esc(flRulesQuery)}" oninput="flRulesQuery=this.value;renderFlightRules()" autocomplete="off" style="min-width:300px"><span class="biz-note">${(AngaData.get().flightRows||[]).filter(flightHasRules).length} flights with their own rules</span></div>
    <div class="cfg-table-wrap" style="max-height:none"><table class="cfg-table al-rules"><tr><th>Flight</th><th>Airline</th>${AL_RULES.map(r=>`<th class="wrap">${esc(r[1])}</th>`).join('')}<th></th></tr>
    ${rows.map(f=>`<tr><td><b>${esc(f.flight)}</b></td><td class="wrap">${esc(f.airline)}</td>${AL_RULES.map(([k])=>`<td><input class="biz-in" id="flr-${esc(f.id)}-${k}" value="${esc(flightRuleValue(f,k))}" placeholder="${esc(airlineOrGeneral(f,k)||'-')}"></td>`).join('')}<td><button class="cfg-link" onclick="saveFlightRules('${esc(f.id)}')">Save</button></td></tr>`).join('')||`<tr><td colspan="${AL_RULES.length+3}">No flight with its own rules. Find a flight above to add some.</td></tr>`}</table></div>`;
  if(had){const q=document.getElementById('flr-q');q.focus();q.setSelectionRange(q.value.length,q.value.length);}
}
function saveFlightRules(id){
  const f=flightRowById(id);if(!f)return;
  const values={};
  for(const [k,lbl,kind] of AL_RULES){
    const v=fval('flr-'+id+'-'+k);
    if(v!==''){
      if(kind==='tsu'&&!AngaRules.parseTsuRule(v)){showToast(lbl+': HH:MM or minutes before the Box Time');return;}
      if(kind!=='tsu'&&!/^-?\d{1,4}$/.test(v)){showToast(lbl+': whole minutes');return;}
    }
    if(v!==flightRuleValue(f,k))values[k]=v;
  }
  if(!Object.keys(values).length){showToast('Nothing changed');return;}
  if(!flRulesExtra.includes(id))flRulesExtra.push(id);
  sheetEdit({tab:AngaData.get().unit,action:'saveRow',match:flightMatch(f),values},f.flight+': rules saved');
}

/* ---------- devices (demo: kept in this browser; a login per device will come later) ---------- */
const DEVICE_PAGES=[['timeline','Ops'],['airline','Airlines'],['production','Production'],['tsu','TSU'],['deadhead','Deadhead'],['week','Week']];
const DEVICES_KEY='oot_devices',DEVICE_KEY='oot_device';
let devSel=null,devDraft=null,devSearch='';
function loadDevices(){try{const v=JSON.parse(localStorage.getItem(DEVICES_KEY)||'[]');return Array.isArray(v)?v:[];}catch(e){return [];}}
function storeDevices(list){try{localStorage.setItem(DEVICES_KEY,JSON.stringify(list));}catch(e){}}
function unitAirlines(){return [...new Set((AngaData.get().flightRows||[]).map(f=>f.airline).filter(Boolean))].sort((a,b)=>a.localeCompare(b));}
function newToken(){return Math.random().toString(36).slice(2,6)+Math.random().toString(36).slice(2,6);}
function defaultAlerts(){return {eta:false,etd:false,seal:true,truck:true};}
function deviceAlert(d,airline,k){const a=(d.alerts||{})[airline];return a&&a[k]!==undefined?!!a[k]:defaultAlerts()[k];}
// This screen's device: ?device=TOKEN (remembered on the screen), ?device=none to forget.
(function(){try{const q=new URLSearchParams(location.search).get('device');if(q!==null){if(q==='none'||q==='')localStorage.removeItem(DEVICE_KEY);else localStorage.setItem(DEVICE_KEY,q);}}catch(e){}})();
function deviceToken(){try{return localStorage.getItem(DEVICE_KEY)||'';}catch(e){return '';}}
function currentDevice(){const t=deviceToken();return t?loadDevices().find(d=>d.token===t)||null:null;}
function useDeviceHere(id){const d=loadDevices().find(x=>x.id===id);if(!d)return;try{localStorage.setItem(DEVICE_KEY,d.token);}catch(e){}applyDevice.done=false;showToast('This screen is now '+(d.name||d.id));fetchGSheet().then(()=>renderDevices());}
function forgetDevice(){try{localStorage.removeItem(DEVICE_KEY);}catch(e){}showToast('This screen has no device now');setTimeout(()=>location.reload(),800);}

function devToggle(el,on){el.classList.toggle('on',on);}
function renderDevices(){
  const el=document.getElementById('cfg-devices');if(!el)return;
  const list=loadDevices(),me=currentDevice();
  if(devSel&&devSel!=='new'&&!list.some(d=>d.id===devSel))devSel=null;
  if(!devSel&&list.length)devSel=(me||list[0]).id;
  const d=devSel==='new'?devDraft:list.find(x=>x.id===devSel)||null;
  el.innerHTML=`<div class="dev-wrap">
    <div class="dev-list">
      <button class="btn-primary dev-new" onclick="newDevice()">+ New device</button>
      ${list.map(x=>`<div class="dev-item${x.id===devSel?' sel':''}" onclick="devSel='${esc(x.id)}';devSearch='';renderDevices()"><div class="dev-name">${esc(x.name||x.id)}${me&&me.id===x.id?' <span class="dev-here">this screen</span>':''}</div><div class="dev-sub">${esc(x.id)} · ${x.pages.length?x.pages.length+' pages':'all pages'} · ${x.airlines.length?x.airlines.length+' airlines':'all airlines'}${x.haul?' · '+(x.haul==='long'?'long haul':'short haul'):''}${x.profile?' · '+(x.profile==='DAYSTOP'?'day stop':'strip & load'):''}</div></div>`).join('')||'<div class="dev-empty">No device yet. A device is one screen of the unit: a kitchen TV, the office computer...</div>'}
      ${me?`<button class="cfg-link" style="margin-top:10px" onclick="forgetDevice()">This screen: forget its device</button>`:''}
    </div>
    <div class="dev-detail">${d?deviceDetail(d,devSel==='new'):'<div class="dev-empty">Create a device to choose its pages, airlines and alerts.</div>'}</div>
  </div>`;
}
function deviceDetail(d,isNew){
  const names=unitAirlines(),q=devSearch.toLowerCase(),shown=names.filter(n=>!q||n.toLowerCase().includes(q));
  const pages=DEVICE_PAGES.map(([v,l])=>`<button class="dev-pill${d.pages.includes(v)?' on':''}" onclick="devPage('${v}')">${esc(l)}</button>`).join('');
  const sel=new Set(d.airlines.map(a=>a.toLowerCase()));
  const alList=`<div class="dev-search"><input placeholder="Search an airline" value="${esc(devSearch)}" oninput="devSearch=this.value;devRefreshList()"><button class="cfg-link" onclick="devAirlines(true)">All</button><button class="cfg-link" onclick="devAirlines(false)">None</button></div>
    <div class="sel-list" id="dev-al-list">${shown.map(n=>`<div class="sel-row${sel.has(n.toLowerCase())?' on':''}" data-n="${esc(n)}" onclick="devAirline(this.dataset.n)"><span class="sel-box"></span>${esc(n)}</div>`).join('')||'<div class="dev-empty">No airline</div>'}</div>
    <div class="dev-hint">${d.airlines.length?d.airlines.length+' selected':'None selected = all airlines are shown'}</div>`;
  const alertAir=d.airlines.length?names.filter(n=>sel.has(n.toLowerCase())):names;
  const goal=(n,k,c,l)=>`<button class="al-tog${deviceAlert(d,n,k)?' on':''}" style="--c:${c}" data-n="${esc(n)}" onclick="devAlert(this.dataset.n,'${k}')">${l}</button>`;
  const alerts=isNew?'':`<div class="dev-sec"><div class="dev-h">Alerts <span class="dev-hint">per airline, <span class="dev-alert-min">${esc(String(d.min||15))}</span> min before</span></div>
    <div class="dev-row"><label class="dev-lbl">Warn before</label><input type="number" class="alert-min-num" min="1" max="240" value="${esc(String(d.min||15))}" onchange="devMin(this.value)"><span class="alert-min-unit">min</span>
      <span class="dev-hint" style="margin-left:14px">All airlines:</span>${ALERT_GOALS.map(([k,l,c])=>`<button class="al-tog" style="--c:${c}" onclick="devAlertAll('${k}',true)">${l} on</button><button class="al-tog off-all" onclick="devAlertAll('${k}',false)">off</button>`).join('')}</div>
    <div class="cfg-table-wrap dev-alerts"><table class="cfg-table"><tr><th>Airline</th>${ALERT_GOALS.map(g=>`<th>${g[1]}</th>`).join('')}</tr>
      ${alertAir.map(n=>`<tr><td>${esc(n)}</td>${['eta','etd','seal','truck'].map(k=>{const g=ALERT_GOALS.find(x=>x[0]===k);return `<td>${goal(n,k,g[2],'●')}</td>`;}).join('')}</tr>`).join('')||'<tr><td colspan="5">No airline</td></tr>'}</table></div></div>`;
  return `<div class="dev-sec dev-ids">
      <label><span class="dev-lbl">Name</span><input id="dv-name" value="${esc(d.name)}" placeholder="Cold kitchen TV" onchange="devField('name',this.value)"></label>
      <label><span class="dev-lbl">ID</span><input id="dv-id" value="${esc(d.id)}" placeholder="TV1"${isNew?'':' readonly'} onchange="devField('id',this.value)"></label>
    </div>
    <div class="dev-sec"><div class="dev-h">Pages shown <span class="dev-hint">none selected = all pages</span></div><div class="dev-pills">${pages}</div></div>
    <div class="dev-sec"><div class="dev-h">Flights shown <span class="dev-hint">filters of this screen</span></div>
      <div class="dev-pills"><span class="dev-lbl">Haul</span>${DEVICE_HAUL.map(([v,l])=>`<button class="dev-pill${(d.haul||'all')===v?' on':''}" onclick="devFilter('haul','${v}')">${esc(l)}</button>`).join('')}</div>
      <div class="dev-pills" style="margin-top:6px"><span class="dev-lbl">Ground</span>${DEVICE_PROFILE.map(([v,l])=>`<button class="dev-pill${(d.profile||'all')===v?' on':''}" onclick="devFilter('profile','${v}')">${esc(l)}</button>`).join('')}</div></div>
    <div class="dev-sec"><div class="dev-h">Airlines shown</div>${alList}</div>
    ${alerts}
    <div class="ff-actions">${isNew?`<button class="btn-primary" onclick="createDevice()">Create the device</button><button class="cfg-link" onclick="devSel=null;devDraft=null;renderDevices()">Cancel</button>`
      :`<button class="cfg-link" onclick="useDeviceHere('${esc(d.id)}')">Use on this screen</button><button class="cfg-link" onclick="duplicateDevice()">Duplicate</button><button class="cfg-link" onclick="testAlert()">Test alert</button><button class="cfg-link dev-del" onclick="deleteDevice(this)">Delete</button>`}</div>`;
}
// Flight filters of a device: short or long haul (flight time, LONG_HAUL_MIN; unknown = short haul), day stop or strip & load.
const DEVICE_HAUL=[['all','All'],['short','Short haul'],['long','Long haul']];
const DEVICE_PROFILE=[['all','All'],['TURN','Strip & load'],['DAYSTOP','Day stop']];
function devFilter(k,v){const d=devCurrent();if(!d)return;d[k]=v==='all'?'':v;devSave(d);}
function deviceKeeps(d,f){
  if(f.demo||f.sandbox)return true;
  if(d.haul&&(haulOf(f)||'short')!==d.haul)return false;
  if(d.profile&&!(f.plan&&f.plan.profile===d.profile))return false;
  return true;
}
function devCurrent(){return devSel==='new'?devDraft:loadDevices().find(x=>x.id===devSel);}
function devSave(d,msg){if(devSel==='new'){devDraft=d;renderDevices();return;}const list=loadDevices().map(x=>x.id===d.id?d:x);storeDevices(list);if(msg)showToast(msg);if(currentDevice()&&currentDevice().id===d.id){applyDevice.done=true;fetchGSheet();}renderDevices();}
function devRefreshList(){const s=document.querySelector('.dev-search input'),pos=s?s.selectionStart:0;renderDevices();const n=document.querySelector('.dev-search input');if(n){n.focus();n.setSelectionRange(pos,pos);}}
// Text fields: saved without redrawing the page (a redraw during the change event would lose the next click).
function devField(k,v){const d=devCurrent();if(!d)return;d[k]=String(v||'').trim();if(devSel==='new'){devDraft=d;return;}storeDevices(loadDevices().map(x=>x.id===d.id?d:x));showToast('Saved');
  const it=document.querySelector('.dev-item.sel .dev-name');if(it&&k==='name')it.firstChild.textContent=d.name||d.id;}
function devPage(p){const d=devCurrent();if(!d)return;d.pages=d.pages.includes(p)?d.pages.filter(x=>x!==p):d.pages.concat(p);devSave(d);}
function devAirline(n){const d=devCurrent();if(!d)return;const has=d.airlines.some(a=>a.toLowerCase()===n.toLowerCase());d.airlines=has?d.airlines.filter(a=>a.toLowerCase()!==n.toLowerCase()):d.airlines.concat(n);devSave(d);}
function devAirlines(all){const d=devCurrent();if(!d)return;d.airlines=all?unitAirlines():[];devSave(d);}
function devAlert(n,k){const d=devCurrent();if(!d)return;d.alerts=d.alerts||{};const a=Object.assign(defaultAlerts(),d.alerts[n]||{});a[k]=!a[k];d.alerts[n]=a;devSave(d);}
function devAlertAll(k,on){const d=devCurrent();if(!d)return;d.alerts=d.alerts||{};unitAirlines().forEach(n=>{d.alerts[n]=Object.assign(defaultAlerts(),d.alerts[n]||{},{[k]:on});});devSave(d,'Alerts updated');}
function devMin(v){const d=devCurrent();if(!d)return;v=Math.round(Number(v));d.min=Number.isFinite(v)&&v>=1?Math.min(240,v):15;storeDevices(loadDevices().map(x=>x.id===d.id?d:x));showToast('Saved');const h=document.querySelector('.dev-alert-min');if(h)h.textContent=d.min;}
function newDevice(){const n=loadDevices().length+1;devDraft={id:'TV'+n,name:'',token:newToken(),pages:[],airlines:[],alerts:{},min:15};devSel='new';devSearch='';renderDevices();}
function createDevice(){
  const d=devDraft;if(!d)return;
  d.id=fval('dv-id')||d.id;d.name=fval('dv-name');
  if(!/^[A-Za-z0-9_-]{1,30}$/.test(d.id)){showToast('ID: letters, digits, - or _');return;}
  const list=loadDevices();if(list.some(x=>x.id.toLowerCase()===d.id.toLowerCase())){showToast('ID already used');return;}
  list.push(d);storeDevices(list);devSel=d.id;devDraft=null;showToast((d.name||d.id)+' created: set its alerts below');renderDevices();
}
function duplicateDevice(){
  const d=devCurrent();if(!d||devSel==='new')return;
  const list=loadDevices();let i=2,id=d.id+'-'+i;while(list.some(x=>x.id===id))id=d.id+'-'+(++i);
  const c=JSON.parse(JSON.stringify(d));c.id=id;c.name=(d.name||d.id)+' (copy)';c.token=newToken();
  list.push(c);storeDevices(list);devSel=c.id;showToast('Duplicated as '+c.id);renderDevices();
}
function deleteDevice(btn){const d=devCurrent();if(!d||!armed(btn))return;storeDevices(loadDevices().filter(x=>x.id!==d.id));devSel=null;showToast(d.id+' deleted');renderDevices();}
function copyDeviceLink(){const d=devCurrent();if(!d)return;copyText(location.origin+location.pathname+'?device='+encodeURIComponent(d.token));}
function copyText(t){(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(()=>showToast('Link copied')).catch(()=>showToast(t));}
// Alerts of this screen's device: per airline, per goal. false when the device does not want it.
function deviceAlertWanted(ev){
  const d=currentDevice();if(!d)return null;
  if(!ev.type||!['eta','etd','seal','truck'].includes(ev.type))return true;
  return deviceAlert(d,ev.airline,ev.type);
}
// Called after each Sheet read (applyDataState): pages, airlines shown and alert lead time of this screen.
function applyDevice(){
  const d=currentDevice();
  document.querySelectorAll('.ndrop-item[data-view]').forEach(el=>{el.style.display=d&&d.pages.length&&el.dataset.view!=='config'&&!d.pages.includes(el.dataset.view)?'none':'';});
  const badge=document.getElementById('device-badge');if(badge){badge.textContent=d?d.name||d.id:'';badge.style.display=d?'':'none';}
  if(!d)return;
  if(d.airlines.length){const want=new Set(d.airlines.map(a=>a.toLowerCase()));flights=flights.filter(f=>f.demo||f.sandbox||want.has(String(f.airline).toLowerCase()));}
  if(d.haul||d.profile)flights=flights.filter(f=>deviceKeeps(d,f));
  if(d.min)alertSettings.min=Math.min(240,Math.max(1,d.min));
  if(d.pages.length&&!applyDevice.done){
    applyDevice.done=true;
    const cur=(document.querySelector('.view.active')||{}).id||'';
    const curPage=cur==='production-view'?prodMode==='box'?'production':prodMode:cur.replace('-view','');
    if(curPage!=='config'&&!d.pages.includes(curPage)){const p=d.pages[0];if(p==='tsu'||p==='deadhead')showProd(p);else if(p==='production')showProd('box');else switchView(p);}
  }
}

/* ---------- Excel: export of the current flights (plain column names), import of the same file ---------- */
// [code, column title in the file]. Columns marked (info) are exported for reading and ignored on import.
const XL_COLS=[
  ['REF','Row ref (do not change)'],['FLIGHT','Flight number'],['AIRLINE','Airline'],['DAYS','Days (1 = Monday ... 7 = Sunday, or daily)'],
  ['ETA','Arrival time (ETA)'],['ETD','Departure time (ETD)'],['SEALING','Sealing time'],['TRUCK','Truck departure time'],['TRUCKS','Truck allocation (1 to 4, empty = by aircraft type)'],['TRUCK_GROUP','Shared truck code (flights with the same code share one truck)'],
  ['FLIGHT_IN','Inbound flight number'],['RULE_PROFILE','Ground profile (TURN = strip & load, DAYSTOP = day stop, empty = automatic)'],['DURATION_MIN','Flight time (minutes)'],
  ['DEADHEAD','Deadhead positions'],['ACTIVE','Active (yes / no / cancelled)'],['NOTES','Notes'],
  ['I_ETA','Arrival from the API (info)'],['I_ETD','Departure from the API (info)'],['I_SEAL','Sealing by the rule (info)'],['I_TRUCK','Truck by the rule (info)'],
];
const XL_ALIASES={FLIGHT:['FLIGHT','FLIGHT_NO','FLIGHT_NUMBER','VOL'],AIRLINE:['AIRLINE','COMPAGNIE'],DAYS:['DAYS','JOURS'],ETA:['ETA','STA'],ETD:['ETD','STD'],
  SEALING:['SEALING','SEAL'],TRUCK:['TRUCK','TRUCK_DEP','TRUCK_DEPARTURE'],TRUCKS:['TRUCKS','TRUCK_ALLOCATION','TRUCKS_ALLOCATION','NB_TRUCKS'],TRUCK_GROUP:['TRUCK_GROUP','SHARED_TRUCK','TRUCK_PAIR'],FLIGHT_IN:['FLIGHT_IN'],RULE_PROFILE:['RULE_PROFILE','PROFILE'],
  DURATION_MIN:['DURATION_MIN'],DEADHEAD:['DEADHEAD','DEADHEAD_POSITIONS'],ACTIVE:['ACTIVE'],NOTES:['NOTES'],REF:['REF']};
function xlCode(h){
  const t=String(h||'').trim();
  const c=XL_COLS.find(x=>x[1].toLowerCase()===t.toLowerCase());if(c)return c[0];
  const k=t.toUpperCase().replace(/[\s/.-]+/g,'_').replace(/^_|_$/g,'');
  return Object.keys(XL_ALIASES).find(x=>XL_ALIASES[x].includes(k))||'';
}
function xlSame(k,a,b){
  a=String(a===undefined||a===null?'':a).trim();b=String(b===undefined||b===null?'':b).trim();
  if(a===b)return true;
  if(['ETA','ETD','SEALING','TRUCK'].includes(k))return AngaRules.t2m(a)!==null&&AngaRules.t2m(a)===AngaRules.t2m(b);
  if(k==='ACTIVE')return activeIn(a)===activeIn(b);
  if(k==='FLIGHT'||k==='FLIGHT_IN')return AngaRules.sameFlight(a,b);
  return a.toUpperCase()===b.toUpperCase()&&(k==='RULE_PROFILE'||k==='DAYS');
}
function rowRef(f){const o=f.raw||{};return o.SI?'SI '+o.SI:o.FLIGHT+(o.DAYS?' / '+o.DAYS:'');}
function refMatch(ref){
  const r=String(ref||'').trim();if(!r)return null;
  const f=(AngaData.get().flightRows||[]).find(x=>rowRef(x)===r);
  return f||null;
}
let importPlan=null;
function loadXlsx(){
  if(window.XLSX)return Promise.resolve(window.XLSX);
  return new Promise((ok,ko)=>{const s=document.createElement('script');s.src='js/vendor/xlsx.full.min.js';s.onload=()=>ok(window.XLSX);s.onerror=()=>ko(new Error('Excel reader not loaded'));document.head.appendChild(s);});
}
function importTime(v){
  if(v===''||v===null||v===undefined)return '';
  if(typeof v==='number'){const m=Math.round((v%1)*1440)%1440;return AngaRules.m2t(m);}
  let s=String(v).trim(),pm=/PM$/i.test(s),am=/AM$/i.test(s);s=s.replace(/\s*[AP]M$/i,'');
  let m=AngaRules.t2m(s);if(m===null&&/^\d{3,4}$/.test(s))m=AngaRules.t2m(s.padStart(4,'0').replace(/(\d\d)(\d\d)/,'$1:$2'));
  if(m===null)return null;if(pm&&m<720)m+=720;if(am&&m>=720)m-=720;return AngaRules.m2t(m);
}
function activeIn(v){const s=String(v||'').trim().toLowerCase();return !s||s==='yes'||s==='oui'?'':s.startsWith('cancel')||s.startsWith('annul')?'CANCELLED':s==='no'||s==='non'?'NO':String(v).trim().toUpperCase();}
function activeOut(v){const s=String(v||'').trim().toUpperCase();return !s?'yes':s==='NO'||s==='FALSE'||s==='0'?'no':s.startsWith('CANCEL')?'cancelled':s.toLowerCase();}
async function exportExcel(){
  try{
    const X=await loadXlsx(),wb=X.utils.book_new(),st=AngaData.get();
    const data=(st.flightRows||[]).map(f=>{
      const o=f.raw||{},extra={REF:rowRef(f),ACTIVE:activeOut(o.ACTIVE),I_ETA:f.src.eta==='auto'?f.eta:'',I_ETD:f.src.etd==='auto'?f.etd:'',
        I_SEAL:f.src.sealing==='rule'?f.sealing:'',I_TRUCK:f.src.truck==='rule'?f.truck:''};
      return XL_COLS.map(([k])=>k in extra?extra[k]:String(o[k]||''));
    });
    const ws=X.utils.aoa_to_sheet([XL_COLS.map(c=>c[1])].concat(data));
    ws['!cols']=XL_COLS.map(c=>({wch:Math.max(12,Math.min(30,c[1].length))}));
    X.utils.book_append_sheet(wb,ws,'Flights');
    X.utils.book_append_sheet(wb,X.utils.aoa_to_sheet([['How to use'],
      ['Change, add or delete lines in the Flights sheet, then import the file in Settings > Flights > Import Excel.'],
      ['A line with a Row ref updates that flight. A line without Row ref is a new flight. Do not change the Row ref.'],
      ['Times HH:MM. Days: 1 to 7 (1 = Monday) or daily. Empty arrival / departure: filled by the API. Empty sealing / truck: computed by the rules.'],
      ['Columns marked (info) are for reading only: they are not imported.'],
      ['To stop a flight, write no in Active (deleting the line does not delete the flight).']]),'How to use');
    X.writeFile(wb,'OpsOnTime_flights_'+unitName(st.unit).replace(/[^A-Za-z0-9]+/g,'_')+'_'+new Date().toISOString().slice(0,10)+'.xlsx');
  }catch(e){showToast('Export failed: '+(e.message||e));}
}
async function importExcel(input){
  const file=input.files[0];input.value='';if(!file)return;
  const box=document.getElementById('cfg-import');box.style.display='';box.innerHTML='Reading '+esc(file.name)+'…';
  try{
    const X=await loadXlsx(),wb=X.read(await file.arrayBuffer(),{type:'array'});
    const sn=wb.SheetNames.find(n=>/^(flights|vols)$/i.test(n.trim()))||wb.SheetNames[0];
    const rows=X.utils.sheet_to_json(wb.Sheets[sn],{header:1,raw:true,defval:''});
    const hi=rows.findIndex(r=>r.some(c=>xlCode(c)==='FLIGHT'));
    if(hi<0)throw new Error('No "Flight number" column in sheet "'+sn+'"');
    const head=rows[hi].map(xlCode);
    const st=AngaData.get(),plan=[],errors=[],fields=XL_COLS.map(c=>c[0]).filter(k=>k!=='REF'&&!/^I_/.test(k));
    rows.slice(hi+1).forEach((r,i)=>{
      const line=hi+2+i,v={};head.forEach((k,j)=>{if(k&&r[j]!==undefined)v[k]=r[j];});
      if(!fields.some(k=>String(v[k]===undefined?'':v[k]).trim()!==''))return;
      if(!v.FLIGHT||!AngaRules.normFlight(v.FLIGHT)){errors.push('Line '+line+': flight number "'+(v.FLIGHT||'')+'" not understood');return;}
      v.FLIGHT=String(v.FLIGHT).trim().toUpperCase();
      for(const k of ['ETA','ETD','SEALING','TRUCK'])if(v[k]!==undefined){const t=importTime(v[k]);if(t===null){errors.push('Line '+line+' '+v.FLIGHT+': time "'+v[k]+'" not understood');return;}v[k]=t;}
      if(v.DAYS!==undefined){v.DAYS=String(v.DAYS).replace(/\s/g,'');if(v.DAYS&&!/^(daily|[0-7]+)$/i.test(v.DAYS)){errors.push('Line '+line+' '+v.FLIGHT+': days "'+v.DAYS+'" not understood');return;}}
      if(v.ACTIVE!==undefined)v.ACTIVE=activeIn(v.ACTIVE);
      if(v.TRUCK_GROUP!==undefined)v.TRUCK_GROUP=String(v.TRUCK_GROUP).toUpperCase().replace(/\s+/g,'');
      if(v.TRUCKS!==undefined){v.TRUCKS=String(v.TRUCKS).trim();if(v.TRUCKS&&!/^[1-4]$/.test(v.TRUCKS)){errors.push('Line '+line+' '+v.FLIGHT+': truck allocation "'+v.TRUCKS+'" (1 to 4)');return;}}
      if(v.RULE_PROFILE!==undefined){v.RULE_PROFILE=String(v.RULE_PROFILE).trim().toUpperCase();if(v.RULE_PROFILE&&!['TURN','DAYSTOP'].includes(v.RULE_PROFILE)){errors.push('Line '+line+' '+v.FLIGHT+': profile "'+v.RULE_PROFILE+'"');return;}}
      let old=null;
      if(String(v.REF||'').trim()){old=refMatch(v.REF);if(!old){errors.push('Line '+line+' '+v.FLIGHT+': row ref "'+v.REF+'" not found (export again)');return;}}
      const values={};fields.forEach(k=>{if(v[k]!==undefined){const x=String(v[k]).trim();if(old?!xlSame(k,(old.raw||{})[k],x):x!=='')values[k]=x;}});
      if(old&&!Object.keys(values).length)return; // unchanged
      plan.push({line,flight:v.FLIGHT,values,match:old?flightMatch(old):null,old});
    });
    importPlan={plan,file:file.name};
    const upd=plan.filter(p=>p.old).length;
    const chg=p=>Object.entries(p.values).map(([k,x])=>{const lbl=(XL_COLS.find(c=>c[0]===k)||[k,k])[1].replace(/ \(.*\)$/,'');return p.old?lbl+': '+((p.old.raw||{})[k]||'empty')+' → '+(x||'empty'):lbl+': '+x;}).join(' · ');
    box.innerHTML=`<div class="ff-title">Import ${esc(file.name)} → ${esc(unitName(st.unit))}</div>
      <div><b>${plan.length-upd} new</b> · <b>${upd} changed</b>${errors.length?' · <span class="hl-error">'+errors.length+' lines with an error (not imported)</span>':''}${!plan.length&&!errors.length?' · nothing changed':''}</div>
      ${errors.length?`<div class="imp-err">${errors.slice(0,30).map(esc).join('<br>')}</div>`:''}
      ${plan.length?`<div class="cfg-table-wrap" style="max-height:260px;margin-top:8px"><table class="cfg-table"><tr><th>Line</th><th></th><th>Flight</th><th>Changes</th></tr>${plan.map(p=>`<tr><td>${p.line}</td><td>${p.old?'change':'<b>new</b>'}</td><td>${esc(p.flight)}</td><td class="wrap">${esc(chg(p))}</td></tr>`).join('')}</table></div>`:''}
      <div class="ff-actions"><button class="btn-primary" onclick="applyImport()"${plan.length?'':' disabled'}>Apply to the Sheet</button><button class="cfg-link" onclick="importPlan=null;document.getElementById('cfg-import').style.display='none'">Cancel</button></div>`;
  }catch(e){box.innerHTML='<span class="hl-error">Import failed: '+esc(e.message||e)+'</span>';}
}
async function applyImport(){
  if(!importPlan||!importPlan.plan.length)return;
  const st=AngaData.get(),p=importPlan;
  const ok=await sheetEdit({tab:st.unit,action:'saveRows',rows:p.plan.map(x=>({match:x.match,values:x.values}))},p.plan.length+' flights imported in '+unitName(st.unit));
  if(ok){importPlan=null;document.getElementById('cfg-import').style.display='none';}
}

/* ---------- Get data: read the airport board now (API ADB, manual only, costs credits) ---------- */
let _getDataBusy=false;
function getDataBox(html){const b=document.getElementById('cfg-getdata');if(!b)return;b.style.display=html?'':'none';b.innerHTML=html||'';}
function getDataUsage(){
  const st=AngaData.get(),u=st.apiUsage||{},per=AngaData.setting('ADB_UNITS_PER_CALL','2');
  const used=u.MONTH?esc(u.UNITS_USED||0)+' / '+esc(u.MONTHLY_UNITS||'?')+' units used this month':'No read counted this month yet';
  return `${used} · ${esc(per)} units per read (one read per active airport)<br>Last read: ${esc(u.LAST_CALL_AT||'never')}${u.LAST_RESULT?' · '+esc(u.LAST_RESULT):''}`;
}
function openGetData(){
  if(_getDataBusy)return;
  document.getElementById('cfg-import').style.display='none';
  getDataBox(`<div class="ff-title">Get data now (API ADB)</div>
    <p class="sys-help">Reads the airport board now and updates today's flight times in the Sheet. Each read uses API credits: only when needed.</p>
    <p class="sys-help">${getDataUsage()}</p>
    <div class="ff-actions"><button class="btn-primary" onclick="runGetData()">Get data now</button><button class="cfg-link" onclick="getDataBox('')">Cancel</button></div>`);
}
async function runGetData(){
  if(_getDataBusy)return;
  _getDataBusy=true;const btn=document.getElementById('adb-get-btn');if(btn)btn.disabled=true;
  getDataBox(`<div class="ff-title">Get data now (API ADB)</div><div class="gd-res">Reading the airport board… (up to one minute)</div>`);
  let out;
  try{out=await AngaData.edit({key:editKey(),action:'adbRead'});}
  finally{_getDataBusy=false;if(btn)btn.disabled=false;}
  if(out&&out.ok){
    try{await fetchGSheet();renderConfig();renderUnitPanels();}catch(e){}
    getDataBox(`<div class="ff-title">Get data now (API ADB)</div><div class="gd-res ok">Done. ${esc(out.result||'')}</div>
      <div class="ff-actions"><button class="cfg-link" onclick="getDataBox('')">Close</button></div>`);
    showToast('Data read: '+(out.result||'done'));
    return;
  }
  const err=(out&&out.error)||'error',cls=out&&(out.busy||out.wait)?'busy':'err';
  const why=out&&out.error==='Unknown action'?'The relay does not know Get data yet: paste the new relay version (Apps Script, new deployment version).':err;
  getDataBox(`<div class="ff-title">Get data now (API ADB)</div><div class="gd-res ${cls}">${out&&out.busy?'':'Not read. '}${esc(why)}</div>
    <div class="ff-actions"><button class="cfg-link" onclick="getDataBox('')">Close</button></div>`);
  if(/password|EDIT_KEY/i.test(err)){settingsTab='system';setSettingsTab('system');}
}

// Site shown on every screen: ACTIVE_UNITS in the RULES tab. All screens follow it at their next refresh.
async function chooseUnit(u){
  const cur=AngaData.get().unit;if(!u||u===cur)return;
  const ok=await sheetEdit({tab:'RULES',action:'setKv',name:'ACTIVE_UNITS',value:u},'Site: '+unitName(u)+' · every screen switches');
  if(!ok){const s=document.getElementById('cfg-unit-sel');if(s)s.value=cur;}
}

/* ---------- flights shown or hidden (Sheet column ACTIVE: empty = shown, NO = hidden) ---------- */
// Ticks are kept here until Save, then written in one relay call. A cancelled flight stays cancelled.
let flightQuery='',flightShowPending={};
function flightActiveRaw(f){return String((f.raw||{}).ACTIVE||'').trim().toUpperCase();}
function flightShownInSheet(f){return !['NO','FALSE','0'].includes(flightActiveRaw(f));}
function flightShown(f){return Object.prototype.hasOwnProperty.call(flightShowPending,f.id)?flightShowPending[f.id]:flightShownInSheet(f);}
function flightSearchKey(s){return String(s||'').toUpperCase().replace(/[\s-]+/g,'');}
function flightMatchesQuery(f){
  const q=flightSearchKey(flightQuery);if(!q)return true;
  const n=AngaRules.normFlight(flightQuery),hay=[f.flight,f.flightIn,f.airline,(f.raw||{}).FLIGHT].map(flightSearchKey);
  if(hay.some(h=>h.includes(q)))return true;
  return !!(n&&[f.flight,f.flightIn].some(x=>x&&AngaRules.sameFlight(x,flightQuery)));
}
function visibleFlightRows(){return (AngaData.get().flightRows||[]).filter(flightMatchesQuery);}
function flightPendingCount(){return Object.keys(flightShowPending).length;}
function renderFlightVisibility(){
  const el=document.getElementById('cfg-fvis');if(!el)return;
  for(const id of Object.keys(flightShowPending)){const f=flightRowById(id);if(!f||flightShowPending[id]===flightShownInSheet(f))delete flightShowPending[id];}
  const all=AngaData.get().flightRows||[],rows=visibleFlightRows(),on=rows.filter(flightShown).length,n=flightPendingCount();
  const shownAll=all.filter(flightShown).length;
  el.innerHTML=`<label class="fvis-all"><input type="checkbox" id="fvis-all" onchange="toggleAllFlights(this.checked)"${rows.length&&on===rows.length?' checked':''}${rows.length?'':' disabled'}> All${flightQuery?' (found)':''}</label>
    <span class="biz-note">${shownAll} of ${all.length} flights shown on screens${flightQuery?' · '+rows.length+' found':''}</span>
    ${n?`<button class="btn-primary" onclick="saveFlightVisibility()">Save (${n} change${n>1?'s':''})</button><button class="cfg-link" onclick="flightShowPending={};renderUnitPanels()">Cancel</button>`:''}`;
  const cb=document.getElementById('fvis-all');if(cb)cb.indeterminate=on>0&&on<rows.length;
}
function setFlightQuery(v){flightQuery=String(v||'');renderUnitPanels();}
function setFlightShown(f,on){if(on===flightShownInSheet(f))delete flightShowPending[f.id];else flightShowPending[f.id]=on;}
function toggleFlightShown(id,on){const f=flightRowById(id);if(!f)return;setFlightShown(f,on);renderUnitPanels();}
function toggleAllFlights(on){visibleFlightRows().forEach(f=>setFlightShown(f,on));renderUnitPanels();}
// Same row in the Sheet as the relay's findRow: every match field equal (flight numbers compared normalised).
function flightMatchUnique(f){
  const m=flightMatch(f),keys=Object.keys(m),same=(a,b)=>{const x=String(a||'').trim().toUpperCase(),y=String(b||'').trim().toUpperCase();return x===y||!!(AngaRules.normFlight(x)&&AngaRules.sameFlight(x,y));};
  return (AngaData.get().flightRows||[]).filter(g=>keys.every(k=>same((g.raw||{})[k],m[k]))).length===1;
}
async function saveFlightVisibility(){
  const st=AngaData.get(),ids=Object.keys(flightShowPending),items=ids.map(id=>[flightRowById(id),flightShowPending[id]]).filter(x=>x[0]);
  if(!items.length){flightShowPending={};renderUnitPanels();return;}
  const value=(f,on)=>on?(flightActiveRaw(f).startsWith('CANCEL')?flightActiveRaw(f):''):'NO';
  // Rows the relay can find without doubt go in one call; the others one by one (the relay refuses an unclear match).
  const sure=items.filter(([f])=>flightMatchUnique(f)),unsure=items.filter(([f])=>!flightMatchUnique(f));
  const label=items.length===1?items[0][0].flight+(items[0][1]?' shown':' hidden'):items.length+' flights updated';
  let ok=true;
  if(sure.length)ok=await sheetEdit({tab:st.unit,action:'saveRows',rows:sure.map(([f,on])=>({match:flightMatch(f),values:{ACTIVE:value(f,on)}}))},label);
  for(const [f,on] of unsure){if(!ok)break;ok=await sheetEdit({tab:st.unit,action:'saveRow',match:flightMatch(f),values:{ACTIVE:value(f,on)}},label);}
  if(ok){flightShowPending={};renderUnitPanels();}
}

/* ---------- edits kept on this screen (SHEET_WRITE off) ---------- */
function renderEditMode(){
  const el=document.getElementById('cfg-edit-mode');if(!el)return;
  const local=!AngaData.writeSheet,n=local?AngaData.localEditCount():0;
  document.querySelectorAll('.sheet-write-only').forEach(x=>x.style.display=local?'none':'');
  el.innerHTML=local?`<p class="sys-help">Changes made in Settings are kept in this browser only: they apply to this screen and are not written to the Sheet. ${n?n+' change'+(n>1?'s':'')+' kept on this screen.':'No change kept on this screen.'}</p>
    ${n?'<div class="biz-head"><button class="cfg-link" onclick="clearLocalEdits(this)">Undo all changes made on this screen</button></div>':''}`
    :'<p class="sys-help">Changes made in Settings are written to the Sheet through the relay. They need the edit password set in the relay.</p>';
}
async function clearLocalEdits(btn){if(!armed(btn))return;AngaData.clearLocalEdits();showToast('Changes made on this screen undone');await fetchGSheet();renderConfig();renderUnitPanels();}
