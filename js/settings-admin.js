/*
 * Ops On Time Settings: editing the Sheet from the app (business rules, flights, airlines, devices, Excel import)
 * and the per-screen Device profile (?device=TOKEN).
 * Every edit goes through the relay (AngaData.edit, password = EDIT_KEY script property), then the Sheet is read again.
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
    showToast(okMsg||'Saved in the Sheet');
    await fetchGSheet();
    renderConfig();renderUnitPanels();
    return true;
  }finally{_editBusy=false;document.body.classList.remove('saving');}
}
// Two-click confirmation for destructive buttons (no browser dialog).
function armed(btn){if(btn.dataset.armed==='1')return true;btn.dataset.armed='1';const t=btn.textContent;btn.textContent='Confirm?';btn.classList.add('armed');setTimeout(()=>{btn.dataset.armed='';btn.textContent=t;btn.classList.remove('armed');},3000);return false;}
function fval(id){const el=document.getElementById(id);return el?String(el.value||'').trim():'';}

/* ---------- business rules (no API / system key) ---------- */
const BIZ_GROUPS=[
  ['Truck departure',['TURN_TRUCK_OFFSET_MIN','DAYSTOP_TRUCK_OFFSET_MIN','DAY_STOP_MIN_GROUND','TRUCK_EXCEPTIONS']],
  ['Sealing',['SEAL_TO_TRUCK_MIN','SEAL_TO_TRUCK_WIDE_MIN','LONG_HAUL_MIN','WIDEBODY_AIRLINES','WIDEBODY_TYPES','SEAL_EXCEPTIONS']],
  ['Box Time',['BOX_THRESHOLD_ETD','BOX_D_OFFSET_MIN','BOX_D1_OFFSET_MIN','BOX_D1_CAP','BOX_D1_LATE_SLOT']],
  ['TSU and Deadhead',['TSU_END']],
  ['Live changes and alerts',['RECALC_THRESHOLD_MIN','TIGHT_SLOT_MIN','DAYSTOP_MARGIN_MIN','ALERT_DEFAULT_MIN']],
  ['Data checks',['HEALTH_GAP_MIN']],
];
const BIZ_EXTRA={ALERT_DEFAULT_MIN:['15','Default alert lead time on a new screen, minutes']};
const BIZ_TIME=['BOX_THRESHOLD_ETD','BOX_D1_CAP','BOX_D1_LATE_SLOT'];
let rulesTarget=null;
function bizDef(k){const d=AngaRules.RULE_DEFS.find(r=>r[0]===k);return d?[d[1],d[2]]:BIZ_EXTRA[k]||['',''];}
function bizCheck(k,v){
  if(v==='')return '';
  if(BIZ_TIME.includes(k))return AngaRules.t2m(v)===null?'Use HH:MM':'';
  if(k==='TSU_END')return AngaRules.parseTsuRule(v)?'':'Use HH:MM or minutes before the Box Time';
  if(/_EXCEPTIONS$/.test(k))return v.split('|').every(p=>/^[A-Z0-9]{2,3}\d{1,5}[A-Z]?:/i.test(p.trim()))?'':'Use FLIGHT:value separated by |';
  if(/^WIDEBODY_/.test(k))return '';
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
    const wide=/_EXCEPTIONS$|^WIDEBODY_TYPES$/.test(k);
    return `<tr><td><b>${esc(k)}</b><div class="biz-desc">${esc(desc)}</div></td>
      <td class="biz-eff">${esc(eff===''?'(off)':eff)}<div class="biz-from">${esc(from)}</div></td>
      <td><input class="biz-in${wide?' wide':''}" id="biz-${k}" value="${esc(mine)}" placeholder="${esc(rulesTarget===unitTab?(inAll?G[k]:dflt)||'empty':dflt||'empty')}" onkeydown="if(event.key==='Enter')saveBizRule('${k}')"></td>
      <td><button class="cfg-link" onclick="saveBizRule('${k}')">Save</button></td></tr>`;
  };
  el.innerHTML=`<div class="biz-head">Save for <select id="biz-target" onchange="rulesTarget=this.value;renderBusinessRules()">
      <option value="${esc(unitTab)}"${rulesTarget===unitTab?' selected':''}>this unit only (${esc(unitTab)})</option>
      <option value="RULES"${rulesTarget==='RULES'?' selected':''}>all units (RULES)</option></select>
      <span class="biz-note">A unit value wins over RULES. Empty box + Save = back to the next level. API and system settings are not here.</span></div>
    ${BIZ_GROUPS.map(([g,keys])=>`<h3 class="biz-group">${esc(g)}</h3><div class="cfg-table-wrap" style="max-height:none"><table class="cfg-table biz-table"><tr><th>Rule</th><th>In use</th><th>New value</th><th></th></tr>${keys.map(row).join('')}</table></div>`).join('')}`;
}
function saveBizRule(k){
  const v=fval('biz-'+k).replace(/\s*\|\s*/g,'|'),err=bizCheck(k,v);
  if(err){showToast(k+': '+err);return;}
  sheetEdit({tab:rulesTarget,action:'setKv',name:k,value:v},k+' saved in '+rulesTarget);
}

