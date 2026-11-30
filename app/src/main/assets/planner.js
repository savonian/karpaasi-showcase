/* Local training plan. Recurrences use Helsinki calendar dates and a Monday identity,
   so editing a time or crossing a clock change never changes the recording link. */
(() => {
  "use strict";
  const KEY = "karpaasi.planner.v1", ZONE = "Europe/Helsinki";
  const zones = Object.freeze(["PK1","PK2","VK1","VK2","MK"]);
  const zoneDescriptions = ["Very easy aerobic / recovery","Comfortable aerobic endurance","Controlled tempo","Harder tempo / near-threshold","High intensity"];
  const defaultBounds=[125,140,155,170];
  const sourceNames={estimated:"Estimated",user:"User-entered",measured:"Test-based",unspecified:"Source unrecorded"};
  const sources={estimated:"Estimated zones",user:"User-entered zones",measured:"Test-based zones",unspecified:"Source unrecorded",mixed:"Mixed boundary sources"};
  const recordingModes = {live:"Live","h10-memory":"H10 memory"};
  const defaultMode = sport => sport === "tennis" ? "h10-memory" : "live";
  const sports = {cycling:"Indoor cycling", tennis:"Tennis", strength:"Strength", running:"Running", skiing:"Cross-country skiing", mobility:"Mobility"};
  const statuses = {planned:"Planned", tentative:"Tentative", optional:"Optional", skipped:"Skipped", completed:"Completed"};
  const placements = {morning:"Morning", afternoon:"Afternoon", evening:"Evening", anytime:"Any time"};
  const copy = value => JSON.parse(JSON.stringify(value));
  const uid = () => typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() :
    Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
  const helsinkiDate = new Intl.DateTimeFormat("en-CA", {timeZone:ZONE, year:"numeric",month:"2-digit",day:"2-digit"});
  const helsinkiClock = new Intl.DateTimeFormat("en-GB",{timeZone:ZONE,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  function today(instant = new Date()) {
    const parts = Object.fromEntries(helsinkiDate.formatToParts(instant).map(p => [p.type,p.value]));
    return [parts.year, parts.month, parts.day].join("-");
  }
  // UTC is used only for arithmetic on date labels, never to interpret a local appointment.
  const utcDate = date => new Date(date + "T12:00:00Z");
  function addDays(date, count) {
    const d = utcDate(date);
    d.setUTCDate(d.getUTCDate() + count);
    return d.toISOString().slice(0,10);
  }
  const monday = date => addDays(date, -((utcDate(date).getUTCDay() + 6) % 7));
  const delta = (a,b) => Math.round((utcDate(a) - utcDate(b)) / 86400000);
  const dateLabel = (date, opt) => utcDate(date).toLocaleDateString("en-GB", {...opt,timeZone:"UTC"});
  function localClock(epoch) {
    const v=Object.fromEntries(helsinkiClock.formatToParts(epoch).map(p=>[p.type,p.value]));
    return {date:[v.year,v.month,v.day].join("-"),time:v.hour+":"+v.minute};
  }
  function localStart(date,time) {
    if(!time || !date) return null;
    const wall=Date.parse(date+"T"+time+"Z");
    if(!Number.isFinite(wall)) return null;
    const offsets=new Set();
    for(const hours of [-36,36]) {
      const point=wall+hours*3600000, v=localClock(point);
      offsets.add(Date.parse(v.date+"T"+v.time+"Z")-point);
    }
    const candidates=[...offsets].map(offset=>wall-offset).sort((a,b)=>a-b).filter(epoch=>{
      const local=localClock(epoch);return local.date===date && local.time===time;
    });
    return {timeZone:ZONE,localDate:date,localTime:time,status:!candidates.length?"clock-gap":candidates.length===2?"first-of-two":"unique",
      startUtc:candidates.length?new Date(candidates[0]).toISOString():null};
  }
  const zone = (from="PK1",to="PK2",cue="Easy, comfortable conversation") => ({type:"zone",from,to,cue});
  const effort = cue => ({type:"effort",cue});
  const phase = (name,minutes,target) => ({name,minutes,repeat:1,target});
  const definitions = {
    bike:["Easy bike","cycling",60,zone(),"01200"],
    long:["Longer easy ride","cycling",75,zone(),"01200"],
    recoveryRide:["Recovery ride","cycling",30,zone("PK1","PK1","Very easy spin"),"01200"],
    easy:["Easy tennis","tennis",60,effort("Easy technical practice"),"15695"],
    mate:["Tennis with a mate","tennis",60,effort("Variable intensity"),"15675"],
    coaching:["Tennis coaching","tennis",60,effort("Easy practice"),"15695"],
    points:["Points & match practice","tennis",60,effort("Harder points and match play"),"15675"],
    match:["Tennis competition","tennis",90,effort("Competition · variable intensity"),"15676"],
    push:["Push","strength",50,effort("Strength-focused"),"02054"],
    pull:["Pull","strength",50,effort("Strength-focused"),"02054"],
    legs:["Legs","strength",50,effort("Strength-focused"),"02054"],
    mobility:["Mobility","mobility",10,effort("Gentle mobility"),"02101"],
    run:["Run","running",30,effort("Self-selected effort"),"12020"],
    ski:["Cross-country ski","skiing",45,effort("Self-selected effort"),"19080"]
  };
  function template(key) {
    const [title,sport,minutes,target,activityCode] = definitions[key];
    const phases = sport === "cycling" ? [phase("Warm-up",5,effort("Gentle spin")),phase("Main ride",minutes-10,{type:"inherit"}),phase("Cooldown",5,effort("Gentle spin"))] : [];
    return {template:key,title,sport,minutes,target:copy(target),activityCode,phases,steady:false,recordingMode:defaultMode(sport),
      date:today(),placement:"anytime",time:"",status:"planned",notes:""};
  }
  function templates() { return Object.keys(definitions).map(template); }
  const startingZone = () => ({bounds:[...defaultBounds],max:null,source:"estimated",boundarySources:defaultBounds.map(()=>"estimated"),
    measuredThresholds:{aerobicBpm:null,anaerobicBpm:null,date:null},date:today(),changedAt:new Date().toISOString(),version:1});
  function migrateTarget(target) {
    if (target?.type!=="zone") return;
    const to=target.to || target.from;
    if (target.from==="PK" || target.from==="VK") target.from+="1";
    target.to=to==="PK" || to==="VK" ? to+"2" : to;
  }
  function migrateItem(item) {
    if (!item) return;
    item.recordingMode ??= defaultMode(item.sport);
    migrateTarget(item.target);
    for (const p of item.phases || []) {
      migrateTarget(p.target);
      if (p.recovery) migrateTarget(p.recovery.target);
    }
  }
  function profileSource(bounds,boundarySources) {
    const present=new Set(boundarySources.filter((_,i)=>bounds[i]!=null));
    return present.size===1 ? [...present][0] : present.size ? "mixed" : "unspecified";
  }
  function migrateZone(old) {
    const preset=startingZone();
    if (!old) return preset;
    const indices=old.bounds?.length===2 ? [null,0,null,1] : [0,1,2,3];
    const bounds=indices.map(i=>i==null ? null : old.bounds?.[i] ?? null);
    const boundarySources=indices.map((i,k)=>{
      if (bounds[k]==null) return null;
      const raw=old.boundarySources?.[i] || old.source;
      return {test:"measured",provisional:"estimated"}[raw] || (Object.hasOwn(sourceNames,raw)?raw:"unspecified");
    });
    // The old editor enforced ordering. Keep a malformed legacy profile available for repair.
    // Only supply an estimate if it fits the user's surrounding saved transitions.
    function estimate(i,bpm) {
      if (bounds[i]!=null || !Number.isInteger(bpm) || bpm<1 || bpm>300) return;
      if (bounds.some((other,j)=>other!=null && (j<i ? other>=bpm : other<=bpm))) return;
      bounds[i]=bpm;boundarySources[i]="estimated";
    }
    estimate(1,140);estimate(3,170);
    if (bounds[1]!=null) estimate(0,Math.max(1,bounds[1]-15));
    if (bounds[1]!=null && bounds[3]!=null) estimate(2,Math.round((bounds[1]+bounds[3])/2));
    return {...preset,...old,bounds,boundarySources,source:profileSource(bounds,boundarySources),
      migratedAt:preset.changedAt,version:(old.version || 0)+1};
  }
  function migratePlanner(value) {
    if (value.schemaVersion>=3) return value;
    const next=copy(value);
    for (const sport of new Set([...Object.keys(sports),...Object.keys(next.zones)])) next.zones[sport]=migrateZone(next.zones[sport]);
    next.profile.birthYear ??= null;
    next.profile.sex ??= null;
    next.profile.estimatedMaxHr ??= null;
    next.profile.trainingBackground ??= "";
    next.profile.zoneAlertSeconds ??= 20;
    for (const rule of next.rules) for (const v of rule.versions) migrateItem(v.item);
    for (const item of [...Object.values(next.exceptions),...Object.values(next.singles),...next.customTemplates]) migrateItem(item);
    next.schemaVersion=3;
    return next;
  }
  function seed() {
    return {schemaVersion:3,timeZone:ZONE,rules:[],exceptions:{},singles:{},customTemplates:[],weights:[],cooper:[],
      zones:Object.fromEntries(Object.keys(sports).map(s=>[s,startingZone()])),
      profile:{name:"Athlete",heightCm:null,weightKg:null,age:null,birthYear:null,sex:null,restHr:null,maxHr:null,estimatedMaxHr:null,
        goals:"",trainingBackground:"",keepAwake:false,zoneAlerts:false,zoneAlertSeconds:20,calorieMode:"activity"}};
  }
  let state;
  const saved = localStorage.getItem(KEY);
  if (saved === null) { state = seed(); localStorage.setItem(KEY, JSON.stringify(state)); }
  else {
    const prior=JSON.parse(saved);
    state=migratePlanner(prior);
    if (state!==prior) localStorage.setItem(KEY,JSON.stringify(state));
  }
  let weekView = null, selectedWeek = monday(today());
  function persist() {
    localStorage.setItem(KEY, JSON.stringify(state));
    if (weekView && weekView.isConnected) renderWeek(weekView);
    if (typeof document !== "undefined") document.dispatchEvent(new Event("plannerchange"));
  }
  function cleanItem(item) {
    const result = copy(item);
    for (const k of ["id","planId","ruleId","anchor","date"]) delete result[k];
    return result;
  }
  function independent(item) {
    const result=copy(item);
    delete result.attachedTo;delete result.parentRuleId;delete result.parentAnchorOffset;delete result.attachedStartUtc;
    return result;
  }
  function version(rule, anchor) { return rule.versions.filter(v => v.from <= anchor).slice(-1)[0]; }
  function baseItem(rule,anchor) {
    const v = version(rule,anchor);
    if (!v || !v.item) return null;
    const item = {...copy(v.item),id:rule.id+"@"+anchor,ruleId:rule.id,anchor,date:addDays(anchor,v.offset)};
    if (item.parentRuleId) item.attachedTo=item.parentRuleId+"@"+addDays(anchor,item.parentAnchorOffset);
    return item;
  }
  function afterParent(item,parent) {
    if (!parent) return null;
    const attached={...item,date:parent.date,placement:parent.placement,time:""};
    delete attached.attachedStartUtc;
    if (parent.time) {
      const start=localStart(parent.date,parent.time);
      if(start?.startUtc) {
        const end=Date.parse(start.startUtc)+parent.minutes*60000;
        Object.assign(attached,localClock(end),{attachedStartUtc:new Date(end).toISOString()});
      }
    }
    if(parent.status==="skipped") attached.status="skipped";
    return attached;
  }
  function plannedStart(item) {
    const start=localStart(item.date,item.time);
    if(start?.startUtc && item.attachedTo && item.attachedStartUtc && start.startUtc!==item.attachedStartUtc)
      return {...start,startUtc:item.attachedStartUtc,status:start.status==="first-of-two"?"second-of-two":start.status};
    return start;
  }
  function lookup(id) {
    if (!id) return null;
    let item;
    if (Object.hasOwn(state.exceptions,id)) item=copy(state.exceptions[id]);
    else if (state.singles[id]) item=copy(state.singles[id]);
    else {
      const [key,anchor] = id.split("@"), rule = state.rules.find(r => r.id === key);
      item=rule && anchor ? baseItem(rule,anchor) : null;
    }
    return item?.attachedTo ? afterParent(item,lookup(item.attachedTo)) : item;
  }
  function regularDay(date) {
    const result = [];
    for (const rule of state.rules) {
      for (const v of rule.versions) {
        if (!v.item || v.item.attachedTo) continue;
        const anchor = addDays(date, -v.offset);
        if (anchor !== monday(anchor) || version(rule,anchor) !== v) continue;
        const item = baseItem(rule,anchor);
        if (!Object.hasOwn(state.exceptions,item.id)) result.push(item);
      }
    }
    for (const item of [...Object.values(state.exceptions),...Object.values(state.singles)]) {
      if (item && !item.attachedTo && item.date === date) result.push(copy(item));
    }
    return result;
  }
  function day(date = today()) {
    const result=regularDay(date);
    const linkedEntries=[...Object.values(state.singles),...Object.values(state.exceptions)].filter(x=>x?.attachedTo);
    const linkedRules=state.rules.filter(r=>r.versions.some(v=>v.item?.parentRuleId));
    if(linkedEntries.length || linkedRules.length) {
      // A session can end on its own date or on the following day.
      const parents=[...result,...regularDay(addDays(date,-1))];
      for(const parent of parents) {
        const children=linkedEntries.filter(x=>x.attachedTo===parent.id);
        for(const rule of linkedRules) {
          for(const v of rule.versions) {
            if(!parent.ruleId || v.item?.parentRuleId!==parent.ruleId) continue;
            const anchor=addDays(parent.anchor,-v.item.parentAnchorOffset);
            if(version(rule,anchor)!==v || Object.hasOwn(state.exceptions,rule.id+"@"+anchor)) continue;
            children.push(baseItem(rule,anchor));
          }
        }
        for(const child of children) {
          const attached=afterParent(copy(child),parent);
          if(attached.date===date) result.push(attached);
        }
      }
    }
    const slot = x => x.time || ({morning:"08:00",afternoon:"14:00",evening:"18:00",anytime:"23:59"})[x.placement];
    const groupTitle=x=>x.attachedTo ? lookup(x.attachedTo)?.title || x.title : x.title;
    return result.sort((a,b) => slot(a).localeCompare(slot(b)) || groupTitle(a).localeCompare(groupTitle(b))
      || Number(!!a.attachedTo)-Number(!!b.attachedTo) || a.title.localeCompare(b.title));
  }
  const week = date => Array.from({length:7},(_,index) => day(addDays(monday(date || today()),index)));
  function setVersion(existing, value) {
    const rule = state.rules.find(r => r.id === existing.ruleId);
    rule.versions = rule.versions.filter(v => v.from < existing.anchor);
    rule.versions.push({from:existing.anchor,offset:value ? delta(value.date,existing.anchor) : 0,item:value ? cleanItem(value) : null});
    // A future edit preserves explicit exceptions. A cancellation also removes
    // outstanding exceptions for this series while retaining completed calendar entries.
    if (value === null) {
      for (const [id,exception] of Object.entries(state.exceptions)) {
        if (id.startsWith(rule.id+"@") && id.split("@")[1]>=existing.anchor && exception?.status!=="completed")
          delete state.exceptions[id];
      }
    }
    delete state.exceptions[existing.id];
  }
  function put(item, scope="once") {
    const existing = lookup(item.id);
    if(item.attachedTo && (scope==="weekly" || scope==="future")) {
      const parent=lookup(item.attachedTo);
      if (!parent?.ruleId) throw Error("A weekly attachment needs a recurring parent. Unlink it to repeat independently.");
      item={...item,parentRuleId:parent.ruleId,parentAnchorOffset:delta(parent.anchor,existing?.anchor || monday(item.date))};
    }
    if (existing?.ruleId) {
      if (scope === "future" && item.status==="completed") {
        const rule=state.rules.find(r=>r.id===existing.ruleId);
        const status=version(rule,existing.anchor)?.item?.status || "planned";
        setVersion(existing,{...item,status:status==="completed"?"planned":status});
        state.exceptions[existing.id]=copy(item);
      } else if (scope === "future") setVersion(existing,item);
      else state.exceptions[item.id] = copy(item);
    } else if (!existing && scope === "weekly") {
      const anchor = monday(item.date), key = uid();
      state.rules.push({id:key,versions:[{from:anchor,offset:delta(item.date,anchor),item:cleanItem(item)}]});
      return key+"@"+anchor;
    } else {
      const key = existing?.id || uid();
      state.singles[key] = {...cleanItem(item),date:item.date,id:key};
      return key;
    }
    return existing.id;
  }
  function remove(item,scope="once") {
    if (item.ruleId && scope === "future") setVersion(item,null);
    else if (item.ruleId) state.exceptions[item.id] = null;
    else delete state.singles[item.id];
  }
  function weekendReplacement(item) {
    if(item.sport!=="tennis" || item.status!=="planned" || !item.date || delta(item.date,monday(item.date))<5) return null;
    const weekend=lookup("weekend@"+monday(item.date));
    return weekend && weekend.id!==item.id && weekend.sport==="cycling" && weekend.status==="optional" ? weekend : null;
  }
  function saveWorkout(next,scope) {
    const previous=lookup(next.id);
    if(previous && ["mid-mate","mid-bike"].includes(previous.ruleId) && previous.date!==next.date && previous.placement==="morning" && next.placement==="morning") {
      const mate=previous.ruleId==="mid-mate";
      const peer=lookup((mate?"mid-bike":"mid-mate")+"@"+previous.anchor);
      if(peer && peer.date===next.date) {
        if(peer.status==="completed") throw Error("The other morning session is already completed. Choose another date.");
        peer.date=previous.date;
        if(mate && ["Easy bike before push","Easy bike"].includes(peer.title))
          peer.title=utcDate(peer.date).getUTCDay()===3?"Easy bike before push":"Easy bike";
        if(!mate && ["Easy bike before push","Easy bike"].includes(next.title))
          next.title=utcDate(next.date).getUTCDay()===3?"Easy bike before push":"Easy bike";
        put(peer,scope);
      }
    }
    const replacement=weekendReplacement(next);
    if(replacement && !previous) {
      return put({...replacement,...cleanItem(next),date:next.date},scope==="weekly"?"future":"once");
    }
    if(replacement) remove(replacement,scope==="future"?"future":"once");
    return put(next,scope);
  }
  function setMateDay(anchor,dayIndex) {
    anchor = monday(anchor);
    const mate = lookup("mid-mate@"+anchor), bike = lookup("mid-bike@"+anchor);
    if (!mate || !bike || [mate,bike].some(i => i.status === "completed")) return false;
    mate.date = addDays(anchor,dayIndex);
    bike.date = addDays(anchor,dayIndex === 2 ? 4 : 2);
    if (["Easy bike before push","Easy bike"].includes(bike.title))
      bike.title = dayIndex === 4 ? "Easy bike before push" : "Easy bike";
    put(mate); put(bike); persist();
    return true;
  }
  function replace(item,key,status) {
    const next = {...item,...template(key),date:item.date,placement:item.placement,time:item.time,status};
    put(next); persist();
  }
  function complete(id) {
    const item = lookup(id);
    if (item && item.status !== "completed") {
      put({...independent(item),status:"completed"});persist();
    }
  }
  function validateBounds(bounds,max) {
    if (bounds.length!==4 || bounds.some(v=>v==null)) return false;
    let previous = 0;
    for (const n of bounds) {
      if (!Number.isInteger(n) || n <= previous || n > 300) return false;
      previous = n;
    }
    return max == null || (Number.isInteger(max) && max <= 300 && max > 0);
  }
  function zoneAt(bpm,bounds) {
    if (!(bpm>0) || !Array.isArray(bounds)) return null;
    const labels=bounds.length===2 ? ["PK","VK","MK"] : zones;
    if (labels.length!==bounds.length+1) return null;
    let prior=0;
    for(const edge of bounds) {
      if(edge==null) continue;
      if(!Number.isInteger(edge) || edge<=prior) return null;
      prior=edge;
    }
    for(let i=0;i<labels.length;i++){
      if ((i===0 || (bounds[i-1]!=null && bpm>=bounds[i-1])) &&
          (i===bounds.length || (bounds[i]!=null && bpm<bounds[i]))) return labels[i];
    }
    return null;
  }
  function resolve(raw,zp) {
    const t = {...(raw || {type:"none"})};
    migrateTarget(t);
    if (t.type === "zone") {
      const lo = zones.indexOf(t.from), hi = zones.indexOf(t.to || t.from);
      const b = zp?.bounds?.length===2 ? [null,zp.bounds[0],null,zp.bounds[1]] : zp?.bounds || defaultBounds;
      t.min = lo <= 0 ? null : b[lo-1];
      t.max = hi < 0 || hi===4 || b[hi] == null ? null : b[hi]-1;
      t.resolved = lo >= 0 && hi >= lo && (lo === 0 || t.min != null) && (hi===4 || t.max != null) &&
        (t.min != null || t.max != null) && (t.min==null || t.max==null || t.min<=t.max);
    } else if (t.type === "custom") {
      t.resolved = Number.isInteger(t.min) && Number.isInteger(t.max) && t.min > 0 && t.min <= t.max;
    } else { t.resolved=false; t.min=null; t.max=null; }
    t.minBpm = t.resolved ? t.min : null; t.maxBpm = t.resolved ? t.max : null;
    return t;
  }
  function range(t) {
    if (!t.resolved) return "bpm not configured";
    if (t.min == null) return "≤ "+t.max+" bpm";
    if (t.max == null) return "≥ "+t.min+" bpm";
    return t.min+"–"+t.max+" bpm";
  }
  function targetLabel(item) {
    const t = resolve(item.target,state.zones[item.sport]);
    const label = t.type === "zone" ? (t.from === t.to || !t.to ? t.from : t.from+"–"+t.to) : "";
    return [label,t.cue,["zone","custom"].includes(t.type) ? range(t) : ""].filter(Boolean).join(" · ") || "No HR target";
  }
  const activity = {
    cycling:[["01200",6.8,"Stationary cycling, general"],["01210",3.5,"Stationary cycling, 25–30 W"],["01214",4,"Stationary cycling, 50 W"],["01216",5,"Stationary cycling, 60 W"],["01218",5.8,"Stationary cycling, 70–80 W"],["01220",6,"Stationary cycling, 90–100 W"],["01224",6.8,"Stationary cycling, 101–125 W"],["01228",8,"Stationary cycling, 126–150 W"]],
    tennis:[["15695",5,"Hitting balls, moderate non-game practice"],["15675",6.8,"Tennis, moderate effort"],["15676",8,"Competitive tennis"]],
    strength:[["02054",3.5,"Multiple resistance exercises, 8–15 reps"],["02056",3,"General body-weight resistance exercise"]],
    mobility:[["02101",2.3,"Mild stretching"],["02175",2.3,"General yoga"]],
    running:[["12020",7.5,"Self-paced jogging"],["12010",6,"Walking and jogging, jog under 10 min"]],
    skiing:[["19080",6.8,"Easy cross-country skiing"],["19090",8.5,"Moderate cross-country skiing"],["19100",11.3,"Brisk cross-country skiing"]]
  };
  const activitySources = {cycling:"bicycling",tennis:"sports",strength:"conditioning-exercise",mobility:"conditioning-exercise",running:"running",skiing:"winter-activities"};
  function config(item) {
    const result = copy(item), zp = copy(state.zones[item.sport] || startingZone());
    const target = resolve(item.target,zp);
    const phases = [], blocks = copy(item.phases || []);
    function add(p, recovery=false) {
      const t = !p.target || p.target.type === "inherit" ? target : resolve(p.target,zp);
      phases.push({name:p.name,minutes:p.minutes,durationSec:Math.round(p.minutes*60),target:copy(t),repeat:1,
        allowAlerts:!recovery && !/warm[- ]?up|cool[- ]?down|recovery/i.test(p.name)});
    }
    for (const p of blocks) {
      for (let i=0;i<(p.repeat || 1);i++) { add(p); if (p.recovery?.minutes > 0) add(p.recovery,true); }
    }
    const [code,met,description] = (activity[item.sport] || []).find(a => a[0] === item.activityCode) || (activity[item.sport] || [])[0] || ["",null,""];
    const aerobic = ["cycling","running"].includes(item.sport);
    const mode = state.profile.calorieMode === "hr" && (!aerobic || !item.steady) ? "activity" : state.profile.calorieMode;
    return {...result,schemaVersion:3,recordingMode:item.recordingMode || defaultMode(item.sport),timeZone:ZONE,scheduledStart:plannedStart(item),planId:item.id && lookup(item.id) ? item.id : null,
      target,rawEcg:false,manual:false,profile:copy(state.profile),zoneProfile:zp,zoneBoundaries:zp.bounds,
      zoneAlerts:state.profile.zoneAlerts,zoneAlertSeconds:state.profile.zoneAlertSeconds,phases,phaseBlocks:blocks,activityCode:code,calorieMethod:mode,
      calorie:{mode,code,met,description,steady:!!item.steady,source:"2024 Adult Compendium of Physical Activities",
        sourceUrl:"https://pacompendium.com/"+activitySources[item.sport]+"/"}};
  }
  const esc = value => String(value ?? "").replace(/[&<>"']/g,c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const options = (items,selected) => Object.entries(items).map(([v,l]) =>
    '<option value="'+esc(v)+'"'+(String(selected) === v ? ' selected' : '')+'>'+esc(l)+'</option>').join("");
  function field(label,name,value,type="text",attrs="") {
    return '<label class="kp-field"><span>'+esc(label)+'</span><input type="'+type+'" name="'+esc(name)+'" value="'+esc(value)+'" '+attrs+'></label>';
  }
  function select(label,name,labels,value) {
    return '<label class="kp-field"><span>'+esc(label)+'</span><select name="'+esc(name)+'" aria-label="'+esc(label)+'">'+options(labels,value)+'</select></label>';
  }
  function area(label,name,value,placeholder="") {
    return '<label class="kp-field"><span>'+esc(label)+'</span><textarea name="'+name+'" rows="3" placeholder="'+esc(placeholder)+'">'+esc(value)+'</textarea></label>';
  }
  function check(label,name,value) {
    return '<label class="kp-check"><input type="checkbox" name="'+name+'"'+(value?' checked':'')+'><span>'+esc(label)+'</span></label>';
  }
  function button(label,action,cls="") {
    return '<button type="button" class="kp-btn '+cls+'" data-act="'+esc(action)+'">'+esc(label)+'</button>';
  }
  const submit = title => '<p class="kp-error" role="alert" hidden></p><button type="submit" class="kp-btn kp-main">'+esc(title)+'</button>';
  const icons = {
    left:"m14 6-6 6 6 6",right:"m9 6 6 6-6 6",plus:"M12 5v14m-7-7h14",close:"m6 6 12 12m0-12L6 18",
    cycling:"M4 14a4 4 0 1 0 0.1 0M17 14a4 4 0 1 0 0.1 0M5 17l4-7h4l-3 7H5l6-10m4-1h3l2 11M8 7h4",
    tennis:"M7 13c-2-3-1-6 2-9 3-3 7-3 9-1s2 6-1 9-7 4-10 1Zm1 1-6 7m1-4 2 2m4-14 7 7m-4-9 6 6M7 9l6 5",
    strength:"m3 9 4-4m-5 7 8-8m-6 11 8-8m0 10 8-8m-6 11 8-8m-5 9 4-4M8 9l7 7",
    running:"m5 21 5-7 4 2 2 5m-3-15 2 5 5 1M4 12l5-2 3-4m-2 8 4-5m1-7a1.5 1.5 0 1 1-.1 0",
    skiing:"M3 20h14l4-2M2 17l12 1 5-2M6 17l4-4 3-6 3 4 4 1M10 13l5 1 3 4M9 7l-4 8m11-4-2 9m0-17a1.5 1.5 0 1 1-.1 0",
    mobility:"M3 18c3 0 6-3 9-8 2 5 5 8 9 8M7 21h10M5 9c3 1 5 1 7-1 2 2 5 2 7 1m-7-7a2 2 0 1 1-.1 0"
  };
  const icon = key => '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="'+icons[key]+'"/></svg>';
  function iconButton(label,action,key) {
    return '<button type="button" class="kp-icon" aria-label="'+esc(label)+'" data-act="'+esc(action)+'">'+icon(key)+'</button>';
  }
  const dialogs = [];
  function leaveDialog(dialog,next) {
    const leave=()=>{dialog.close();if(next)next();};
    if(dialog.dataset.dirty==="yes") confirmAction("Discard unsaved edits?","Your edits are still in the form. Choose Cancel to keep editing.","Discard edits",leave);
    else leave();
  }
  function modal(title,html) {
    const dialog = document.createElement("dialog");
    dialog.className = "kp-dialog";
    dialog.setAttribute("aria-label",title);
    dialog.innerHTML = '<header class="kp-modal-head"><h2>'+esc(title)+'</h2>'+iconButton("Close","close","close")+'</header><div class="kp-modal-body">'+html+'</div>';
    document.body.append(dialog);
    dialogs.push(dialog);
    dialog.addEventListener("close",() => {
      const i = dialogs.indexOf(dialog);
      if (i >= 0) dialogs.splice(i,1);
      dialog.remove();
    },{once:true});
    dialog.querySelector('[data-act="close"]').onclick = () => leaveDialog(dialog);
    dialog.addEventListener("cancel",event=>{event.preventDefault();leaveDialog(dialog);});
    for(const name of ["input","change"]) dialog.addEventListener(name,event=>{
      if(event.target.closest("form")) dialog.dataset.dirty="yes";
    });
    dialog.showModal();
    return dialog;
  }
  function closeTop() {
    const dialog = dialogs.filter(d => d.open).slice(-1)[0];
    if (!dialog) return false;
    leaveDialog(dialog); return true;
  }
  function onAction(root,fn) {
    root.addEventListener("click",event => {
      const el = event.target.closest("[data-act]");
      if (el && root.contains(el) && el.dataset.act !== "close") fn(el.dataset.act,el);
    });
  }
  function onSubmit(dialog,save) {
    const form = dialog.querySelector("form");
    form.addEventListener("submit",event => {
      event.preventDefault();
      try { save(form); }
      catch (e) {
        const feedback = form.querySelector(".kp-error");
        feedback.textContent = e.message; feedback.hidden = false;
        feedback.scrollIntoView({block:"nearest"});
      }
    });
    return form;
  }
  function confirmAction(title,message,action,fn) {
    const d = modal(title,'<p class="kp-copy">'+esc(message)+'</p><div class="kp-actions">'+button("Cancel","cancel")+button(action,"yes","kp-danger")+'</div>');
    onAction(d,act => { d.close(); if (act === "yes") fn(); });
  }
  function duration(minutes) {
    if (minutes < 60) return minutes+" min";
    const m = minutes%60; return Math.floor(minutes/60)+" h"+(m ? " "+m+" min":"");
  }
  function row(item) {
    const resolution=plannedStart(item)?.status;
    const when=(item.time || placements[item.placement])+(resolution==="clock-gap"?" · edit for clock change":resolution==="first-of-two"?" · first occurrence of this time":resolution==="second-of-two"?" · second occurrence of this time":"");
    return '<button type="button" class="kp-session" data-id="'+esc(item.id)+'"><span class="kp-sport-mark kp-'+esc(item.sport)+'">'+icon(item.sport)+'</span><span class="kp-session-copy"><span class="kp-meta">'+esc(sports[item.sport])+' · '+esc(when)+'</span><strong>'+esc(item.title)+'</strong><span class="kp-target">'+esc(targetLabel(item))+'</span><span class="kp-status kp-s-'+esc(item.status)+'">'+esc(statuses[item.status])+'</span></span><span class="kp-session-end">'+esc(item.minutes)+' min'+icon("right")+'</span></button>';
  }
  function renderWeek(container) {
    weekView = container;
    const days = week(selectedWeek), items = days.flat(), now = today();
    const committed = items.filter(i => ["planned","completed"].includes(i.status));
    const rangeLabel = dateLabel(selectedWeek,{day:"numeric",month:"short"})+" – "+dateLabel(addDays(selectedWeek,6),{day:"numeric",month:"short",year:"numeric"});
    container.innerHTML = '<section class="kp-week"><div class="kp-week-title"><div><h1>Training week</h1><p>'+esc(duration(committed.reduce((s,i)=>s+i.minutes,0)))+' committed · '+committed.length+' sessions</p></div>'+iconButton("Add a workout","add","plus")+'</div>'+
      '<div class="kp-pager">'+iconButton("Previous week","prev","left")+'<button type="button" data-act="date">'+esc(rangeLabel)+'</button>'+iconButton("Next week","next","right")+'</div>'+
      '<div class="kp-days">'+days.map((items,i) => {
        const date = addDays(selectedWeek,i), isToday = date === now;
        return '<section class="kp-day"><h2 class="kp-day-head"><span>'+esc(dateLabel(date,{weekday:"long"}))+' <b>'+esc(date.slice(-2))+'</b></span>'+(isToday?'<small>Today</small>':'')+'</h2>'+
          (items.length ? items.map(row).join("") : '<button class="kp-rest" data-act="empty" data-date="'+date+'">'+"No sessions planned"+icon("plus")+'</button>')+
          '</section>';
      }).join("")+'</div>'+(items.some(i=>["mon-tennis","mid-bike","mid-mate","weekend"].includes(i.ruleId))?button("Weekly choices","choices","kp-full"):"")+'</section>';
    container.onclick = event => {
      const el = event.target.closest("button"); if (!el) return;
      const item = lookup(el.dataset.id);
      if (item) return editWorkout(item);
      switch (el.dataset.act) {
        case "prev": selectedWeek = addDays(selectedWeek,-7); return renderWeek(container);
        case "next": selectedWeek = addDays(selectedWeek,7); return renderWeek(container);
        case "date": return jumpWeek();
        case "add": case "empty": return pickForCalendar(el.dataset.date || (monday(now) === selectedWeek ? now : selectedWeek));
        case "choices": return weeklyChoices();
      }
    };
  }
  function jumpWeek() {
    const d = modal("Go to a week",'<form>'+field("Date","date",selectedWeek,"date","required")+submit("Go to week")+'</form>'+button("This week","current","kp-full"));
    onSubmit(d,f=>{ selectedWeek=monday(f.elements.date.value); d.close(); renderWeek(weekView); });
    onAction(d,()=>{ selectedWeek=monday(today()); d.close(); renderWeek(weekView); });
  }
  function weeklyChoices() {
    const anchor = selectedWeek, mate = lookup("mid-mate@"+anchor), bike = lookup("mid-bike@"+anchor), weekend=lookup("weekend@"+anchor);
    const mon = lookup("mon-tennis@"+anchor);
    let html = "";
    if (mate && bike && [mate,bike].every(i=>i.status!=="completed")) html += '<section class="kp-choice"><h3>Midweek mornings</h3><p>Place mate tennis on one morning and the optional ride on the other.</p>'+
      button("Tennis Wednesday","wed",mate.date===addDays(anchor,2)?"kp-selected":"")+button("Tennis Friday","fri",mate.date===addDays(anchor,4)?"kp-selected":"")+'</section>';
    if (weekend && weekend.status!=="completed") html+='<section class="kp-choice"><h3>Weekend session</h3><p>Choose a replacement for '+esc(weekend.title)+'.</p>'+
      button("Competition","match")+button("Practice","easy")+button("Optional easy ride","long")+'</section>';
    if (mon && mon.status!=="completed") html += '<section class="kp-choice"><h3>Monday morning</h3><p>Current session · '+esc(mon.title)+'</p>'+
      (mon.sport==="tennis" ? button("Replace tennis with optional cycling","monbike") : button("Restore tentative tennis","montennis"))+'</section>';
    const d = modal("Weekly choices",html || '<p class="kp-copy">These sessions have been removed or completed. Add a workout from the agenda.</p>');
    onAction(d,action => {
      if (action === "wed" || action === "fri") setMateDay(anchor,action === "wed" ? 2 : 4);
      else if (action === "monbike" || action === "montennis") replace(mon,action==="monbike"?"bike":"easy",action==="monbike"?"optional":"tentative");
      else replace(weekend,action,action==="long"?"optional":"planned");
      d.close();
    });
  }
  function allTemplates() {
    return [...state.customTemplates.map(t=>({...copy(t),date:today()})),...templates()];
  }
  function picker(onPick,title) {
    const choices = allTemplates();
    const d = modal(title,choices.map((t,i)=>'<button type="button" class="kp-template" data-act="'+i+'"><span class="kp-sport-mark kp-'+t.sport+'">'+icon(t.sport)+'</span><span><strong>'+esc(t.title)+'</strong><small>'+esc(sports[t.sport])+' · '+t.minutes+' min</small></span>'+icon("right")+'</button>').join(""));
    onAction(d,act=>{d.close();onPick(copy(choices[Number(act)]));});
  }
  function pickForCalendar(date) { picker(item=>editWorkout({...item,date}),"Add a workout"); }
  function openWorkoutPicker(onPick) { picker(item=>onPick({...item,date:today()}),"Choose a workout"); }
  function targetEditor(target,inherit=false) {
    const types = {...(inherit?{inherit:"Use workout target"}:{}),zone:"Zone or zone range",custom:"Custom bpm range",effort:"Effort description",none:"No target"};
    const choices=Object.fromEntries(zones.map((z,i)=>[z,z+" · "+zoneDescriptions[i]]));
    return '<div class="kp-target-editor">'+select("Target","type",types,target.type)+
      '<div data-for="zone" class="kp-grid">'+select("From zone","from",choices,target.from || "PK1")+
      select("To zone","to",choices,target.to || target.from || "PK1")+'</div>'+
      '<div data-for="custom" class="kp-grid">'+field("Minimum bpm","min",target.min,"number",'min="1" max="300"')+field("Maximum bpm","max",target.max,"number",'min="1" max="300"')+'</div>'+
      '<div data-for="effort custom zone">'+field("Effort cue","cue",target.cue,"text",'maxlength="240"')+'</div></div>';
  }
  const named = (root,key) => root.querySelector('[name="'+key+'"]');
  function wireTarget(editor) {
    const type = named(editor,"type"), from = named(editor,"from"), to = named(editor,"to");
    function refresh() {
      for (const g of editor.querySelectorAll("[data-for]")) {
        g.hidden = !g.dataset.for.split(" ").includes(type.value);
        g.querySelectorAll("input,select").forEach(el=>{el.disabled=g.hidden;});
      }
    }
    from.onchange = ()=>{ if (zones.indexOf(from.value)>zones.indexOf(to.value)) to.value=from.value; };
    type.onchange = refresh; refresh();
  }
  function readTarget(ed) {
    const val = key=>named(ed,key).value, type=val("type");
    if (type === "inherit" || type === "none") return {type};
    if (type === "zone") {
      if (zones.indexOf(val("from"))>zones.indexOf(val("to"))) throw Error("Choose zone boundaries in increasing order.");
      return {type,from:val("from"),to:val("to"),cue:val("cue").trim()};
    }
    if (type === "custom") {
      const min=Number(val("min")),max=Number(val("max"));
      if (!Number.isInteger(min) || !Number.isInteger(max) || min<1 || max<min || max>300) throw Error("Enter both bpm limits in increasing order.");
      return {type,min,max,cue:val("cue").trim()};
    }
    return effort(val("cue").trim());
  }
  function blockMinutes(p) { return (p.minutes + (p.recovery?.minutes || 0))*(p.repeat || 1); }
  const totalMinutes = blocks => Math.round(blocks.reduce((sum,p)=>sum+blockMinutes(p),0)*100)/100;
  function phaseEditor(initial,done) {
    const p=copy(initial);
    const d=modal("Workout phase",'<form>'+field("Phase name","name",p.name,"text",'required maxlength="80"')+
      '<div class="kp-grid">'+field("Minutes","minutes",p.minutes,"number",'required min="0.1" step="0.1" max="1440"')+
      field("Repeat count","repeat",p.repeat||1,"number",'required min="1" max="50"')+'</div>'+
      targetEditor(p.target || {type:"inherit"},true)+
      check("Follow each repetition with recovery","withRecovery",!!p.recovery)+
      '<fieldset class="kp-recovery"><legend>Recovery phase</legend>'+field("Recovery minutes","recoveryMin",p.recovery?.minutes || 1,"number",'required min="0.1" step="0.1" max="1440"')+
      targetEditor(p.recovery?.target || effort("Easy recovery"),true)+'</fieldset>'+submit("Apply phase")+'</form>');
    const editors = [...d.querySelectorAll(".kp-target-editor")]; editors.forEach(wireTarget);
    const fieldset = d.querySelector("fieldset"), toggle=named(d,"withRecovery");
    toggle.onchange = () => { fieldset.hidden=fieldset.disabled=!toggle.checked; }; toggle.onchange();
    onSubmit(d,f=>{
      const v=f.elements, name=v.name.value.trim(); if(!name) throw Error("Enter a phase name.");
      const result={name,minutes:Number(v.minutes.value),repeat:Number(v.repeat.value),target:readTarget(editors[0])};
      if (toggle.checked) result.recovery={name:"Recovery",minutes:Number(v.recoveryMin.value),target:readTarget(editors[1])};
      d.close(); done(result);
    });
  }
  function editWorkout(item,onReady=null) {
    const original=copy(item);
    const existing=!!lookup(item.id);
    const unplanned=typeof onReady === "function";
    let phases=copy(item.phases || []);
    const titles={...statuses}; if(item.status!=="completed") delete titles.completed;
    const actionTitle=unplanned?"Use this workout":existing?"Save changes":"Add to calendar";
    const parent=lookup(item.attachedTo);
    const scope=existing && item.ruleId ? select("Apply changes to","scope",{once:"This occurrence",future:"This and future occurrences"},"once") :
      !existing && (!parent || parent.ruleId) ? select("Repeat","scope",{once:"Once",weekly:"Weekly"},"once") : "";
    const html='<form>'+field("Title","title",item.title,"text",'required maxlength="120"')+
      '<div class="kp-grid">'+select("Sport","sport",sports,item.sport)+field("Duration (min)","minutes",item.minutes,"number",'required min="0.1" max="1440" step="0.1"')+'</div>'+
      select("Recording mode","recordingMode",recordingModes,item.recordingMode || defaultMode(item.sport))+
      (unplanned?"":(parent?check("Follow "+parent.title+" when it moves","follow",true):"")+'<div class="kp-grid">'+field("Date","date",item.date,"date","required")+select("Placement","placement",placements,item.placement)+'</div>'+
      '<div class="kp-grid">'+field("Exact time (optional)","time",item.time,"time")+select("Status","status",titles,item.status)+'</div>')+
      '<div class="kp-target-holder">'+targetEditor(item.target || {type:"none"})+'</div>'+
      '<details class="kp-details"><summary>Workout phases <small data-phase-total></small></summary><div class="kp-detail-body"><div data-phases></div>'+button("Add phase","addphase")+'</div></details>'+
      '<details class="kp-details"><summary>Notes & energy estimate</summary><div class="kp-detail-body">'+
      area("Workout notes","notes",item.notes,"Exercises, sets, reps or bike settings")+'<div class="kp-activities"></div>'+
      '<div class="kp-steady">'+check("Steady aerobic session for HR estimation","steady",item.steady)+'</div></div></details>'+
      (unplanned?"":scope)+'<p class="kp-weekend-note kp-hint" hidden>This tennis workout replaces the optional weekend ride.</p><p class="kp-rest-note kp-hint" hidden>Weekend tennis on Sunday. Review which day you want to keep for rest.</p>'+submit(actionTitle)+'</form>'+
      '<div class="kp-secondary">'+button("Save as reusable template","save-template")+(existing?button("Duplicate","duplicate")+button("Delete from plan","delete","kp-warn"):"")+
      (existing && [0,2,5].includes((utcDate(item.date).getUTCDay()+6)%7) && item.sport!=="mobility"?button("Attach mobility","mobility"):"")+
      (existing && ["mon-tennis","mid-mate","mid-bike","weekend"].includes(item.ruleId)?button("Weekly choices","choices"):"")+'</div>';
    const d=modal(unplanned?"Customize workout":existing?"Edit workout":"Plan a workout",html);
    const f=d.querySelector("form"), v=f.elements, sport=v.sport;
    if(v.follow) {
      v.follow.onchange=()=>{for(const field of [v.date,v.placement,v.time,sport]) field.disabled=v.follow.checked;};
      v.follow.onchange();
    }
    function setSportFields(newSport,code) {
      const list=activity[newSport];
      const activities=Object.fromEntries(list.map(([key,met,name])=>[key,name+" · "+met+" MET"]));
      d.querySelector(".kp-activities").innerHTML=select("Activity estimate description","activityCode",activities,code || list[0][0]);
      d.querySelector(".kp-steady").hidden=!["cycling","running"].includes(newSport);
    }
    const targetHolder=d.querySelector(".kp-target-holder");
    wireTarget(targetHolder.firstElementChild);
    setSportFields(sport.value,item.activityCode);
    sport.onchange=()=>{
      const t=templates().find(x=>x.sport===sport.value);
      v.recordingMode.value=defaultMode(sport.value);
      targetHolder.innerHTML=targetEditor(t.target); wireTarget(targetHolder.firstElementChild);
      setSportFields(sport.value,t.activityCode); v.steady.checked=false; phases=[]; drawPhases();
    };
    if(v.date) {
      const showRestNote=()=>{
        d.querySelector(".kp-rest-note").hidden=!(sport.value==="tennis" && v.date.value && utcDate(v.date.value).getUTCDay()===0);
        d.querySelector(".kp-weekend-note").hidden=!weekendReplacement({...item,sport:sport.value,status:v.status.value,date:v.date.value});
      };
      v.date.oninput=showRestNote; sport.addEventListener("change",showRestNote); v.status.onchange=showRestNote; showRestNote();
    }
    const shortTarget=t=>t?.type==="inherit"?"Workout target":targetLabel({target:t,sport:sport.value});
    function drawPhases(sync=false) {
      const total=totalMinutes(phases);
      d.querySelector("[data-phase-total]").textContent=phases.length ? phases.length+" blocks · "+total+" min" : "None";
      d.querySelector("[data-phases]").innerHTML=phases.map((p,i)=>'<section class="kp-phase"><strong>'+esc(p.name)+'</strong><p>'+
        (p.repeat>1?p.repeat+' × ':'')+p.minutes+' min'+(p.recovery?' + '+p.recovery.minutes+' min recovery':'')+' · '+esc(shortTarget(p.target))+
        '</p><div>'+button("Edit","pedit"+i)+(i?button("Move up","pup"+i):"")+button("Remove","pdel"+i)+'</div></section>').join("");
      if(sync) {d.dataset.dirty="yes";if(phases.length) v.minutes.value=String(total);}
    }
    drawPhases();
    function read() {
      const title=v.title.value.trim(), minutes=Number(v.minutes.value);
      if (!title) throw Error("Enter a workout title.");
      if (!(minutes>0 && minutes<=1440)) throw Error("Enter a duration up to 1,440 minutes.");
      if (!unplanned && localStart(v.date.value,v.time.value)?.status==="clock-gap") throw Error("Helsinki skips this time when clocks move forward. Choose another time or leave it blank.");
      if (phases.length && Math.abs(totalMinutes(phases)-minutes)>0.02) {
        if (phases.length===3 && ["Warm-up","Main ride","Cooldown"].every((n,i)=>phases[i].name===n && (phases[i].repeat||1)===1 && !phases[i].recovery)) {
          const edge=Math.min(5,Math.floor(minutes*2)/10);
          if (edge>0) { phases[0].minutes=edge; phases[1].minutes=Math.round((minutes-2*edge)*10)/10; phases[2].minutes=edge; }
          else phases=[phase("Main ride",minutes,{type:"inherit"})];
          drawPhases();
        } else throw Error("Phase durations add up to "+totalMinutes(phases)+" minutes. Match the workout duration or edit the phases.");
      }
      return {...(v.follow && !v.follow.checked?independent(item):item),title,minutes,sport:sport.value,target:readTarget(targetHolder.firstElementChild),phases:copy(phases),notes:v.notes.value.trim(),
        activityCode:v.activityCode.value,recordingMode:v.recordingMode.value,steady:["cycling","running"].includes(sport.value)&&v.steady.checked,
        date:unplanned?item.date:v.date.value,placement:unplanned?item.placement:v.placement.value,time:unplanned?item.time:v.time.value,status:unplanned?item.status:v.status.value};
    }
    onSubmit(d,()=>{
      const next=read();
      if (unplanned) { d.close(); onReady(next); return; }
      saveWorkout(next,v.scope?.value || "once"); selectedWeek=monday(next.date); persist(); d.close();
    });
    onAction(d,(action,el)=>{
      if (action==="addphase") return phaseEditor(phase("Work interval",5,{type:"inherit"}),p=>{phases.push(p);drawPhases(true);});
      const pm=/^p(edit|up|del)(\d+)$/.exec(action);
      if (pm) {
        const i=Number(pm[2]);
        if(pm[1]==="edit") return phaseEditor(phases[i],p=>{phases[i]=p;drawPhases(true);});
        if(pm[1]==="up") [phases[i-1],phases[i]]=[phases[i],phases[i-1]]; else phases.splice(i,1);
        return drawPhases(true);
      }
      if(action==="delete") {
        const future=v.scope?.value==="future";
        return confirmAction("Remove from calendar?",future?"Remove this recurring session from this week forward? Saved recordings stay in History.":"Remove this occurrence? Saved recordings stay in History.","Remove",()=>{
          remove(original,future?"future":"once");persist();d.close();
        });
      }
      if(action==="choices") return leaveDialog(d,()=>{selectedWeek=monday(item.anchor || item.date);weeklyChoices();});
      if(action==="mobility") {
        const attachment=afterParent({...template("mobility"),status:"optional",notes:"After "+item.title,attachedTo:item.id},item);
        return leaveDialog(d,()=>editWorkout(attachment));
      }
      if (action==="duplicate" || action==="save-template") {
        if (!f.reportValidity()) return;
        try {
          const next=read();
          if(action==="duplicate") {
            return editWorkout({...independent(cleanItem(next)),date:next.date,status:"planned"});
          }
          const t=independent(cleanItem(next)); t.status="planned"; t.placement="anytime"; t.time="";
          state.customTemplates.push(t); persist(); el.textContent="Template saved"; el.disabled=true;
        } catch(e) {
          const error=f.querySelector(".kp-error"); error.hidden=false; error.textContent=e.message;
        }
      }
    });
  }
  function addCooper() {
    const d=modal("Log Cooper result",'<form>'+field("Test date","date",today(),"date",'required max="'+today()+'"')+
      field("Distance in 12 minutes (m)","metres","","number",'required min="1" max="10000" step="1"')+
      area("Notes (optional)","notes","")+submit("Save result")+'</form>');
    onSubmit(d,f=>{
      const v=f.elements;
      state.cooper.push({id:uid(),date:v.date.value,metres:Number(v.metres.value),notes:v.notes.value.trim()});
      persist();d.close();
    });
  }
  function openProfile() {
    const p=state.profile;
    const d=modal("Training profile",'<form>'+field("Name","name",p.name,"text",'required maxlength="80"')+
      '<div class="kp-grid">'+field("Height (cm)","heightCm",p.heightCm,"number",'min="1" max="300" step="0.1"')+
      field("Current weight (kg)","weightKg",p.weightKg,"number",'min="1" max="600" step="0.1"')+'</div>'+
      '<p class="kp-hint">Add a dated weigh-in to track changes over time.</p>'+
      '<details class="kp-details"><summary>Optional measurements</summary><div class="kp-detail-body">'+
      '<div class="kp-grid">'+field("Birth year","birthYear",p.birthYear,"number",'min="1900" max="'+today().slice(0,4)+'" step="1"')+
      field("Estimated max HR (bpm)","estimatedMaxHr",p.estimatedMaxHr,"number",'min="1" max="300" step="1"')+'</div>'+
      '<div class="kp-grid">'+field("Age (years)","age",p.age,"number",'min="1" max="120" step="1"')+
      select("HR equation input","sex",{"":"Unset",male:"Male equation",female:"Female equation"},p.sex || "")+'</div>'+
      '<div class="kp-grid">'+field("Resting HR (bpm)","restHr",p.restHr,"number",'min="1" max="300" step="1"')+field("Measured max HR","maxHr",p.maxHr,"number",'min="1" max="300" step="1"')+'</div></div></details>'+
      area("Training goals","goals",p.goals)+
      '<details class="kp-details"><summary>Training background</summary><div class="kp-detail-body">'+
      area("Self-reported background","trainingBackground",p.trainingBackground)+'</div></details>'+submit("Save profile")+'</form>');
    onSubmit(d,f=>{
      const v=f.elements,vals={};
      for(const k of ["heightCm","weightKg","age","birthYear","estimatedMaxHr","restHr","maxHr"]) vals[k]=v[k].value===""?null:Number(v[k].value);
      if(vals.restHr && vals.maxHr && vals.restHr>=vals.maxHr) throw Error("Resting HR must be below measured maximum HR.");
      const name=v.name.value.trim(); if(!name)throw Error("Enter your name.");
      Object.assign(state.profile,vals,{name,sex:v.sex.value || null,goals:v.goals.value.trim(),trainingBackground:v.trainingBackground.value.trim()});
      persist();d.close();
    });
  }
  function openZoneEditor(sport) {
    const zp=state.zones[sport];
    const labels=zones.slice(1),test=zp.measuredThresholds || {};
    const bpmAttrs='min="1" max="300" step="1"';
    const d=modal(sports[sport]+" zones",'<form><small class="kp-profile-source"></small><div class="kp-grid">'+
      labels.map((label,i)=>field(label+" starts at (bpm)","z"+i,zp.bounds[i],"number","required "+bpmAttrs)).join("")+'</div>'+
      '<div class="kp-zone-ranges" aria-live="polite"></div>'+
      '<details class="kp-details"><summary>Boundary sources & threshold tests</summary><div class="kp-detail-body">'+
      '<div class="kp-grid">'+labels.map((label,i)=>select(label+" start source","s"+i,sourceNames,zp.boundarySources[i] || "unspecified")).join("")+'</div>'+
      field("Boundary source date","date",zp.date,"date")+
      '<div class="kp-grid">'+field("Measured aerobic threshold (bpm)","aerobic",test.aerobicBpm,"number",bpmAttrs)+
      field("Measured anaerobic threshold (bpm)","anaerobic",test.anaerobicBpm,"number",bpmAttrs)+'</div>'+
      field("Threshold test date","testDate",test.date,"date")+
      button("Use test values for VK1 and MK","apply-test")+
      field("Measured maximum HR (bpm)","maxHr",zp.max,"number",bpmAttrs)+'</div></details>'+submit("Save zone profile")+'</form>');
    const fields=d.querySelector("form").elements;
    const num=input=>input.value===""?null:Number(input.value);
    const bounds=()=>labels.map((_,i)=>num(fields["z"+i]));
    const boundarySources=()=>labels.map((_,i)=>fields["s"+i].value);
    const applyTest=d.querySelector('[data-act="apply-test"]');
    function preview() {
      const edges=bounds();
      d.querySelector(".kp-error").hidden=true;
      d.querySelector(".kp-profile-source").textContent=sources[profileSource(edges,boundarySources())]+" · Editable";
      d.querySelector(".kp-zone-ranges").innerHTML=zones.map((label,i)=>{
        const low=edges[i-1],high=edges[i];
        let range="—";
        if (i===0 && high!=null) range="< "+high;
        else if (i===4 && low!=null) range="≥ "+low;
        else if (low!=null && high!=null && high>low) range=low+"–"+(high-1);
        return '<div class="kp-zone-range"><i class="kp-zone-'+label+'"></i><span><strong>'+label+'</strong> · '+zoneDescriptions[i]+'</span><b>'+esc(range)+' bpm</b></div>';
      }).join("");
      applyTest.disabled=!fields.aerobic.value && !fields.anaerobic.value;
    }
    labels.forEach((_,i)=>{
      fields["z"+i].oninput=()=>{
        fields["s"+i].value=num(fields["z"+i])===zp.bounds[i] ? zp.boundarySources[i] || "unspecified" : "user";
        fields.date.value=today();preview();
      };
      fields["s"+i].onchange=()=>{fields.date.value=today();preview();};
    });
    fields.aerobic.oninput=fields.anaerobic.oninput=preview;
    applyTest.onclick=()=>{
      for (const [input,i] of [[fields.aerobic,1],[fields.anaerobic,3]]) {
        if (!input.value || !input.reportValidity()) continue;
        fields["z"+i].value=input.value;fields["s"+i].value="measured";
      }
      fields.date.value=fields.testDate.value || today();preview();
    };
    preview();
    onSubmit(d,f=>{
      const v=f.elements, edges=bounds(),max=num(v.maxHr),origins=boundarySources();
      if(!validateBounds(edges,max)) throw Error("Enter four increasing whole-number boundaries from 1 to 300 bpm.");
      const aerobicBpm=num(v.aerobic),anaerobicBpm=num(v.anaerobic);
      if (aerobicBpm!=null && anaerobicBpm!=null && aerobicBpm>=anaerobicBpm) throw Error("The anaerobic test value must be higher than the aerobic value.");
      state.zones[sport]={...zp,bounds:edges,max,source:profileSource(edges,origins),boundarySources:origins,
        measuredThresholds:{...test,aerobicBpm,anaerobicBpm,date:v.testDate.value || null},
        date:v.date.value || today(),changedAt:new Date().toISOString(),version:zp.version+1};
      persist();d.close();
    });
  }
  function datedList(type) {
    const weight=type==="weight", list=weight?state.weights:state.cooper, sorted=copy(list).sort((a,b)=>b.date.localeCompare(a.date));
    const d=modal(weight?"Weight log":"Cooper results",
      (sorted.length?sorted.map(x=>'<div class="kp-log"><span>'+esc(dateLabel(x.date,{year:"numeric",month:"short",day:"numeric"}))+'</span><strong>'+esc(weight?x.kg+" kg":x.metres+" m")+'</strong></div>').join(""):
        '<p class="kp-hint">'+(weight?"No dated weigh-ins yet.":"No test results yet.")+'</p>')+button(weight?"Add weigh-in":"Add test result","add","kp-main kp-full"));
    onAction(d,()=>{ d.close(); if(weight) addWeight(); else addCooper(); });
  }
  function addWeight() {
    const d=modal("Log weight",'<form>'+field("Measurement date","date",today(),"date",'required max="'+today()+'"')+
      field("Measured weight (kg)","kg","","number",'required min="1" max="600" step="0.1"')+
      check("Use this weight for future sessions","use",true)+submit("Save weigh-in")+'</form>');
    onSubmit(d,f=>{
      const v=f.elements,kg=Number(v.kg.value); state.weights.push({id:uid(),date:v.date.value,kg});
      if(v.use.checked) state.profile.weightKg=kg;
      persist();d.close();
    });
  }
  function settingsRow(title,action,detail) {
    return '<button type="button" class="kp-setting" data-act="'+action+'"><span><strong>'+esc(title)+'</strong><small>'+esc(detail)+'</small></span>'+icon("right")+'</button>';
  }
  function openSettings() {
    const p=state.profile;
    const d=modal("Profile & settings",
      settingsRow("Training profile","profile",p.name+" · "+(p.heightCm?p.heightCm+" cm":"Height unset")+" · "+(p.weightKg?p.weightKg+" kg":"Weight unset"))+
      settingsRow("Heart-rate zones","zones","PK1, PK2, VK1, VK2 and MK by sport")+
      settingsRow("Recording preferences","recording","Energy estimates, screen and zone alerts")+
      settingsRow("Weight log","weights","Dated measurements")+
      settingsRow("Cooper results","cooper","Distance in the 12-minute run")+
      settingsRow("Export for ChatGPT","export","Plan, progress and recorded sessions"));
    onAction(d,act=>{
      if(act==="export") {d.close();document.dispatchEvent(new Event("karpaasiexport"));return;}
      d.close();
      if(act==="profile") return openProfile();
      if(act==="weights" || act==="cooper") return datedList(act==="weights"?"weight":"cooper");
      if(act==="recording") return openPreferences();
      const z=modal("Heart-rate zones",Object.keys(sports).map(k=>settingsRow(sports[k],k,
        sources[state.zones[k].source]+" · "+state.zones[k].bounds.map(v=>v??"—").join(" / ")+" bpm")).join(""));
      onAction(z,sport=>{z.close();openZoneEditor(sport);});
    });
  }
  function openPreferences() {
    const p=state.profile;
    const d=modal("Recording preferences",'<form>'+select("Estimated energy","calorieMode",{activity:"Activity estimate",hr:"HR estimate for steady cardio",off:"Off"},p.calorieMode)+
      '<p class="kp-hint">Activity estimates use 2024 Adult Compendium MET × weight in kg × active hours, including resting energy. Choose the activity in each workout.</p>'+
      '<p class="kp-hint">For a Keytel HR estimate, mark steady cycling or running in the workout editor. It covers valid readings from 90–150 bpm for ages 18–45 and weights 47–120 kg, with an equation input in your profile. Other activities use the activity estimate.</p>'+
      check("Keep the workout screen awake","keepAwake",p.keepAwake)+check("Vibrate for sustained HR outside target","zoneAlerts",p.zoneAlerts)+
      '<div data-alert-delay>'+field("Time outside target before vibrating (seconds)","alertSeconds",p.zoneAlertSeconds,"number",'required min="5" max="600" step="1"')+
      '<p class="kp-hint">Easy aerobic targets only alert above the range.</p></div>'+submit("Save preferences")+'</form>');
    const v=d.querySelector("form").elements,delay=d.querySelector("[data-alert-delay]");
    v.zoneAlerts.onchange=()=>{delay.hidden=v.alertSeconds.disabled=!v.zoneAlerts.checked;};v.zoneAlerts.onchange();
    onSubmit(d,()=>{Object.assign(p,{calorieMode:v.calorieMode.value,keepAwake:v.keepAwake.checked,zoneAlerts:v.zoneAlerts.checked,
      zoneAlertSeconds:v.zoneAlerts.checked?Number(v.alertSeconds.value):p.zoneAlertSeconds});persist();d.close();});
  }
  function exportData() {
    return {...copy(state),currentWeek:{monday:monday(today()),days:week(today())},units:{weight:"kg",height:"cm",distance:"m",heartRate:"bpm",duration:"minutes"}};
  }
  const api={today,monday,addDays,localStart,day,week,lookup,config,targetLabel,zoneAt,resolve,zoneNames:zones,templates:allTemplates,renderWeek,openSettings,openWorkoutPicker,
    editWorkout,customize:(item,done)=>editWorkout(item,done),markCompleted:complete,exportData,closeTop,addCooper,
    profile:()=>copy(state.profile),zoneProfiles:()=>copy(state.zones),cooperEntries:()=>copy(state.cooper).sort((a,b)=>b.date.localeCompare(a.date)),sports};
  if(typeof window!=="undefined") window.Planner=api;
  if(typeof module!=="undefined" && module.exports) module.exports={...api,put,saveWorkout,remove,setMateDay,validateBounds,resolve,replace,persist,localStart};
})();
