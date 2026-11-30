(() => {
  "use strict";
  const P = window.Planner, main = document.querySelector("#main"), sheet = document.querySelector("#sheet");
  const sheetBody = document.querySelector("#sheet-body"), device = window.Karpaasi;
  const sports = P.sports, A=window.SessionAnalysis;
  const iconPaths = {
    today:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h3"/>',
    week:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18m-14 4h1m4 0h1m4 0h1M7 17h1m4 0h1"/>',
    history:'<path d="M4 9a8.5 8.5 0 1 1-.3 5M3 4v5h5m4-2v5l3 2"/>',
    user:'<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-7.5 14-7.5 14 0"/>',
    heart:'<path d="M20.6 5.8c-2.2-2.6-6-2-8.6 1-2.6-3-6.4-3.6-8.6-1C-.4 11 6.5 16.8 12 21c5.4-4.2 12.5-10 8.6-15.2Z"/>',
    sensor:'<path d="M2 13h4l3-8 5 14 3-8 2 2h3"/>', plus:'<path d="M12 5v14M5 12h14"/>',
    arrow:'<path d="m9 5 7 7-7 7"/>', back:'<path d="m15 5-7 7 7 7"/>',
    play:'<path fill="currentColor" stroke="none" d="M6 3.8a1 1 0 0 1 1.5-.9l14 8.3a1 1 0 0 1 0 1.6l-14 8.3A1 1 0 0 1 6 20Z"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    cycling:'<circle cx="5" cy="16" r="3.5"/><circle cx="19" cy="16" r="3.5"/><path d="m5 16 4-8 4 8H5m6-5h6m2 5-4-12h3M7 7h4"/>',
    strength:'<path d="m7 17 10-10M3 13l8 8m2-18 8 8M2 16l6 6M16 2l6 6"/>',
    mobility:'<path d="m5 20 4-9 4 2 2 7m-8-8 5-5 6 3"/><circle cx="14" cy="4" r="2"/>',
    running:'<circle cx="15" cy="4" r="2"/><path d="m5 9 4-2 4 2-3 5 4 2v5m-4-7-4 4H2m10-9 4 3h4"/>',
    tennis:'<ellipse cx="14.5" cy="8.5" rx="5.4" ry="7" transform="rotate(39 14.5 8.5)"/><path d="m11 14-7 8-2-2 7-8m2-4 6 4m-4-7 6 4"/>',
    close:'<path d="m6 6 12 12M18 6 6 18"/>', export:'<path d="M12 15V3m-4 4 4-4 4 4M4 14v6h16v-6"/>',
    flag:'<path d="M5 21V4m0 1c5-5 8 4 15 0v9c-7 4-10-5-15 0"/>',
    target:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    settings:'<path d="M4 7h6m4 0h6M4 17h9m4 0h3"/><circle cx="12" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>'
  };
  const ic = name => '<svg class="ic" aria-hidden="true" viewBox="0 0 24 24">'+(iconPaths[name] || iconPaths.flag)+'</svg>';
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const cap = value => String(value || "").replace(/^./, c => c.toUpperCase());
  const action = (key, args="") => ' data-action="'+esc(key)+'" data-value="'+esc(args)+'"';
  const button = (key, label, cls="secondary", args="") => '<button class="'+cls+'"'+action(key,args)+'>'+label+'</button>';
  const dateDay = (date, options) => new Date(date+"T12:00:00Z").toLocaleDateString("en-GB",{...options,timeZone:"UTC"});
  const plusDays = (date,n) => { const d=new Date(date+"T12:00:00Z"); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); };
  const monday = date => plusDays(date,-((new Date(date+"T12:00:00Z").getUTCDay()+6)%7));
  const time = ms => { const seconds=Math.floor(Math.max(0,ms||0)/1000), h=Math.floor(seconds/3600), m=Math.floor(seconds/60)%60;
    return (h ? h+":"+String(m).padStart(2,"0") : m)+":"+String(seconds%60).padStart(2,"0"); };
  const duration = minutes => minutes >= 60 ? Math.floor(minutes/60)+"h"+(minutes%60 ? " "+minutes%60+"m" : "") : minutes+" min";
  const metric = (value, label) => '<div class="stat"><b>'+esc(value)+'</b><small>'+esc(label)+'</small></div>';
  let tab="today", date=P.today(), selectedId=null, chosen=null, detailId=null, workout=null, recovery=null, liveWarning="", modal="", sessions=[];
  let sensor={state:"disconnected",message:"H10 disconnected",devices:[]}, toastTimer, lastLiveCheck=0, detail=null;
  let lastCalendarDay=P.today(), preparingSensor=false, lastSensorHtml="", selectedMode="live";
  let historyMode=localStorage.getItem("karpaasi.historyView")==="calendar"?"calendar":"list";
  let memory={pending:null,busy:false}, lastMemoryCompletion=null, pendingLaunch=false;
  function readMemory(){
    if(window.H10Memory)try{memory=JSON.parse(window.H10Memory.status());}catch(e){memory.message="Could not read H10 memory status.";}
  }
  function memoryCommand(name,args={}){
    if(!window.H10Memory){toast("Open the Android app to use H10 memory.");return;}
    try {
      const out=window.H10Memory.command(name,JSON.stringify(args));
      if(out){const response=JSON.parse(out);if(response.error)toast(response.error);}
    }catch(e){toast("Could not reach the H10 memory recorder.");}
    readMemory();
  }
  function toast(message) {const el=document.querySelector("#toast");el.textContent=message;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),4200);}
  function rec(key,args={},quiet=false) {
    if (!window.Recorder) { if (!quiet) toast("Open the Android app to use the workout recorder."); return {}; }
    try {const out=JSON.parse(window.Recorder.call(key,JSON.stringify(args)));if(out.error&&!quiet)toast(out.error);return out;}
    catch(e) {if(!quiet)toast("Could not read the workout recorder.");return {};}
  }
  function readLive() {
    if (device) {try {sensor=JSON.parse(device.status());} catch(e) {sensor={state:"error",message:"Open sensor settings to reconnect.",devices:[]};}}
    const live=rec("live",{zoneProfiles:P.zoneProfiles()},true);
    if (live.ok) {workout=live.workout;recovery=live.recovery;liveWarning=live.warning||"";}
    readMemory();
  }
  function readHistory(sync=false) {
    const result=rec("history",{zoneProfiles:P.zoneProfiles()},true);
    sessions=result.sessions || [];
    if(sync) for(const session of sessions) {if (session.config?.planId) P.markCompleted(session.config.planId);}
    return Array.isArray(result.sessions);
  }
  function range(t={}) {
    if (!t.resolved) return "";
    if (t.min != null && t.max != null) return t.min+"–"+t.max+" bpm";
    if (t.min != null) return "≥ "+t.min+" bpm";
    return t.max != null ? "≤ "+t.max+" bpm" : "";
  }
  function target(t={}) {
    const zone=t.type==="zone" ? (t.from===t.to||!t.to ? t.from : t.from+"–"+t.to) : "";
    return [zone,range(t)|| (zone?"bpm not configured":""),t.cue].filter(Boolean).join(" · ") || "No target";
  }
  const connected = () => !!sensor.deviceId && ["receiving","stale","connected"].includes(sensor.state);
  function signalLabel() {
    return ({bluetooth_unavailable:"Bluetooth unavailable",bluetooth_off:"Bluetooth off",permission_needed:"Connect H10",connecting:"Connecting",searching:"Searching",receiving:"H10 live",stale:"Signal stale",connected:"H10 connected",reconnecting:"Reconnecting",error:"Sensor status"})[sensor.state] || "Connect H10";
  }
  const pill = () => button("sensor",'<i class="dot '+(sensor.state==="receiving"?"live":"")+'"></i>'+esc(signalLabel())+ic("arrow"),"sensor-pill");
  function openSheet(name,title,html) {
    if(sheet.open) closeSheet();
    modal=name;document.querySelector("#sheet-title").textContent=title;sheetBody.innerHTML=html;sheet.showModal();
  }
  function closeSheet() { if(sheet.open)sheet.close();dismissed(); }
  function dismissed() {
    if(modal==="ecg")device?.ecg(false);
    if(modal==="sensor")device?.stopScan();
    modal="";
  }
  sheet.addEventListener("cancel",dismissed);
  document.querySelector("#sheet-close").innerHTML=ic("close");
  document.querySelector("#sheet-close").onclick=closeSheet;
  document.querySelector("#brand").onclick=()=>navigate("today");
  document.querySelector("#profile").innerHTML=ic("user");
  document.querySelector("#profile").onclick=()=>P.openSettings();
  function nav() {
    const activeTab=tab==="sample"?"history":tab;
    const html=["today","week","history"].map(key=>'<button'+(activeTab===key?' class="current" aria-current="page"':"")+action("nav",key)+'><span class="nav-ico">'+ic(key)+'</span>'+cap(key)+'</button>').join("");
    document.querySelectorAll(".topnav,.bottomnav").forEach(el=>{el.innerHTML=html;});
  }
  function navigate(key) {if(sheet.open)closeSheet();window.HeartChart.dispose?.();tab=key;detailId=null;if(key==="today"){date=P.today();selectedId=null;}render();window.scrollTo(0,0);}
  function lineItem(item, key="select") {
    const when = item.time || cap(item.placement);
    return '<button class="line-item"'+action(key,item.id)+'><span class="sport-icon '+esc(item.sport)+'">'+ic(item.sport)+'</span><span><strong>'+esc(item.title)+'</strong><small>'+esc([when,item.minutes+" min",item.status!=="planned"?cap(item.status):""].filter(Boolean).join(" · "))+'</small></span>'+ic("arrow")+'</button>';
  }
  function weekCard() {
    const days=P.week(date), anchor=monday(date);
    const cells=days.map((list,i)=>{const d=plusDays(anchor,i);
      return '<button class="day-cell '+(d===date?"current":"")+'" aria-label="'+dateDay(d,{weekday:"long",day:"numeric",month:"long"})+'"'+action("date",d)+'><small>'+dateDay(d,{weekday:"short"})+'</small><b>'+Number(d.slice(8))+'</b><i '+(list.some(x=>x.status!=="skipped")?"":'style="visibility:hidden"')+'></i></button>';}).join("");
    const committed=days.flat().filter(x=>["completed","planned"].includes(x.status));
    return '<section class="weekbox"><div class="section-heading"><h2>This week</h2>'+button("nav","View week"+ic("arrow"),"text-action","week")+'</div><div class="daystrip">'+cells+'</div><p class="week-total">'+esc(duration(committed.reduce((n,x)=>n+x.minutes,0)))+' committed · '+committed.length+' sessions</p></section>';
  }
  function todayView() {
    const list=P.day(date);
    chosen=list.find(x=>x.id===selectedId)||list.find(x=>!["completed","skipped"].includes(x.status))||list[0]||null;
    const title=date===P.today()?"Today":dateDay(date,{weekday:"long"});
    let hero='<div class="hero-info">';
    if(chosen) {
      const t=P.config(chosen).target, shortTarget=t.type==="zone" ? [t.from,t.to!==t.from?t.to:""].filter(Boolean).join("–") : range(t);
      hero+='<div class="between"><span class="hero-sport">'+ic(chosen.sport)+esc(sports[chosen.sport])+'</span><span class="badge">'+esc(cap(chosen.status))+'</span></div><h2>'+esc(chosen.title)+'</h2><div class="hero-facts"><span>'+ic("clock")+esc(chosen.minutes)+' min</span>'+(shortTarget?'<span>'+ic("target")+esc(shortTarget)+'</span>':"")+'<span>'+esc(chosen.time||cap(chosen.placement))+'</span></div><p class="cue">'+esc([t.cue, t.type==="zone" ? (range(t)||"bpm not configured") : ""].filter(Boolean).join(" · "))+'</p>';
      if(["completed","skipped"].includes(chosen.status))hero+=button("nav",chosen.status==="completed"?"View history":"Edit in Week","secondary",""+(chosen.status==="completed"?"history":"week"));
      else hero+=button("prepare",ic("play")+"Start workout","primary");
    } else hero+='<h2>Rest day</h2><p class="cue">Your calendar is clear.</p>';
    hero+='</div>';
    let others=list.filter(x=>x.id!==chosen?.id);
    let otherHeading="Also on the plan";
    if(!others.length){ const next=plusDays(date,1);others=P.day(next);otherHeading="Tomorrow"; }
    const recov=recovery?'<div class="notice between">Interrupted workout'+button("recover","Review & recover","secondary")+'</div>':"";
    main.innerHTML='<div class="masthead"><div><p class="kicker">'+esc(dateDay(date,{weekday:"long",day:"numeric",month:"long"}))+'</p><h1>'+esc(title)+'</h1></div><aside id="sensor-pill">'+pill()+'</aside></div>'+recov+'<div class="today-grid"><div><article class="hero-card">'+hero+'</article>'+button("unplanned",ic("plus")+"Unplanned workout","plain-action")+'</div><aside>'+weekCard()+(others.length?'<section class="agenda"><div class="section-heading"><h2>'+otherHeading+'</h2></div>'+others.map(x=>lineItem(x,x.date===date?"select":"tomorrow")).join("")+'</section>':"")+'</aside></div>';
  }
  function sensorContent() {
    const devices=sensor.devices||[];
    const status='<div class="stack"><p class="subtext" role="status">'+esc(device?sensor.message:"Sensor connection is available in the Android app.")+'</p>';
    if (!device || sensor.state==="bluetooth_unavailable")
      return status+'<p>Manual workouts and the sample are available without a sensor.</p>'+button("nav","Explore sample workout","secondary","sample")+'</div>';
    const canConnect=!["bluetooth_off","permission_needed"].includes(sensor.state);
    return status+
      (connected()?'<div class="panel"><strong>Polar H10 · '+esc(sensor.deviceId)+'</strong><p>'+esc(sensor.bpm==null?"—":sensor.bpm)+' bpm'+(sensor.battery!=null?" · "+esc(sensor.battery)+"% battery":"")+'</p><small>Skin contact · '+(sensor.contact==null?"Not reported by sensor":sensor.contact?"Detected":"Off skin")+'</small></div>'+button("disconnect","Disconnect H10"):"")+
      (!connected() && canConnect?devices.map(d=>button("connect",esc(d.name)+" · "+esc(d.id),"secondary",d.id)).join(""):"")+
      (!connected() ? (sensor.state==="bluetooth_off"?button("bluetooth","Enable Bluetooth","primary"):sensor.searching||sensor.state==="searching"?button("stopScan","Stop search","secondary"):button("scan","Find Polar H10","primary")):"")+
      (sensor.state==="permission_needed"?button("androidSettings","Android app settings","quiet"):"")+
      (connected() && preparingSensor ? button("returnPrepare","Continue to workout","primary") : "")+
      (connected()&&!workout&&!preparingSensor?button("memoryInspect","Check H10 memory","secondary"):"")+
      '<p class="subtext">Wear the moistened strap and snap the transmitter into place.</p></div>';
  }
  function prepare(item,mode=item.recordingMode||P.config(item).recordingMode) {
    chosen=item;
    selectedMode=mode==="h10-memory"?mode:"live";
    const onboard=selectedMode==="h10-memory", phases=P.config(item).phases||[];
    openSheet("prepare",item.title,'<div class="stack"><p class="subtext">'+esc(sports[item.sport])+' · '+item.minutes+' min</p><p>'+esc(P.targetLabel(item))+'</p><label class="record-mode">Recording mode<select id="mode"><option value="live">Live</option><option value="h10-memory">H10 memory</option></select></label>'+
      (onboard?'<p class="subtext">Record HR on the strap. Your graph appears after sync. ECG and live zone alerts are available in Live mode.</p>':"")+
      (connected()?(onboard?button("beginMemory",ic("play")+"Start on H10","primary"):'<label class="check"><input type="checkbox" id="raw-check"> Save raw ECG for this workout</label>'+button("begin",ic("play")+"Start with H10","primary")):button("sensor","Connect Polar H10","primary"))+
      (!onboard?button("manual","Start without sensor","secondary"):"")+
      (phases.length?'<details><summary>Workout phases</summary>'+phases.map(p=>'<p>'+esc(p.name)+' · '+esc(p.minutes)+' min</p>').join("")+'</details>':"")+
      button("customize","Adjust this workout","quiet")+'</div>');
    const select=document.querySelector("#mode");select.value=selectedMode;select.onchange=()=>prepare(item,select.value);
  }
  function memoryView() {
    const p=memory.pending, foreign=memory.foreign;
    const state=p?.state||"", busy=!!memory.busy;
    const stateLabel={starting:"Checking start",unconfirmed:"Start unconfirmed",recording:"Recording confirmed",finish_requested:"Finish requested",ready_to_sync:"Ready to sync",cleanup:"Saved on phone"};
    const title=p?.title||p?.config?.title||(foreign?"Existing sensor recording":"H10 memory");
    let actions="";
    if(!busy){
      if(p){
        if(state==="recording")actions+=button("memoryFinish","Finish & sync","primary");
        else if(state==="cleanup")actions+=button("memorySync","Retry sensor cleanup","primary")+button("memorySaved","View saved workout","secondary",p.id);
        else if(["ready_to_sync","finish_requested"].includes(state))actions+=button("memorySync","Reconnect & sync","primary");
        else actions+=button("memoryRetry","Check & retry","primary");
        if(state==="recording")actions+=button("memoryInspect","Check sensor status","secondary");
        if(state==="unconfirmed")actions+=button("memoryDismissAsk","Cancel unconfirmed start","quiet");
      } else if(foreign?.imported && !foreign.ongoing)actions+=button("clearMemoryAsk","Clear imported sensor copy","secondary");
      else if(foreign && !foreign.ongoing)actions+=button("memoryAdopt","Assign recording details","primary");
      else {
        if(!foreign&&chosen&&memory.error)actions+=button("memoryStartAgain","Return to workout setup","primary");
        actions+=button("memoryInspect","Check sensor status","secondary");
      }
      if(!connected())actions+=button("sensor","Connect H10","secondary");
      if(!p)actions+=button("memoryBack","Back to Today","quiet");
    }
    const confirmed=p?.startConfirmedMs, finish=p?.finishRequestedMs;
    main.innerHTML='<section class="workout-wrap stack"><div class="masthead"><div><p class="kicker">H10 memory · Heart rate</p><h1>'+esc(title)+'</h1></div></div><div class="panel memory-panel"><div class="between"><h2>'+esc(busy?"Working…":stateLabel[state]||(foreign?.ongoing?"Sensor already recording":"Sensor memory"))+'</h2><span class="status-tag">'+(connected()?'Connected':'Disconnected')+'</span></div>'+
      (confirmed?'<div><div class="small-label">'+(finish?'Time to finish request':'Time since confirmed start')+'</div><div class="big-time" id="memory-clock">'+time((finish||Date.now())-confirmed)+'</div></div>':"")+
      '<p>'+esc(memory.error||memory.message||"Check the status of the selected H10.")+'</p>'+
      (state==="recording"?'<p class="subtext">'+(connected()?'':'Last confirmed on the strap. ')+'The graph appears after sync. To stop without your phone, detach the transmitter. Wear it again when you are ready to sync.</p>':"")+
      (foreign?.ongoing?'<p class="subtext">Stop this recording with the app that started it, or detach the transmitter, then reconnect.</p>':"")+
      '<div class="buttons">'+actions+'</div></div></section>';
  }
  function adoptMemory() {
    const foreign=memory.foreign;if(!foreign||foreign.ongoing)return;
    P.openWorkoutPicker(item=>{
      openSheet("adopt","Assign sensor recording",'<form id="adopt-form" class="stack"><p>Choose when this workout started in Helsinki.</p><label class="field">Date<input required name="day" type="date" max="'+P.today()+'"></label><label class="field">Time<input required name="clock" type="time"></label><label class="check"><input required name="isHr" type="checkbox"> I know this exercise was recorded as HR, not RR.</label><button class="primary">Import H10 heart rate</button></form>');
      document.getElementById("adopt-form").onsubmit=e=>{
        e.preventDefault();const f=e.currentTarget.elements, local=P.localStart(f.day.value,f.clock.value);
        if(!local?.startUtc){toast("Choose a valid Helsinki start time.");return;}
        const startMs=Date.parse(local.startUtc);if(startMs>Date.now()){toast("Choose a past start time.");return;}
        const cfg=P.config({...item,date:f.day.value,time:f.clock.value});cfg.recordingMode="h10-memory";
        closeSheet();memoryCommand("adopt",{exerciseId:foreign.exerciseId,sensorId:foreign.sensorId,startMs,config:cfg,confirmedHr:f.isHr.checked});render();
      };
    });
  }
  async function command(name, args={}) {
    if (!window.Recorder) {toast("Open the Android app to use the workout recorder.");return {};}
    const response=await window.recordCommand(name,args);
    if(!response.ok)toast(response.error||"Could not update the workout.");
    return response;
  }
  async function begin(manual) {
    if(!chosen)return;
    const config=P.config(chosen);
    config.recordingMode="live";
    config.manual=manual;config.rawEcg=!manual && !!document.querySelector("#raw-check")?.checked;
    const result=await command("start",config);
    if(!result.ok)return;
    closeSheet();device?.notifications();tab="today";readLive();render();window.scrollTo(0,0);
  }
  function render() {
    nav();device?.awake(!!workout && tab==="today" && !!P.profile().keepAwake);
    if(tab==="today") {if(workout)activeView();else if(memory.pending||pendingLaunch)memoryView();else todayView();}
    else if(tab==="week") {main.innerHTML='<div id="planner-week"></div>';P.renderWeek(main.firstChild);}
    else if(tab==="sample") SampleWorkout.render(main,{button,ic,metric,time});
    else if(detailId) detailView();else historyView();
  }
  const set = (id,value) => {const el=document.getElementById(id);if(el && el.textContent!==String(value))el.textContent=value;};
  const loadSeries=(id,after)=>rec("chart",{id,after},true).series;
  function updateChart(session,live) {
    const view=session.reclassifiedZones?{...session,zoneDisplayProfile:session.reclassifiedZones.profile,zoneNote:"Reclassified using selected profile"}:session;
    window.HeartChart.update(main.querySelector(".hr-series"),view,loadSeries,live);
  }
  function intensity(s) {
    const bins=A.readBins(s),coverage=s.reclassifiedZones?.coverageMs??s.coverageMs;
    return '<div class="zone-chips">'+HeartChart.timeInZones(bins,coverage)+'</div>'+
      (bins.length===5?'<p class="small-label">Combined intensity</p><div class="zone-chips">'+HeartChart.timeInZones(bins,coverage,true)+'</div>':"");
  }
  function annotation(s,mark) {
    A.annotationForm(s,mark,openSheet,()=>{closeSheet();if(detailId)detailView();else{readLive();updateActive();}},args=>rec("annotation",args).ok);
  }
  function targetSelector(w) {
    return w.sport==="cycling"&&!w.manual?'<div class="quick-target" aria-label="Cycling target">'+
      ["PK1","PK2","PK","custom","planned"].map(v=>button("switchTarget",({PK:"PK combined",custom:"Custom",planned:"Plan"})[v]||v,"quiet",v)).join("")+'</div>':"";
  }
  function activeView() {
    const w=workout;
    main.innerHTML='<section class="workout-wrap stack"><div class="masthead"><div><p class="kicker">'+esc(sports[w.sport]||w.sport)+' · '+(w.manual?"Manual workout":"Polar H10")+'</p><h1>'+esc(w.title)+'</h1></div>'+(w.manual?"":'<span id="sensor-pill">'+pill()+'</span>')+'</div>'+
      '<div class="workout-hero"><div class="between"><span class="small-label">Heart rate</span><span class="status-tag" id="active-status"></span></div><div class="between"><div class="hr"><span id="active-hr">—</span><small>bpm</small></div><div><span class="small-label">Elapsed</span><div class="big-time" id="elapsed-clock"></div></div></div><p id="active-target"></p></div>'+
      targetSelector(w)+(!w.manual?'<div class="panel">'+HeartChart.markup()+'</div>':"")+
      '<div class="buttons expand">'+button("pause","Pause","secondary","")+button("finish","Finish workout","primary")+'</div>'+
      '<div class="panel"><div class="stats">'+metric(w.avgHr??"—","Average bpm")+metric(w.maxHr??"—","Maximum bpm")+metric("—","Time in current target")+'</div><details class="analysis-details"><summary>Time at HR intensity</summary><div id="zone-chips"></div><p class="cue" id="active-coverage"></p><p class="cue" id="phase-time"></p><p class="cue" id="active-kcal"></p></details><p class="cue" id="warning"></p></div>'+
      button("markNow","Mark workout","secondary")+
      (!w.manual?button("ecg",ic("sensor")+"Live ECG","secondary"):"")+button("discardAsk","Discard workout","quiet")+'</section>';
    updateActive();
  }
  function updateActive() {
    const w=workout;if(!w)return;
    const bpm=w.paused||w.manual||sensor.contact===false||sensor.state!=="receiving"?null:sensor.bpm, t=w.currentTarget||w.config.target||{};
    const bounds=(w.zoneDisplayProfile||w.config.zoneProfile)?.bounds||[];
    const zone=bpm==null?"":P.zoneAt(bpm,bounds)||"Unclassified";
    set("active-hr",bpm??"—");
    const band=range(t), limits=band&&bpm!=null?(t.min!=null&&bpm<t.min?"Below target":t.max!=null&&bpm>t.max?"Above target":"In target"):"";
    set("active-status",w.paused?"Paused":w.manual?"Manual":bpm==null?(sensor.state==="stale"?"Stale reading":"Waiting for HR"):["Live",zone].filter(Boolean).join(" · "));
    set("active-target",[t.resolved?target(t):["No target",t.cue].filter(Boolean).join(" · "),limits].filter(Boolean).join(" · "));
    set("elapsed-clock",time(w.elapsedMs));set("phase-time",w.phaseName?w.phaseName+" · "+time(w.phaseRemainingMs)+" left":"");
    const pause=main.querySelector('[data-action="pause"]');if(pause)pause.textContent=w.paused?"Resume":"Pause";
    const stats=main.querySelectorAll(".stats .stat b");
    [w.avgHr??"—",w.maxHr??"—",t.resolved?time(w.currentTargetTimeMs??0):"No target"].forEach((v,i)=>{if(stats[i])stats[i].textContent=v;});
    set("active-kcal",w.kcal==null?"":"Estimated energy · "+w.kcal+" kcal");
    const chips=document.getElementById("zone-chips");if(chips&&chips.closest("details").open)chips.innerHTML=intensity(w);
    for(const b of main.querySelectorAll(".quick-target button"))b.setAttribute("aria-pressed",String(b.dataset.value===(w.targetChanges?.at(-1)?.choice||"planned")));
    set("active-coverage","Active "+time(w.activeMs)+(w.manual?"":" · Missing "+time(w.missingMs)+" · Unclassified "+time(w.unclassifiedMs)+(t.resolved?" · In target "+time(w.timeInTargetMs):"")));
    set("warning",w.ecgWarning||liveWarning||"");
    if(!w.manual)updateChart(w,true);
  }
  function openEcg() {
    device?.ecg(!workout.paused);
    openSheet("ecg","Live ECG",'<div class="stack"><p class="subtext" id="ecg-readout"></p><div><canvas id="ecg-chart" class="chart" aria-label="Live ECG in microvolts over the last eight seconds"></canvas><div class="chart-axis"><span>−8 s</span><span id="volts"></span><span>Now</span></div></div><label class="check"><input id="save-raw" type="checkbox" '+(workout.rawEcgEnabled?"checked":"")+'> Save full-resolution ECG</label><small class="subtext">Polar H10 sensor waveform for fitness use.</small></div>');
    document.getElementById("save-raw").onchange=async event=>{const field=event.target;field.disabled=true;const r=await command("rawEcg",{enabled:field.checked});if(!r.ok)field.checked=!field.checked;field.disabled=false;};
    drawEcg();
  }
  function plot(canvas,points,x0,x1,y0,y1,kind) {
    if(!canvas)return;
    const width=canvas.clientWidth,height=canvas.clientHeight;
    if(width<1||height<1)return;
    const scale=Math.min(2,devicePixelRatio||1);
    if(canvas.width!==Math.round(width*scale)||canvas.height!==Math.round(height*scale)){canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);}
    const ctx=canvas.getContext("2d"), colors=getComputedStyle(document.documentElement);
    ctx.setTransform(scale,0,0,scale,0,0);ctx.clearRect(0,0,width,height);ctx.lineWidth=1;ctx.strokeStyle=colors.getPropertyValue("--line");ctx.beginPath();
    for(let i=1;i<8;i++){ctx.moveTo(width*i/8,0);ctx.lineTo(width*i/8,height);}
    for(let i=1;i<4;i++){ctx.moveTo(0,height*i/4);ctx.lineTo(width,height*i/4);}ctx.stroke();
    ctx.lineWidth=kind==="ecg"?1.2:2;ctx.strokeStyle=colors.getPropertyValue("--accent");ctx.fillStyle=ctx.strokeStyle;ctx.beginPath();
    let prev=null;
    for(const p of points){
      const x=(p[0]-x0)/(x1-x0)*width, y=height-7-(p[1]-y0)/(y1-y0)*(height-14);
      if(!prev||prev[2]!==p[2]||(kind==="ecg"&&p[0]-prev[0]>.045)){ctx.moveTo(x,y);ctx.fillRect(x-1,y-1,2,2);}
      else ctx.lineTo(x,y);
      prev=p;
    }
    ctx.stroke();
  }
  function drawEcg() {
    if(modal!=="ecg"||!workout)return;
    let pts=[];if(!workout.paused&&sensor.ecgState==="live"&&device){try{pts=JSON.parse(device.ecgWindow());}catch(e){}}
    const span=Math.max(400,...pts.map(p=>Math.abs(p[1])));
    plot(document.getElementById("ecg-chart"),pts,-8,0,-span,span,"ecg");
    set("volts","±"+Math.ceil(span)+" µV");
    set("ecg-readout",(workout.paused?"Paused":sensor.ecgMessage||cap(sensor.ecgState||"Waiting"))+(sensor.sampleRateHz?" · "+sensor.sampleRateHz+" Hz":"")+(workout.rawEcgEnabled?" · Saving raw ECG":""));
  }
  const dateStamp = ms => new Date(ms).toLocaleString("en-GB",{timeZone:"Europe/Helsinki",day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  function openFinish() {
    openSheet("finish","Finish workout",'<div class="stack"><p class="subtext">'+esc(workout.title)+' · '+time(workout.activeMs)+' active</p>'+A.contextFields(workout)+button("save","Finish and save","primary")+button("cancel","Keep recording","secondary")+'</div>');
  }
  async function finish() {
    const context=A.readContext(sheetBody);if(!context)return;
    const r=await command("finish",{context,rpe:context.rpe??null,notes:context.notes||""});
    if(!r.ok)return;
    const saved=r.session||workout;
    workout=null;readLive();closeSheet();if(saved.config?.planId)P.markCompleted(saved.config.planId);
    tab="history";detailId=saved.id;HistoryCalendar.reveal(P.today(new Date(saved.startMs)));render();window.scrollTo(0,0);
  }
  function historyView() {
    const loaded=readHistory();
    const sampleButton=button("nav","Explore sample workout","sample-link text-action","sample");
    if(!loaded){
      main.innerHTML='<div class="masthead"><h1>History</h1></div><section class="panel stack"><h2>Workout history unavailable</h2><p>Reopen the training log to read your saved workouts.</p>'+
        button("nav","Retry","secondary","history")+sampleButton+'</section>';
      return;
    }
    const tests=P.cooperEntries(), anchor=monday(P.today()), next=plusDays(anchor,7);
    const weekSessions=sessions.filter(s=>{const d=P.today(new Date(s.startMs));return d>=anchor&&d<next;});
    const bySport={};for(const s of weekSessions)bySport[s.sport]=(bySport[s.sport]||0)+s.activeMs;
    const planned=P.week(anchor).flat().filter(x=>["planned","completed"].includes(x.status)).reduce((t,x)=>t+x.minutes,0);
    const completed=Math.round(weekSessions.reduce((t,s)=>t+s.activeMs,0)/60000);
    main.innerHTML='<div class="masthead"><div><p class="kicker">Training log</p><h1>History</h1></div>'+button("exportAll",ic("export")+"Export","secondary")+'</div><div class="history-grid"><section class="history-workouts"><div class="section-heading"><h2>Workouts</h2>'+button("logManual",ic("plus")+"Log workout","text-action")+'</div>'+
      '<div class="history-tools"><div class="history-switch" role="group" aria-label="Workout history view">'+["list","calendar"].map(mode=>'<button '+action("historyMode",mode)+' aria-pressed="'+(historyMode===mode)+'">'+ic(mode==="calendar"?"week":"history")+cap(mode)+'</button>').join("")+'</div>'+sampleButton+'</div><div id="history-workouts"></div></section>'+
      '<div class="stack"><section class="panel"><div class="section-heading"><h2>This week</h2></div><div class="stats">'+metric(duration(completed),"Completed")+metric(duration(planned),"Planned")+metric(weekSessions.length,"Workouts")+'</div>'+(Object.keys(bySport).length?'<ul class="row-list">'+Object.entries(bySport).map(([k,ms])=>'<li><span>'+esc(sports[k]||k)+'</span><span>'+time(ms)+'</span></li>').join("")+'</ul>':"")+'</section>'+
      '<section class="panel"><div class="section-heading"><h2>Cooper test</h2>'+button("cooper",ic("plus")+"Result","text-action")+'</div><div class="stats">'+metric(tests.length?tests[0].metres+" m":"—","Latest")+metric(tests.length?tests.reduce((best,t)=>Math.max(best,t.metres),0)+" m":"—","Best")+'</div>'+(tests.length?'<ul class="row-list">'+tests.map(t=>'<li><span>'+esc(t.date)+'</span><span>'+esc(t.metres)+' m</span></li>').join("")+'</ul>':'<p class="cue">Record a distance when you have a test result.</p>')+'</section></div></div>';
    showHistoryMode();
    mountProgress();
  }
  function showHistoryMode() {
    main.querySelectorAll('[data-action="historyMode"]').forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.value===historyMode)));
    const host=main.querySelector("#history-workouts");
    if(historyMode==="calendar"){
      HistoryCalendar.render(host,sessions,{onOpen:id=>act("detail",id),plannedDay:P.day,today:P.today(),sportIcon:ic,sportNames:sports});
      return;
    }
    host.innerHTML='<div class="panel workout-list">'+(sessions.length?sessions.map(s=>'<button class="line-item"'+action("detail",s.id)+'><span class="sport-icon '+esc(s.sport)+'">'+ic(s.sport)+'</span><span><strong>'+esc(s.title)+'</strong><small>'+esc(dateStamp(s.startMs))+' · '+esc(sports[s.sport]||s.sport)+'</small><small>'+time(s.activeMs)+(s.avgHr!=null?' · '+s.avgHr+' bpm':'')+(s.kcal!=null?' · ~'+s.kcal+' kcal':'')+'</small></span>'+ic("arrow")+'</button>').join(""):'<div class="empty"><strong>No workouts recorded yet</strong>Finished workouts will appear here.</div>')+'</div>';
  }
  function mountProgress() {
    const box=document.createElement("details");box.className="panel analysis-details";box.innerHTML='<summary>Progress & comparisons</summary><div></div>';
    main.querySelector(".history-grid > .stack").append(box);
    box.ontoggle=()=>{if(box.open&&!box.lastElementChild.children.length)A.progress(box.lastElementChild,sessions,P,loadSeries);};
  }
  function detailView() {
    detail=rec("detail",{id:detailId,pagedChart:true,zoneProfiles:P.zoneProfiles()}).session;if(!detail){detailId=null;historyView();return;}
    const s=detail,c=s.config||{}, partial=s.calorieMethod==="hr"&&s.calorieCoverageMs<s.activeMs;
    const onboard=s.entryType==="h10-memory";
    main.innerHTML='<section class="record-detail stack">'+button("nav",ic("back")+"All workouts","text-action","history")+'<div class="masthead"><div><p class="kicker">'+esc(dateStamp(s.startMs))+'</p><h1>'+esc(s.title)+'</h1><p class="cue">'+esc(sports[s.sport]||s.sport)+' · '+(s.manual?"Manual entry":onboard?"H10 memory":"Polar H10 live")+'</p></div></div>'+
      '<section class="panel stack"><div class="stats">'+metric(time(s.activeMs),"Active time")+metric(s.avgHr??"—","Average bpm")+metric(s.maxHr??"—","Maximum bpm")+'</div><p class="subtext">Elapsed '+time(s.elapsedMs)+' · '+(s.kcal!=null?"~"+s.kcal+" kcal":"— kcal")+' · '+esc(s.calorieMethod==="off"?"estimates off":s.calorieMethod+" estimate")+(partial?" · partial":"")+'</p>'+button("calories","Calculation details","text-action")+'</section>'+
      '<section class="panel">'+(s.manual?'<h2>Heart rate</h2><p class="cue">No sensor recording.</p>':HeartChart.markup())+'<p class="cue">Valid coverage '+time(s.coverageMs)+' · Missing '+time(s.missingMs)+'</p>'+
      (s.gaps?.length?'<details><summary>Recording events ('+s.gaps.length+')</summary><ul class="row-list">'+s.gaps.map(g=>'<li><span>'+esc(cap((g.reason||"Acquisition break").replaceAll("_"," ")))+'</span><span>'+esc(g.untilHostUtcMs?time(Math.max(0,g.untilHostUtcMs-g.hostUtcMs)):time(g.activeMs))+'</span></li>').join("")+'</ul></details>':"")+'</section>'+
      '<section class="panel stack"><h2>Time at HR intensity</h2><small>'+esc(s.reclassifiedZones?"Reclassified using selected profile":s.zoneNote)+' · '+esc((A.readProfile(s).bounds||[]).map(x=>x??"—").join(" / "))+' bpm</small><div>'+intensity(s)+'</div><p class="subtext">Unclassified '+time(s.reclassifiedZones?.unclassifiedMs??s.unclassifiedMs)+'</p>'+
      (!s.manual&&s.coverageMs>0?button(s.reclassifiedZones?"originalZones":"chooseZones",s.reclassifiedZones?"Use original zones":"Reclassify with a current profile","quiet"):"")+
      '<details><summary>Workout targets</summary><p>Planned · '+esc(c.target?.resolved?target(c.target):["No target",c.target?.cue].filter(Boolean).join(" · "))+'</p>'+
      (s.targetChanges||[]).map(e=>'<p>'+time(e.elapsedMs)+' · '+esc(e.choice==="planned"?"Return to plan":target(e.target))+'</p>').join("")+
      (s.timeInTargetMs||c.target?.resolved||s.targetChanges?.length?'<p>Time in effective targets · '+time(s.timeInTargetMs)+'</p>':"")+'</details></section>'+
      '<section class="panel stack"><div class="section-heading"><h2>Annotations</h2>'+button("addAnnotation","Add","text-action")+'</div>'+
      (s.annotations||[]).map(a=>'<div class="annotation-row"><span><strong>'+esc(a.label)+'</strong><small>'+time(a.startMs)+(a.endMs!=null?' – '+time(a.endMs):'')+'</small></span>'+button("editAnnotation","Edit","text-action",a.id)+button("removeAnnotationAsk","Remove","text-action",a.id)+'</div>').join("")+'</section>'+
      '<details class="panel analysis-details"><summary>Effort & context</summary>'+A.contextSummary(s)+(c.notes?'<p>Planned · '+esc(c.notes)+'</p>':"")+button("context","Edit details","secondary")+'</details>'+
      '<section class="panel stack"><h2>Export session</h2><div class="buttons">'+button("sessionExport","Summary JSON","secondary","summary")+button("sessionExport",onboard?"Sensor HR CSV":"HR & RR CSV","secondary","data")+(s.rawEcgBytes?button("sessionExport","Raw ECG CSV","secondary","ecg"):"")+'</div>'+(s.rawEcgBytes?button("deleteRawAsk","Delete raw ECG ("+Math.ceil(s.rawEcgBytes/1024)+" KB)","quiet"):"")+'</section>'+button("deleteAsk","Delete workout","quiet")+'</section>';
    if(!s.manual)updateChart(s,false);
  }
  function openExport() {
    const loaded=readHistory();
    openSheet("export","Export workouts","");
    WorkoutExports.mount(sheetBody,{
      sessions:loaded?sessions:null, today:P.today(), addDays:P.addDays,
      copy:device?.copyWorkoutReport ? text=>device.copyWorkoutReport(text) : null,
      saveText:device?.saveWorkoutReport ? text=>device.saveWorkoutReport(text) : null,
      download:scope=>rec("bulkExport",scope,true), progress:exportAll
    });
  }
  function logManual(item) {
    chosen=item;
    const lastHour=new Date(Date.now()-item.minutes*60000);
    const localTime=lastHour.toLocaleTimeString("en-GB",{timeZone:"Europe/Helsinki",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
    openSheet("logManual","Log a completed workout",'<form id="manual-form" class="stack"><strong>'+esc(item.title)+'</strong><label class="field">Date in Helsinki<input name="date" type="date" value="'+P.today(lastHour)+'" max="'+P.today()+'" required></label><label class="field">Start time in Helsinki<input name="time" type="time" value="'+esc(localTime)+'" required></label><label class="field">Active minutes<input name="minutes" type="number" min="1" max="1440" step="1" value="'+item.minutes+'" required></label>'+A.contextFields(item)+'<p class="subtext" id="manual-error" role="status"></p><button class="primary" type="submit">Save manual entry</button></form>');
    document.getElementById("manual-form").onsubmit=e=>{
      e.preventDefault();const f=e.currentTarget.elements;
      const local=P.localStart(f.date.value,f.time.value);
      if(!local?.startUtc){set("manual-error","That local time falls inside the spring clock change. Choose a time before or after it.");return;}
      const config=P.config({...item,date:f.date.value,time:f.time.value,minutes:Number(f.minutes.value),phases:[]});
      const context=A.readContext(sheetBody);if(!context)return;
      const result=rec("manualEntry",{config,startMs:Date.parse(local.startUtc),durationMin:Number(f.minutes.value),context,rpe:context.rpe??null,notes:context.notes||""});
      if(!result.ok){set("manual-error",result.error||"Open the Android app to log a completed workout.");return;}
      HistoryCalendar.reveal(f.date.value);
      closeSheet();detailId=result.session.id;render();window.scrollTo(0,0);
    };
  }
  function exportAll(share) {
    readHistory();const payload={schemaVersion:3,exportedAt:new Date().toISOString(),app:"KARPAASI",timeZone:"Europe/Helsinki",planner:P.exportData(),sessions};
    const json=JSON.stringify(payload,null,2);
    if(device)device.exportProgress(json,share);
    else {const a=document.createElement("a"),url=URL.createObjectURL(new Blob([json],{type:"application/json"}));a.href=url;a.download="karpaasi-progress-"+P.today()+".json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);}
    closeSheet();
  }
  function confirmBox(name,title,message,label) {openSheet(name,title,'<div class="stack"><p>'+esc(message)+'</p>'+button(name,label,"danger")+button("cancel","Cancel","secondary")+'</div>');}
  async function switchTarget(choice,min,max) {
    if(!workout)return;
    const r=await command("switchTarget",{id:workout.id,choice,min,max});
    if(r.ok){readLive();updateActive();if(sheet.open)closeSheet();}
  }
  function chooseCustom() {
    const last=(workout.targetChanges||[]).filter(t=>t.choice==="custom").at(-1)?.target||{};
    openSheet("customTarget","Custom cycling target",'<form class="stack" id="custom-target"><label class="field">Minimum bpm<input required type="number" name="min" min="1" max="300" value="'+esc(last.min??"")+'"></label><label class="field">Maximum bpm<input required type="number" name="max" min="1" max="300" value="'+esc(last.max??"")+'"></label><button class="primary">Use target</button></form>');
    document.getElementById("custom-target").onsubmit=e=>{e.preventDefault();const f=e.currentTarget.elements;switchTarget("custom",Number(f.min.value),Number(f.max.value));};
  }
  async function act(key,value) {
    switch(key) {
      case "nav":navigate(value);break;
      case "date":date=value;selectedId=null;todayView();break;
      case "tomorrow":date=plusDays(date,1);
      case "select":selectedId=value;todayView();window.scrollTo(0,0);break;
      case "sensor":preparingSensor=modal==="prepare";lastSensorHtml=sensorContent();openSheet("sensor","Polar H10",lastSensorHtml);break;
      case "androidSettings":device?.settings();break;
      case "bluetooth":device?.bluetooth();break;
      case "scan":device?.scan();break;
      case "stopScan":device?.stopScan();break;
      case "connect":device?.connect(value);break;
      case "disconnect":device?.disconnect();break;
      case "returnPrepare":prepare(chosen,selectedMode);break;
      case "prepare":prepare(chosen);break;
      case "customize":closeSheet();P.customize({...chosen,recordingMode:selectedMode},prepare);break;
      case "unplanned":P.openWorkoutPicker(item=>prepare(item));break;
      case "begin":await begin(false);break;
      case "beginMemory":{
        const cfg=P.config(chosen);cfg.recordingMode="h10-memory";cfg.rawEcg=false;
        pendingLaunch=true;closeSheet();memoryCommand("start",cfg);tab="today";render();break;
      }
      case "memoryInspect":case "memoryRetry":case "memorySync":
        closeSheet();pendingLaunch=true;memoryCommand({memoryInspect:"inspect",memoryRetry:"retry",memorySync:"sync"}[key]);tab="today";render();break;
      case "memoryFinish":
        openSheet("memoryFinish","Finish & sync",'<div class="stack"><p class="subtext">'+(connected()?"Stop recording on the H10 and download your session.":"Your phone is disconnected. The H10 keeps recording until it receives a stop command or you detach it from the strap.")+'</p>'+A.contextFields(memory.pending||{})+''+button("confirmMemoryFinish","Finish & sync","primary")+button("cancel","Keep recording","secondary")+'</div>');break;
      case "confirmMemoryFinish":{
        const context=A.readContext(sheetBody);if(!context)break;
        const args={context,notes:context.notes||"",rpe:context.rpe??null};
        closeSheet();memoryCommand("finish",args);render();break;
      }
      case "memoryAdopt":adoptMemory();break;
      case "memoryDismissAsk":confirmBox("memoryDismiss","Cancel start attempt?","KARPAASI will check the H10 before closing this attempt.","Check and cancel");break;
      case "memoryDismiss":closeSheet();memoryCommand("dismissUnstarted");render();break;
      case "clearMemoryAsk":confirmBox("clearMemory","Clear sensor copy?","KARPAASI will verify this sensor recording against the imported copy on your phone before clearing it.","Verify and clear");break;
      case "clearMemory":closeSheet();memoryCommand("clearImported",{exerciseId:memory.foreign?.exerciseId,sensorId:memory.foreign?.sensorId,confirmed:true});render();break;
      case "memoryBack":pendingLaunch=false;navigate("today");break;
      case "memoryStartAgain":pendingLaunch=false;prepare(chosen,"h10-memory");break;
      case "memorySaved":tab="history";detailId=value;render();window.scrollTo(0,0);break;
      case "manual":await begin(true);break;
      case "pause":if((await command(workout.paused?"resume":"pause")).ok){readLive();updateActive();}break;
      case "ecg":openEcg();break;
      case "switchTarget":{
        const prior=workout.targetChanges?.filter(e=>e.choice==="custom").at(-1)?.target;
        if(value==="custom"&&(!prior||workout.targetChanges.at(-1)?.choice==="custom"))chooseCustom();
        else await switchTarget(value,prior?.min,prior?.max);
        break;
      }
      case "markNow":if(workout)annotation(workout,{startMs:workout.elapsedMs});break;
      case "addAnnotation":annotation(detail,{startMs:0});break;
      case "editAnnotation":annotation(detail,detail.annotations.find(a=>a.id===value));break;
      case "removeAnnotationAsk":openSheet("removeAnnotation","Remove annotation?",'<div class="stack">'+button("removeAnnotation","Remove annotation","danger",value)+button("cancel","Keep annotation","secondary")+'</div>');break;
      case "removeAnnotation":if(rec("deleteAnnotation",{id:detailId,annotationId:value}).ok){closeSheet();detailView();}break;
      case "context": {
        openSheet("context","Effort & context",'<form id="workout-context" class="stack">'+A.contextFields(detail,false)+'<button class="primary">Save details</button></form>');
        document.getElementById("workout-context").onsubmit=e=>{e.preventDefault();const context=A.readContext(sheetBody);if(context&&rec("saveContext",{id:detailId,context}).ok){closeSheet();detailView();}};
        break;
      }
      case "chooseZones":{
        const profiles=P.zoneProfiles(),choices=Object.entries(profiles).filter(([,z])=>z.bounds?.length===4&&z.bounds.every(Number.isFinite));
        openSheet("chooseZones","Reclassify recorded heart rate",'<form id="reclassify" class="stack"><label class="field">Use current profile<select name="sport">'+choices.map(([key,z])=>'<option value="'+esc(key)+'" '+(key===detail.sport?'selected':'')+'>'+esc(sports[key]||key)+' · '+z.bounds.join(" / ")+'</option>').join("")+'</select></label><p class="subtext">Save a separate five-zone analysis for this workout. Your original summary remains available.</p><button class="primary">Calculate five zones</button></form>');
        document.getElementById("reclassify").onsubmit=e=>{e.preventDefault();const sport=e.currentTarget.elements.sport.value;if(profiles[sport]&&rec("reclassify",{id:detailId,profile:{...profiles[sport],sport}}).ok){closeSheet();detailView();}};
        break;
      }
      case "originalZones":if(rec("clearReclassification",{id:detailId}).ok)detailView();break;
      case "finish":openFinish();break;
      case "save":await finish();break;
      case "cancel":closeSheet();break;
      case "discardAsk":confirmBox("discard","Discard workout?","This will remove the active workout and its sensor data.","Discard workout");break;
      case "discard":if((await command("discard",{confirmed:true})).ok){closeSheet();readLive();render();}break;
      case "recover":if((await command("recover",{zoneProfiles:P.zoneProfiles()})).ok){readLive();render();toast("Recovered in pause. The interruption is marked in the recording.");}break;
      case "detail":detailId=value;render();window.scrollTo(0,0);break;
      case "historyMode":historyMode=value==="calendar"?"calendar":"list";localStorage.setItem("karpaasi.historyView",historyMode);showHistoryMode();break;
      case "cooper":P.addCooper();break;
      case "logManual":P.openWorkoutPicker(logManual);break;
      case "exportAll":openExport();break;
      case "sessionExport":rec("export",{id:detailId,kind:value,zoneProfiles:P.zoneProfiles()});break;
      case "deleteAsk":confirmBox("delete","Delete workout?","This will remove the saved workout and all of its sensor data.","Delete workout");break;
      case "deleteRawAsk":confirmBox("deleteRaw","Delete raw ECG?","Your workout summary and HR/RR data will stay available.","Delete raw ECG");break;
      case "delete":case "deleteRaw":if(rec(key==="delete"?"delete":"deleteEcg",{id:detailId,confirmed:true}).ok){if(key==="delete")detailId=null;closeSheet();render();}break;
      case "calories": {
        const s=detail,c=s.config?.calorie||{};
        openSheet("calories","Session energy",'<div class="stack"><p>'+esc(s.calorieMethod==="activity"?"Gross energy includes the resting component. MET × recorded weight (kg) × active hours.":s.calorieMethod==="hr"?"Keytel’s submaximal exercise equation estimates energy only during eligible steady aerobic HR coverage.":"Calorie estimates were switched off.")+'</p>'+
          (s.calorieMethod==="activity"?'<p>'+esc(c.description||c.label||"Activity")+' · '+esc(c.code||s.config.activityCode)+' · '+esc(c.met)+' MET · '+esc(s.config.profile.weightKg)+' kg</p>':"")+'<p class="subtext">'+esc(s.calorieVersion)+' · Estimable '+time(s.calorieCoverageMs)+' of '+time(s.activeMs)+'</p></div>');break;
      }
    }
  }
  document.addEventListener("click",async e=>{const b=e.target.closest("[data-action]");if(b && (main.contains(b)||sheet.contains(b)||b.closest("nav"))){b.disabled=true;try{await act(b.dataset.action,b.dataset.value);}finally{b.disabled=false;}}});
  document.addEventListener("plannerchange",()=>{if(tab!=="week"&&!workout&&!sheet.open)render();});
  document.addEventListener("karpaasiexport",openExport);
  document.addEventListener("karpaasimarkrange",e=>{const s=workout?.id===e.detail.id?workout:detail?.id===e.detail.id?detail:null;if(s){HeartChart.closeExpanded();annotation(s,{startMs:e.detail.startMs,endMs:e.detail.endMs});}});
  window.handleBack=()=>{if(P.closeTop?.())return true;if(sheet.open){closeSheet();return true;}if(HeartChart.closeExpanded())return true;if(pendingLaunch&&!memory.pending){pendingLaunch=false;navigate("today");return true;}if(detailId||tab==="sample"){navigate("history");return true;}if(tab!=="today"){navigate("today");return true;}return false;};
  function poll() {
    if(document.hidden)return;
    const now=Date.now();
    if(now-lastLiveCheck>=700){
      const prev=workout?.id, prevPaused=workout?.paused;
      const priorPending=memory.pending?.id, memoryKey=JSON.stringify([memory.sequence,memory.busy,memory.pending?.state,priorPending]);
      const oldLabel=signalLabel(), oldRecovery=recovery?.id;
      lastLiveCheck=now;readLive();
      const imported=memory.lastImportedId&&memory.lastImportedId!==lastMemoryCompletion;
      if(imported){
        lastMemoryCompletion=memory.lastImportedId;readHistory(true);
        const synced=sessions.find(s=>s.id===lastMemoryCompletion);
        if(synced && tab==="today")HistoryCalendar.reveal(P.today(new Date(synced.startMs)));
        if(tab==="history" && !detailId && !sheet.open)historyView();
      }
      if(!memory.pending&&(imported||priorPending)){
        pendingLaunch=false;
        if(tab==="today"){
          if(imported||priorPending===lastMemoryCompletion){tab="history";detailId=lastMemoryCompletion;}
          render();
        }
      }
      if(tab==="today" && (prev!==workout?.id||oldRecovery!==recovery?.id))render();
      else if(workout && tab==="today")updateActive();
      else if(tab==="today"&&(memory.pending||pendingLaunch)){
        if(memoryKey!==JSON.stringify([memory.sequence,memory.busy,memory.pending?.state,memory.pending?.id])||oldLabel!==signalLabel())memoryView();
        if(memory.pending?.startConfirmedMs)set("memory-clock",time((memory.pending.finishRequestedMs||now)-memory.pending.startConfirmedMs));
      }
      if(modal==="ecg"&&prevPaused!==workout?.paused)device?.ecg(!workout?.paused);
      if(oldLabel!==signalLabel()){const p=document.getElementById("sensor-pill");if(p)p.innerHTML=pill();}
      if(modal==="sensor"){const html=sensorContent();if(html!==lastSensorHtml){sheetBody.innerHTML=html;lastSensorHtml=html;}}
      const today=P.today();if(lastCalendarDay!==today){if(date===lastCalendarDay)date=today;lastCalendarDay=today;if(tab==="today"&&!workout&&!sheet.open)render();}
    }
    drawEcg();
  }
  document.addEventListener("visibilitychange",()=>{if(modal==="ecg")device?.ecg(!document.hidden&&!workout?.paused);if(!document.hidden)poll();});
  readLive();lastMemoryCompletion=memory.lastImportedId;readHistory(true);render();setInterval(poll,220);
})();