/* ---------- flights ---------- */
const FLIGHT_FIELDS=[
  ['FLIGHT','Flight','ZZ101'],['AIRLINE','Airline',''],['DAYS','Days','1234567 or daily'],['ETA','ETA','HH:MM'],['ETD','ETD','HH:MM'],
  ['SEALING','Sealing','HH:MM'],['TRUCK','Truck Dep','HH:MM'],['FLIGHT_IN','Inbound flight',''],['RULE_PROFILE','Profile',''],
  ['DURATION_MIN','Flight time (min)','long / short haul'],['DEADHEAD','Deadhead positions','G1, G4'],['ACTIVE','Active',''],['NOTES','Notes',''],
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
  if(k==='RULE_PROFILE'&&f.plan)return 'Auto: '+f.plan.profile;
  return '';
}
function openFlightForm(id){
  flightEditing=id||'new';
  const f=id?flightRowById(id):null,o=f?f.raw:{},box=document.getElementById('cfg-flight-form');if(!box)return;
  const names=(AngaData.get().airlines||[]).map(a=>a.name).sort();
  const input=([k,l,ph])=>{
    const v=o[k]||'',hint=flightHint(f,k);
    let ctl;
    if(k==='RULE_PROFILE')ctl=`<select id="ff-${k}"><option value="">Auto${f&&f.plan?' ('+esc(f.plan.profile)+')':''}</option>${['TURN','DAYSTOP'].map(p=>`<option${String(v).toUpperCase()===p?' selected':''}>${p}</option>`).join('')}</select>`;
    else if(k==='ACTIVE')ctl=`<select id="ff-${k}">${[['','Yes'],['NO','No'],['CANCELLED','Cancelled']].map(([x,t])=>`<option value="${x}"${String(v).toUpperCase()===x||(x===''&&!['NO','CANCELLED'].includes(String(v).toUpperCase()))?' selected':''}>${t}</option>`).join('')}</select>`;
    else ctl=`<input id="ff-${k}" value="${esc(v)}" placeholder="${esc(hint||ph)}"${k==='AIRLINE'?' list="ff-airlines"':''}>`;
    return `<label><span>${esc(l)}</span>${ctl}${hint?`<em class="${/^From API/.test(hint)?'src-a':'src-r'}">${esc(hint)}</em>`:''}</label>`;
  };
  box.innerHTML=`<div class="ff-title">${f?'Edit '+esc(f.flight)+(f.si?' (SI '+esc(f.si)+')':''):'New flight'} <span class="biz-note">Empty time = filled by the API (AeroDataBox) or the rule</span></div>
    <datalist id="ff-airlines">${names.map(n=>`<option value="${esc(n)}">`).join('')}</datalist>
    <div class="ff-grid">${FLIGHT_FIELDS.map(input).join('')}</div>
    <div class="ff-actions"><button class="btn-primary" onclick="saveFlightForm()">Save</button><button class="cfg-link" onclick="closeFlightForm()">Cancel</button></div>`;
  box.style.display='';box.scrollIntoView({block:'nearest'});
}
function closeFlightForm(){flightEditing=null;const b=document.getElementById('cfg-flight-form');if(b){b.style.display='none';b.innerHTML='';}}
function saveFlightForm(){
  const f=flightEditing&&flightEditing!=='new'?flightRowById(flightEditing):null,o=f?f.raw:{},values={};
  for(const [k] of FLIGHT_FIELDS){
    let v=fval('ff-'+k);
    if(['ETA','ETD','SEALING','TRUCK'].includes(k)&&v){const m=AngaRules.t2m(v);if(m===null){showToast(k+': use HH:MM');return;}v=AngaRules.m2t(m);}
    if(k==='DAYS'&&v&&!/^(daily|[0-7]+)$/i.test(v.replace(/\s/g,''))){showToast('Days: 1 to 7, daily or 0');return;}
    if(k==='DURATION_MIN'&&v&&!/^\d{1,4}$/.test(v)){showToast('Flight time: whole minutes');return;}
    if(String(o[k]||'')!==v&&(f||v))values[k]=v;
  }
  if(!f&&!values.FLIGHT){showToast('Flight number needed');return;}
  if((values.FLIGHT||o.FLIGHT)&&!AngaRules.normFlight(values.FLIGHT||o.FLIGHT)){showToast('Flight number not understood');return;}
  if(!Object.keys(values).length){closeFlightForm();return;}
  const st=AngaData.get();
  sheetEdit({tab:st.unit,action:'saveRow',match:f?flightMatch(f):null,values},(f?f.flight+' saved':values.FLIGHT+' added')+' in '+st.unit).then(ok=>{if(ok)closeFlightForm();});
}
function deleteFlight(id,btn){
  const f=flightRowById(id);if(!f||!armed(btn))return;
  const st=AngaData.get();
  sheetEdit({tab:st.unit,action:'deleteRow',match:flightMatch(f)},f.flight+' deleted from '+st.unit);
}

