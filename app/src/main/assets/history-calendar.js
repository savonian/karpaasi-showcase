/* Dates on the workout calendar are Helsinki civil dates. Only the native history
   supplies recorded workouts. The editable plan is a separate overlay on the chosen day. */
(() => {
  "use strict";
  const formatter = (options, timeZone) => new Intl.DateTimeFormat("en-GB", {...options,timeZone});
  const localDay = formatter({year:"numeric",month:"2-digit",day:"2-digit"},"Europe/Helsinki");
  const localTime = formatter({hour:"2-digit",minute:"2-digit",hourCycle:"h23"},"Europe/Helsinki");
  const monthName = formatter({month:"long",year:"numeric"},"UTC");
  const dateName = formatter({weekday:"long",day:"numeric",month:"long",year:"numeric"},"UTC");
  const shortDate = formatter({day:"numeric",month:"short",year:"numeric"},"UTC");
  const weekdays = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
  const esc = v => String(v ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const dateAtNoon = s => new Date(s+"T12:00:00Z");
  const isoDate = d => d.toISOString().slice(0,10);
  function validDate(value) {
    if (typeof value!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d=dateAtNoon(value);
    return Number.isFinite(d.getTime()) && isoDate(d)===value;
  }
  function helsinkiDate(ms) {
    const v=Object.fromEntries(localDay.formatToParts(ms).map(p=>[p.type,p.value]));
    return [v.year.padStart(4,"0"),v.month,v.day].join("-");
  }
  function startTime(ms,date) {
    const time=localTime.format(ms);
    // A clock label occurs twice during the autumn transition.
    const repeated=[ms-3600000,ms+3600000].some(other=>localTime.format(other)===time && helsinkiDate(other)===date);
    if (!repeated) return time;
    const offsetHours=(Date.parse(date+"T"+time+":00Z")-Math.floor(ms/60000)*60000)/3600000;
    return time+" UTC"+(offsetHours>=0?"+":"")+offsetHours;
  }
  function shiftDate(date,days) {
    const d=dateAtNoon(date);
    d.setUTCDate(d.getUTCDate()+days);
    return isoDate(d);
  }
  function shiftMonth(month,n) {
    const d=dateAtNoon(month+"-01");
    d.setUTCMonth(d.getUTCMonth()+n);
    return isoDate(d).slice(0,7);
  }
  function monthDays(month) {
    const first=month+"-01", d=dateAtNoon(first);
    const offset=(d.getUTCDay()+6)%7;
    d.setUTCMonth(d.getUTCMonth()+1,0);
    return {offset,days:Array.from({length:d.getUTCDate()},(_,i)=>month+"-"+String(i+1).padStart(2,"0"))};
  }
  function addTo(map,key,value) {
    if (!map.has(key)) map.set(key,[]);
    map.get(key).push(value);
  }
  function recordedPlanId(s) {
    if (s.config && Object.hasOwn(s.config,"planId")) return s.config.planId;
    return s.planId;
  }
  function durationMs(s) {
    return Number.isFinite(s.activeMs) && s.activeMs>=0 ? s.activeMs : null;
  }
  function indexSessions(sessions) {
    const days=new Map(), months=new Map(), links=new Map();
    let latest=null;
    for (const s of sessions) {
      if (s?.id==null || s.startMs==null || !Number.isFinite(s.startMs) || !Number.isFinite(new Date(s.startMs).getTime())) continue;
      const date=helsinkiDate(s.startMs), month=date.slice(0,7), planId=recordedPlanId(s);
      addTo(days,date,s);
      if (planId) addTo(links,planId,{session:s,date});
      if (!months.has(month)) months.set(month,{count:0,activeMs:0,unknownDuration:0,latest:date});
      const summary=months.get(month);
      summary.count++;
      const active=durationMs(s);
      if (active==null) summary.unknownDuration++; else summary.activeMs+=active;
      if (date>summary.latest) summary.latest=date;
      if (!latest || date>latest) latest=date;
    }
    for (const list of days.values()) list.sort((a,b)=>a.startMs-b.startMs||String(a.id).localeCompare(String(b.id)));
    for (const list of links.values()) list.sort((a,b)=>a.session.startMs-b.session.startMs);
    return {days,months,links,latest};
  }
  function shortDuration(ms) {
    if (ms==null) return "Unknown";
    const seconds=Math.floor(ms/1000),minutes=Math.floor(seconds/60),hours=Math.floor(minutes/60);
    if (!minutes) return seconds+" s";
    return hours ? hours+" h"+(minutes%60?" "+minutes%60+" min":"") : minutes+" min";
  }
  const plural = (n,one,many=one+"s") => n+" "+(n===1?one:many);
  const chevron = (direction) => '<svg aria-hidden="true" viewBox="0 0 24 24" class="ic"><path d="'+
    ({prev:"m14 6-6 6 6 6",next:"m10 6 6 6-6 6",down:"m6 9 6 6 6-6"})[direction]+'"/></svg>';
  let selection=null;
  function reveal(date) { if (validDate(date)) selection=date; }
  function render(host,sessions,options={}) {
    const index=indexSessions(sessions), today=options.today || helsinkiDate(Date.now());
    if (!selection) selection=index.latest || today;
    const sportName = key => Object.hasOwn(options.sportNames || {},key) ? options.sportNames[key] : key || "Workout";
    function icon(sport) {
      const css=["cycling","tennis","strength","running","mobility","skiing"].includes(sport)?sport:"other";
      const fallback='<span>'+esc(sportName(sport).slice(0,2))+'</span>';
      return '<span aria-hidden="true" class="hc-sport hc-'+css+'">'+(options.sportIcon?.(sport) || fallback)+'</span>';
    }
    function recordedRow(s,date) {
      const plan=recordedPlanId(s), targetDay=s.config?.date;
      const source=plan ? (validDate(targetDay) && date!==targetDay ? "Planned for "+shortDate.format(dateAtNoon(targetDay)) : "From plan") : plan===null?"Unplanned":"";
      const sport=s.sport || s.config?.sport;
      return '<button type="button" class="hc-workout" data-hc-workout="'+esc(s.id)+'">'+icon(sport)+
        '<span class="hc-text"><strong>'+esc(s.title || s.config?.title || sportName(sport))+'</strong><small>'+
        esc([startTime(s.startMs,date),sportName(sport),source].filter(Boolean).join(", "))+'</small></span><span class="hc-time">'+
        esc(shortDuration(durationMs(s)))+'</span>'+chevron("next")+'</button>';
    }
    function planRows(date,hasRecords) {
      const items=options.plannedDay?.(date) || [];
      if (!items.length) return "";
      const statusNames={planned:"Planned",tentative:"Tentative",optional:"Optional",completed:"Marked complete",skipped:"Skipped"};
      return '<details class="hc-plan"'+(hasRecords?"":" open")+'><summary>On the training plan <span>'+items.length+'</span></summary><ul>'+
        items.map(item=>{
          const links=index.links.get(item.id) || [];
          const status=links.length ? plural(links.length,"recording") : statusNames[item.status] || "Planned";
          const when=item.time || (item.placement && item.placement!=="anytime" ? item.placement : "");
          const otherDays=links.filter(link=>link.date!==date).map(({session:s,date:d})=>
            '<button type="button" class="hc-linked" data-hc-workout="'+esc(s.id)+'">Recorded '+esc(shortDate.format(dateAtNoon(d)))+', '+esc(startTime(s.startMs,d))+chevron("next")+'</button>').join("");
          return '<li><strong>'+esc(item.title)+'</strong><small>'+esc([when,sportName(item.sport),item.minutes!=null?item.minutes+" min":"",status].filter(Boolean).join(", "))+'</small>'+otherDays+'</li>';
        }).join("")+'</ul></details>';
    }
    function draw(focusSelector) {
      const month=selection.slice(0,7), current=index.months.get(month), count=current?.count || 0;
      const total=current?.unknownDuration===count && count>0 ? "Active time unavailable" :
        shortDuration(current?.activeMs || 0)+(current?.unknownDuration?" known active":" active");
      const jumps=[...new Set([month,today.slice(0,7),...index.months.keys()])].sort().reverse();
      const {offset,days}=monthDays(month);
      const cells=days.map(date=>{
        const records=index.days.get(date) || [], sports=[...new Set(records.map(s=>s.sport || s.config?.sport))];
        const label=dateName.format(dateAtNoon(date))+", "+plural(records.length,"completed workout")+(records.length?", "+sports.map(sportName).join(", "):"");
        return '<button type="button" class="hc-day'+(records.length?' hc-trained':'')+'" data-hc-date="'+date+'" aria-label="'+esc(label)+'"'+
          (date===today?' aria-current="date"':'')+' aria-pressed="'+(date===selection)+'" tabindex="'+(date===selection?0:-1)+'"><span class="hc-number">'+Number(date.slice(8))+'</span>'+
          (records.length>1?'<span class="hc-count">'+records.length+'</span>':'')+'<span class="hc-marks">'+sports.slice(0,2).map(icon).join("")+'</span></button>';
      }).join("");
      const records=index.days.get(selection) || [];
      host.innerHTML='<section class="panel hc-panel" aria-label="Workout calendar"><div class="hc-toolbar"><h2 class="hc-month">'+
        '<span aria-hidden="true">'+esc(monthName.format(dateAtNoon(month+"-01")))+'</span>'+chevron("down")+
        '<select aria-label="Jump to training month" data-hc-month>'+jumps.map(m=>'<option value="'+m+'"'+(m===month?" selected":"")+'>'+
        esc(monthName.format(dateAtNoon(m+"-01"))+", "+plural(index.months.get(m)?.count || 0,"workout"))+'</option>').join("")+'</select></h2>'+
        '<div class="hc-controls">'+(selection!==today?'<button type="button" class="hc-today" data-hc-nav="today">Today</button>':'')+
        '<button type="button" aria-label="Previous month" data-hc-nav="prev">'+chevron("prev")+'</button><button type="button" aria-label="Next month" data-hc-nav="next">'+chevron("next")+'</button></div></div>'+
        '<p class="hc-summary">'+esc(plural(count,"completed workout")+", "+total)+'</p>'+
        '<div class="hc-grid" role="group" aria-label="Workout days">'+weekdays.map(day=>'<span class="hc-weekday" aria-hidden="true">'+day+'</span>').join("")+
        '<span class="hc-blank" aria-hidden="true"></span>'.repeat(offset)+cells+'</div>'+
        '<section class="hc-agenda" aria-label="Selected day"><h3>'+esc(dateName.format(dateAtNoon(selection)))+'</h3>'+
        (records.length?records.map(s=>recordedRow(s,selection)).join(""):'<p class="hc-empty">No completed workouts.</p>')+
        planRows(selection,!!records.length)+'</section></section>';
      if (focusSelector) host.querySelector(focusSelector)?.focus({preventScroll:true});
    }
    function selectDate(date,focus) { if (validDate(date)) { selection=date; draw(focus); } }
    function selectMonth(month,focus) {
      const date=index.months.get(month)?.latest || (month===today.slice(0,7)?today:month+"-01");
      selectDate(date,focus);
    }
    host.onclick=event=>{
      const button=event.target.closest("button"); if (!button || !host.contains(button)) return;
      const {hcNav,hcDate,hcWorkout}=button.dataset;
      if (hcWorkout!=null) options.onOpen?.(hcWorkout);
      else if (hcDate) selectDate(hcDate,'[aria-pressed="true"]');
      else if (hcNav==="today") selectDate(today,'[aria-pressed="true"]');
      else if (hcNav) selectMonth(shiftMonth(selection.slice(0,7),hcNav==="prev"?-1:1),'[data-hc-nav="'+hcNav+'"]');
    };
    host.onchange=event=>{if(event.target.matches("[data-hc-month]")) selectMonth(event.target.value,"[data-hc-month]");};
    host.onkeydown=event=>{
      const date=event.target.dataset.hcDate; if (!date) return;
      const weekday=(dateAtNoon(date).getUTCDay()+6)%7;
      const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-weekday,End:6-weekday}[event.key];
      if (delta==null) return;
      event.preventDefault(); selectDate(shiftDate(date,delta),'[aria-pressed="true"]');
    };
    draw();
  }
  const api={render,reveal};
  if (typeof window!=="undefined") window.HistoryCalendar=api;
  if (typeof module!=="undefined") module.exports={...api,indexSessions,helsinkiDate,monthDays,shiftMonth};
})();