/* ---------- airlines ---------- */
let airlinesAll=false,airlineEditing=null;
const AIRLINE_FIELDS=[['NAME','Name'],['IATA','IATA'],['ICAO','ICAO'],['CALLSIGN','Callsign'],['COLOR','Colour'],['DEFAULT_PROFILE','Default profile'],['TSU_END','TSU end (HH:MM or min before Box)']];
function renderAirlinesAdmin(){
  const el=document.getElementById('cfg-airlines');if(!el)return;
  const st=AngaData.get(),used=new Map();(st.flightRows||[]).forEach(f=>used.set(f.airline,(used.get(f.airline)||0)+1));
  const all=(st.airlines||[]).slice().sort((a,b)=>String(a.name).localeCompare(String(b.name)));
  const list=airlinesAll?all:all.filter(a=>used.has(a.name));
  const airport=AngaData.setting('AIRPORT_IATA','')||AngaData.setting('AIRPORT_ICAO','')||st.unit;
  el.innerHTML=`<div class="biz-head"><span class="biz-note">${airlinesAll?'All airlines of the Airlines tab':'Airlines flying at '+esc(airport)+' (with a flight in '+esc(st.unit)+')'} · ${list.length}</span>
      <button class="cfg-link" onclick="airlinesAll=!airlinesAll;renderAirlinesAdmin()">${airlinesAll?'Only this airport':'Show all'}</button>
      <button class="cfg-link" onclick="openAirlineForm('')">+ Add airline</button></div>
    <div id="cfg-airline-form" class="ff-box" style="display:none"></div>
    <div class="cfg-table-wrap" style="max-height:420px"><table class="cfg-table"><tr><th></th><th>Airline</th><th>IATA</th><th>ICAO</th><th>Default profile</th><th>TSU end</th><th>Flights</th><th></th></tr>${list.map(a=>`<tr><td><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${esc(a.color||'#888')}"></span></td><td>${esc(a.name)}</td><td>${esc(a.iata||'')}</td><td>${esc(a.icao||'')}</td><td>${esc(a.defaultProfile||'')}</td><td>${esc(a.tsuEnd||'')}</td><td>${used.get(a.name)||''}</td><td><button class="cfg-link" onclick="openAirlineForm('${esc(a.id)}')">Edit</button></td></tr>`).join('')||'<tr><td colspan="8">No airline</td></tr>'}</table></div>`;
}
function openAirlineForm(id){
  const st=AngaData.get(),a=id?(st.airlines||[]).find(x=>x.id===id):null;airlineEditing=a?a.name:'';
  const v={NAME:a?a.name:'',IATA:a?a.iata:'',ICAO:a?a.icao:'',CALLSIGN:a?a.callsign:'',COLOR:a?a.color:'',DEFAULT_PROFILE:a?a.defaultProfile:'',TSU_END:a?a.tsuEnd:''};
  const box=document.getElementById('cfg-airline-form');
  box.innerHTML=`<div class="ff-title">${a?'Edit '+esc(a.name):'New airline'}</div><div class="ff-grid">${AIRLINE_FIELDS.map(([k,l])=>`<label><span>${esc(l)}</span>${k==='DEFAULT_PROFILE'?`<select id="af-${k}"><option value="">-</option>${['TURN','DAYSTOP'].map(p=>`<option${v[k]===p?' selected':''}>${p}</option>`).join('')}</select>`:`<input id="af-${k}" value="${esc(v[k]||'')}"${k==='NAME'&&a?' readonly':''}${k==='COLOR'?' placeholder="#44aaff"':''}>`}</label>`).join('')}</div>
    <div class="ff-actions"><button class="btn-primary" onclick="saveAirlineForm()">Save</button><button class="cfg-link" onclick="document.getElementById('cfg-airline-form').style.display='none'">Cancel</button></div>`;
  box.style.display='';box.scrollIntoView({block:'nearest'});
}
function saveAirlineForm(){
  const st=AngaData.get(),a=airlineEditing?(st.airlines||[]).find(x=>x.name===airlineEditing):null,values={};
  const cur={NAME:a?a.name:'',IATA:a?a.iata:'',ICAO:a?a.icao:'',CALLSIGN:a?a.callsign:'',COLOR:a?a.color:'',DEFAULT_PROFILE:a?a.defaultProfile:'',TSU_END:a?a.tsuEnd:''};
  for(const [k] of AIRLINE_FIELDS){let v=fval('af-'+k);if(k==='IATA'||k==='ICAO')v=v.toUpperCase();if(v!==String(cur[k]||''))values[k]=v;}
  if(values.TSU_END&&!AngaRules.parseTsuRule(values.TSU_END)){showToast('TSU end: HH:MM or minutes before the Box Time');return;}
  if(values.IATA&&!/^[A-Z0-9]{2}$/.test(values.IATA)){showToast('IATA: 2 characters');return;}
  if(values.ICAO&&!/^[A-Z]{3}$/.test(values.ICAO)){showToast('ICAO: 3 letters');return;}
  if(!a&&!values.NAME){showToast('Name needed');return;}
  if(!Object.keys(values).length)return;
  sheetEdit({tab:'Airlines',action:'saveRow',match:a?{NAME:a.name}:null,values},(a?a.name:values.NAME)+' saved');
}

/* ---------- devices ---------- */
const DEVICE_PAGES=[['timeline','Ops'],['airline','Airlines'],['production','Production'],['tsu','TSU'],['deadhead','Deadhead'],['week','Week']];
let deviceEditing=null;
function renderDevices(){
  const el=document.getElementById('cfg-devices');if(!el)return;
  const st=AngaData.get(),list=st.devices||[],me=currentDevice();
  const base=location.origin+location.pathname;
  el.innerHTML=`<div class="biz-head"><span class="biz-note">Each screen of the unit (TV, computer) opens its own link and gets its pages, airlines and alerts. This screen: <b>${me?esc(me.id+' '+me.name):'no device'}</b></span>
      <button class="cfg-link" onclick="openDeviceForm('')">+ Add device</button>${me?`<button class="cfg-link" onclick="forgetDevice()">Forget on this screen</button>`:''}</div>
    <div id="cfg-device-form" class="ff-box" style="display:none"></div>
    <div class="cfg-table-wrap"><table class="cfg-table"><tr><th>ID</th><th>Name</th><th>Pages</th><th>Airlines</th><th>Alerts</th><th>Link</th><th></th></tr>${list.map((d,i)=>{
      const link=base+'?unit='+encodeURIComponent(st.unit)+'&device='+encodeURIComponent(d.token);
      return `<tr${me&&me.id===d.id?' class="on"':''}><td>${esc(d.id)}</td><td class="wrap">${esc(d.name)}</td><td class="wrap">${esc(d.pages.join(', ')||'all')}</td><td class="wrap">${esc(d.airlines.join(', ')||'all')}</td><td class="wrap">${esc((d.alertGoals.join(', ')||'screen choice')+(d.alertMin?' · '+d.alertMin+' min':''))}</td><td>${d.token?`<a class="cfg-link" href="${esc(link)}" target="_blank" rel="noopener">Open</a><button class="cfg-link" onclick="copyDeviceLink(${i})">Copy link</button>`:'no token'}</td><td><button class="cfg-link" onclick="openDeviceForm(${i})">Edit</button><button class="cfg-link" onclick="deleteDevice(${i},this)">Delete</button></td></tr>`;}).join('')||'<tr><td colspan="7">No device yet (the Devices tab is created in the Sheet with the first one)</td></tr>'}</table></div>`;
}
function deviceLink(d){return location.origin+location.pathname+'?unit='+encodeURIComponent(AngaData.get().unit)+'&device='+encodeURIComponent(d.token);}
function copyDeviceLink(i){const d=(AngaData.get().devices||[])[i];if(d)copyText(deviceLink(d));}
function copyText(t){(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(()=>showToast('Link copied')).catch(()=>showToast(t));}
function openDeviceForm(i){
  const st=AngaData.get(),d=i===''?null:(st.devices||[])[i]||null;deviceEditing=d?d.id:'';
  const names=[...new Set((st.flightRows||[]).map(f=>f.airline).filter(Boolean))].sort();
  const chk=(grp,val,on,lbl)=>`<label class="dv-chk"><input type="checkbox" data-grp="${grp}" value="${esc(val)}"${on?' checked':''}>${esc(lbl)}</label>`;
  const token=d&&d.token?d.token:Math.random().toString(36).slice(2,10);
  const box=document.getElementById('cfg-device-form');
  box.innerHTML=`<div class="ff-title">${d?'Edit '+esc(d.id):'New device'}</div>
    <div class="ff-grid"><label><span>ID</span><input id="dv-ID" value="${esc(d?d.id:'')}" placeholder="TV1"${d?' readonly':''}></label>
      <label><span>Name</span><input id="dv-NAME" value="${esc(d?d.name:'')}" placeholder="Cold kitchen TV"></label>
      <label><span>Token (in the link)</span><input id="dv-TOKEN" value="${esc(token)}"></label>
      <label><span>Alert lead time (min)</span><input id="dv-ALERT_MIN" type="number" min="1" max="240" value="${esc(d&&d.alertMin||'')}" placeholder="screen choice"></label></div>
    <div class="dv-row"><b>Pages</b> (none ticked = all)${DEVICE_PAGES.map(([v,l])=>chk('PAGES',v,d&&d.pages.includes(v),l)).join('')}</div>
    <div class="dv-row"><b>Airlines shown</b> (none = all)${names.map(n=>chk('AIRLINES',n,d&&d.airlines.some(x=>x.toLowerCase()===n.toLowerCase()),n)).join('')}</div>
    <div class="dv-row"><b>Alert goals</b> (none = screen choice)${ALERT_GOALS.map(g=>chk('ALERT_GOALS',g[0],d&&d.alertGoals.includes(g[0]),g[1])).join('')}</div>
    <div class="dv-row"><b>Alert airlines</b> (none = all shown)${names.map(n=>chk('ALERT_AIRLINES',n,d&&d.alertAirlines.some(x=>x.toLowerCase()===n.toLowerCase()),n)).join('')}</div>
    <div class="ff-actions"><button class="btn-primary" onclick="saveDeviceForm()">Save</button><button class="cfg-link" onclick="document.getElementById('cfg-device-form').style.display='none'">Cancel</button></div>`;
  box.style.display='';box.scrollIntoView({block:'nearest'});
}
function saveDeviceForm(){
  const st=AngaData.get(),d=deviceEditing?(st.devices||[]).find(x=>x.id===deviceEditing):null;
  const grp=g=>[...document.querySelectorAll('#cfg-device-form input[data-grp="'+g+'"]:checked')].map(x=>x.value).join(', ');
  const values={ID:fval('dv-ID'),NAME:fval('dv-NAME'),TOKEN:fval('dv-TOKEN'),ALERT_MIN:fval('dv-ALERT_MIN'),PAGES:grp('PAGES'),AIRLINES:grp('AIRLINES'),ALERT_GOALS:grp('ALERT_GOALS'),ALERT_AIRLINES:grp('ALERT_AIRLINES')};
  if(!/^[A-Za-z0-9_-]{1,30}$/.test(values.ID)){showToast('ID: letters and digits');return;}
  if(!/^[A-Za-z0-9_-]{4,40}$/.test(values.TOKEN)){showToast('Token: 4 to 40 letters or digits');return;}
  if((st.devices||[]).some(x=>x.token===values.TOKEN&&x.id!==values.ID)){showToast('Token already used');return;}
  if(!d&&(st.devices||[]).some(x=>x.id===values.ID)){showToast('ID already used');return;}
  sheetEdit({tab:'Devices',action:'saveRow',match:d?{ID:d.id}:null,values},values.ID+' saved');
}
function deleteDevice(i,btn){const d=(AngaData.get().devices||[])[i];if(!d||!armed(btn))return;sheetEdit({tab:'Devices',action:'deleteRow',match:{ID:d.id}},d.id+' deleted');}

// This screen's device: ?device=TOKEN (remembered on the screen), ?device=none to forget.
const DEVICE_KEY='oot_device';
(function(){try{const q=new URLSearchParams(location.search).get('device');if(q!==null){if(q==='none'||q==='')localStorage.removeItem(DEVICE_KEY);else localStorage.setItem(DEVICE_KEY,q);}}catch(e){}})();
function deviceToken(){try{return localStorage.getItem(DEVICE_KEY)||'';}catch(e){return '';}}
function currentDevice(){const t=deviceToken();return t?(AngaData.get().devices||[]).find(d=>d.token===t)||null:null;}
function forgetDevice(){try{localStorage.removeItem(DEVICE_KEY);}catch(e){}showToast('This screen has no device now');setTimeout(()=>location.reload(),800);}
// Called after each Sheet read (applyDataState): data filter, alerts and pages of this screen.
function applyDevice(){
  const d=currentDevice();
  document.querySelectorAll('.ndrop-item[data-view]').forEach(el=>{el.style.display=d&&d.pages.length&&el.dataset.view!=='config'&&!d.pages.includes(el.dataset.view)?'none':'';});
  const badge=document.getElementById('device-badge');if(badge){badge.textContent=d?d.name||d.id:'';badge.style.display=d?'':'none';}
  if(!d)return;
  if(d.airlines.length){const want=new Set(d.airlines.map(a=>a.toLowerCase()));flights=flights.filter(f=>f.demo||want.has(String(f.airline).toLowerCase()));}
  if(d.alertGoals.length)alertSettings.goals=Object.fromEntries(ALERT_GOALS.map(g=>[g[0],d.alertGoals.includes(g[0])]));
  if(d.alertAirlines.length){const want=new Set(d.alertAirlines.map(a=>a.toLowerCase()));alertSettings.offAirlines=[...new Set(flights.map(f=>f.airline))].filter(a=>!want.has(String(a).toLowerCase()));}
  if(d.alertMin)alertSettings.min=Math.min(240,Math.max(1,d.alertMin));
  if(d.pages.length&&!applyDevice.done){
    applyDevice.done=true;
    const cur=(document.querySelector('.view.active')||{}).id||'';
    const curPage=cur==='production-view'?prodMode==='box'?'production':prodMode:cur.replace('-view','');
    if(curPage!=='config'&&!d.pages.includes(curPage)){const p=d.pages[0];if(p==='tsu'||p==='deadhead')showProd(p);else if(p==='production')showProd('box');else switchView(p);}
  }
}

/* ---------- Excel import (one template: sheet "Flights", optional sheet "Rules") ---------- */
const IMPORT_COLS={FLIGHT:['FLIGHT','FLIGHT_NO','FLIGHT_NUMBER','VOL'],AIRLINE:['AIRLINE','COMPAGNIE'],DAYS:['DAYS','JOURS'],ETA:['ETA','STA'],ETD:['ETD','STD'],
  SEALING:['SEALING','SEAL'],TRUCK:['TRUCK','TRUCK_DEP','TRUCK_DEPARTURE'],FLIGHT_IN:['FLIGHT_IN'],RULE_PROFILE:['RULE_PROFILE','PROFILE'],
  DURATION_MIN:['DURATION_MIN','FLIGHT_TIME_MIN'],DEADHEAD:['DEADHEAD','DEADHEAD_POSITIONS'],ACTIVE:['ACTIVE'],NOTES:['NOTES']};
let importPlan=null;
function loadXlsx(){
  if(window.XLSX)return Promise.resolve(window.XLSX);
  return new Promise((ok,ko)=>{const s=document.createElement('script');s.src='js/vendor/xlsx.full.min.js';s.onload=()=>ok(window.XLSX);s.onerror=()=>ko(new Error('Excel reader not loaded'));document.head.appendChild(s);});
}
function importTime(v){
  if(v===''||v===null||v===undefined)return '';
  if(typeof v==='number'){const m=Math.round((v%1)*1440);return AngaRules.m2t(m);}
  let s=String(v).trim(),pm=/PM$/i.test(s),am=/AM$/i.test(s);s=s.replace(/\s*[AP]M$/i,'');
  let m=AngaRules.t2m(s);if(m===null&&/^\d{3,4}$/.test(s))m=AngaRules.t2m(s.padStart(4,'0').replace(/(\d\d)(\d\d)/,'$1:$2'));
  if(m===null)return null;if(pm&&m<720)m+=720;if(am&&m>=720)m-=720;return AngaRules.m2t(m);
}
async function importExcel(input){
  const file=input.files[0];input.value='';if(!file)return;
  const box=document.getElementById('cfg-import');box.style.display='';box.innerHTML='Reading '+esc(file.name)+'…';
  try{
    const X=await loadXlsx(),wb=X.read(await file.arrayBuffer(),{type:'array'});
    const sn=wb.SheetNames.find(n=>/^(flights|vols)$/i.test(n.trim()))||wb.SheetNames[0];
    const rows=X.utils.sheet_to_json(wb.Sheets[sn],{header:1,raw:true,defval:''});
    const hk=h=>String(h||'').trim().toUpperCase().replace(/[\s/.-]+/g,'_').replace(/^_|_$/g,'');
    const hi=rows.findIndex(r=>r.some(c=>IMPORT_COLS.FLIGHT.includes(hk(c))));
    if(hi<0)throw new Error('No FLIGHT column in sheet "'+sn+'"');
    const head=rows[hi].map(hk).map(h=>Object.keys(IMPORT_COLS).find(k=>IMPORT_COLS[k].includes(h))||'');
    const st=AngaData.get(),plan=[],errors=[];
    rows.slice(hi+1).forEach((r,i)=>{
      const line=hi+2+i,v={};head.forEach((k,j)=>{if(k&&r[j]!==''&&r[j]!==undefined)v[k]=r[j];});
      if(!Object.keys(v).length)return;
      if(!v.FLIGHT||!AngaRules.normFlight(v.FLIGHT)){errors.push('Line '+line+': flight "'+(v.FLIGHT||'')+'" not understood');return;}
      v.FLIGHT=String(v.FLIGHT).trim().toUpperCase();
      for(const k of ['ETA','ETD','SEALING','TRUCK'])if(v[k]!==undefined){const t=importTime(v[k]);if(t===null){errors.push('Line '+line+' '+v.FLIGHT+': '+k+' "'+v[k]+'" is not a time');return;}v[k]=t;}
      if(v.DAYS!==undefined){v.DAYS=String(v.DAYS).replace(/\s/g,'');if(!/^(daily|[0-7]+)$/i.test(v.DAYS)){errors.push('Line '+line+' '+v.FLIGHT+': days "'+v.DAYS+'"');return;}}
      Object.keys(v).forEach(k=>v[k]=String(v[k]).trim());
      const same=(st.flightRows||[]).filter(f=>AngaRules.sameFlight(f.raw.FLIGHT,v.FLIGHT));
      const hit=same.length===1?same[0]:same.find(f=>String(f.raw.DAYS||'')===String(v.DAYS||''))||null;
      plan.push({line,values:v,match:hit?flightMatch(hit):null,old:hit});
    });
    const rulesSheet=wb.SheetNames.find(n=>/^(rules|r[eè]gles)$/i.test(n.trim()));
    const rules=[];
    if(rulesSheet)X.utils.sheet_to_json(wb.Sheets[rulesSheet],{header:1,raw:false,defval:''}).forEach(r=>{const k=hk(r[0]);if(/^[A-Z0-9_]{3,60}$/.test(k)&&k!=='KEY'&&BIZ_GROUPS.some(g=>g[1].includes(k)))rules.push([k,String(r[1]||'').trim()]);});
    importPlan={plan,rules,file:file.name};
    const upd=plan.filter(p=>p.old).length;
    box.innerHTML=`<div class="ff-title">Import ${esc(file.name)} → ${esc(st.unit)}</div>
      <div>${plan.length} flights read: <b>${plan.length-upd} new</b>, <b>${upd} updated</b>${rules.length?' · '+rules.length+' rules (RULES_'+esc(st.unit)+')':''}${errors.length?' · <span class="hl-error">'+errors.length+' errors (not imported)</span>':''}</div>
      ${errors.length?`<div class="imp-err">${errors.slice(0,30).map(esc).join('<br>')}</div>`:''}
      <div class="cfg-table-wrap" style="max-height:260px;margin-top:8px"><table class="cfg-table"><tr><th>Line</th><th></th><th>Flight</th><th>Days</th><th>ETA</th><th>ETD</th><th>Sealing</th><th>Truck</th></tr>${plan.map(p=>`<tr><td>${p.line}</td><td>${p.old?'update':'<b>new</b>'}</td><td>${esc(p.values.FLIGHT)}</td><td>${esc(p.values.DAYS||'')}</td><td>${esc(p.values.ETA||'')}</td><td>${esc(p.values.ETD||'')}</td><td>${esc(p.values.SEALING||'')}</td><td>${esc(p.values.TRUCK||'')}</td></tr>`).join('')}</table></div>
      <div class="ff-actions"><button class="btn-primary" onclick="applyImport()"${plan.length||rules.length?'':' disabled'}>Apply to the Sheet</button><button class="cfg-link" onclick="importPlan=null;document.getElementById('cfg-import').style.display='none'">Cancel</button></div>`;
  }catch(e){box.innerHTML='<span class="hl-error">Import failed: '+esc(e.message||e)+'</span>';}
}
async function applyImport(){
  if(!importPlan)return;
  const st=AngaData.get(),p=importPlan;
  let ok=true;
  if(p.plan.length)ok=await sheetEdit({tab:st.unit,action:'saveRows',rows:p.plan.map(x=>({match:x.match,values:x.values}))},p.plan.length+' flights imported in '+st.unit);
  for(const [k,v] of p.rules){if(!ok)break;ok=await sheetEdit({tab:'RULES_'+st.unit,action:'setKv',name:k,value:v},k+' imported');}
  if(ok){importPlan=null;const b=document.getElementById('cfg-import');b.style.display='none';}
}
async function downloadTemplate(){
  try{
    const X=await loadXlsx(),wb=X.utils.book_new();
    const st=AngaData.get(),cols=Object.keys(IMPORT_COLS);
    const ex=(st.flightRows||[]).slice(0,3).map(f=>cols.map(k=>k==='FLIGHT'?f.flight:k==='AIRLINE'?f.airline:k==='DAYS'?(f.raw.DAYS||''):k==='ETA'?f.eta:k==='ETD'?f.etd:''));
    X.utils.book_append_sheet(wb,X.utils.aoa_to_sheet([cols].concat(ex)),'Flights');
    X.utils.book_append_sheet(wb,X.utils.aoa_to_sheet([['KEY','VALUE','DESCRIPTION']].concat(BIZ_GROUPS.flatMap(g=>g[1]).map(k=>[k,'',bizDef(k)[1]]))),'Rules');
    X.utils.book_append_sheet(wb,X.utils.aoa_to_sheet([['How to use'],['Flights: one row per flight. FLIGHT is required. Times HH:MM. DAYS 1 to 7 (1 = Monday) or daily.'],['Empty ETA / ETD: filled by the API (AeroDataBox). Empty Sealing / Truck: computed by the rules.'],['A flight already in the unit (same number, same days) is updated, the others are added.'],['Rules: fill VALUE only for the rules to change for this unit. Empty = unchanged.']]),'How to use');
    X.writeFile(wb,'OpsOnTime_import_'+st.unit+'.xlsx');
  }catch(e){showToast('Template not made: '+(e.message||e));}
}
