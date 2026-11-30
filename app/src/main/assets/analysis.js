(() => {
  "use strict";
  const five=["PK1","PK2","VK1","VK2","MK"], three=["PK","VK","MK"];
  const phases=["Warm-up","Drills","Points / match play","Rest","Cooldown","Custom"];
  const model=typeof window!=="undefined"?window.HeartModel:require("./heart-model.js");
  const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const sportName=s=>({cycling:"Cycling",tennis:"Tennis",strength:"Strength",running:"Running",skiing:"Cross-country skiing",mobility:"Mobility"}[s]||s);
  const options=(pairs,selected)=>pairs.map(([v,label])=>'<option value="'+esc(v)+'" '+(v===selected?'selected':'')+'>'+esc(label)+'</option>').join("");
  const clock=ms=>{const s=Math.floor(Math.max(0,ms||0)/1000);return Math.floor(s/60)+":"+String(s%60).padStart(2,"0");};
  function duration(ms) {
    const sec=Math.floor(Math.max(0,ms||0)/1000), hours=Math.floor(sec/3600), minutes=Math.floor(sec%3600/60);
    return [hours?hours+" h":"",minutes?minutes+" min":"",sec%60||!sec?sec%60+" s":""].filter(Boolean).join(" ");
  }
  function intensityTime(zone,bins,bounds,coverage) {
    const bands=model.zones(bounds);
    if(!coverage||bands.length!==bins.length)return null;
    const matches=bands.map((b,i)=>({b,i})).filter(({b})=>b.name===zone||((zone==="PK"||zone==="VK")&&b.name.startsWith(zone)));
    if(!matches.length||matches.some(({b})=>!b.known))return null;
    return matches.reduce((sum,{i})=>sum+bins[i],0);
  }
  function parseTime(str) {
    const parts=str.trim().split(":");
    if(parts.length>3||!parts.every((s,i)=>/^\d+$/.test(s)&&(i===0||Number(s)<60)))return NaN;
    return parts.reduce((sum,s)=>sum*60+Number(s),0)*1000;
  }
  function readProfile(s) { return s.reclassifiedZones?.profile||s.zoneDisplayProfile||s.config?.zoneProfile||{}; }
  function readBins(s) {return s.reclassifiedZones?.zoneMs||s.zoneMs||[];}
  function combined(b) {return b.length===5?[b[0]+b[1],b[2]+b[3],b[4]]:b.length===3?b:null;}
  function contextFields(session={},collapsed=true) {
    const c=session.context||{}, num=(key,label,max,val)=>'<label class="field">'+label+'<input name="'+key+'" type="number" min="0" max="'+max+'" step="1" inputmode="numeric" value="'+esc(val??"")+'"></label>';
    const fields='<div class="stack" data-context>'+num("rpe","Overall RPE (0–10)",10,session.rpe??c.rpe)+num("breathing","Breathing difficulty (0–10)",10,c.breathing)+num("legs","Leg / muscle fatigue (0–10)",10,c.legs)+
      '<label class="field">Notes<textarea name="notes" maxlength="16000">'+esc(session.notes??c.notes??"")+'</textarea></label><label class="field">Tags, comma separated<input name="tags" value="'+esc((c.tags||[]).join(", "))+'"></label>'+
      (session.sport==="cycling"?'<label class="field">Bike identity<input name="bikeId" maxlength="160" value="'+esc(c.bikeId)+'"></label>'+num("rpm","Cadence (rpm)",400,c.rpm)+'<label class="field">Resistance setting<input name="resistance" maxlength="160" value="'+esc(c.resistance)+'"></label>':"")+'</div>';
    return collapsed?'<details class="analysis-details"><summary>Effort, notes & context</summary>'+fields+'</details>':fields;
  }
  function readContext(container) {
    const fields=container.querySelector("[data-context]"), ctx={};
    for(const input of fields.querySelectorAll("input,textarea")){
      if(!input.checkValidity()){
        fields.closest("details")?.setAttribute("open","");input.reportValidity();return null;
      }
      const value=input.value.trim();
      if(value)ctx[input.name]=input.name==="tags"?value.split(",").map(x=>x.trim()).filter(Boolean):input.type==="number"?Number(value):value;
    }
    return ctx;
  }
  function contextSummary(s){
    const c=s.context||{};
    const pairs=[["RPE",s.rpe??c.rpe],["Breathing",c.breathing],["Legs",c.legs]].filter(p=>p[1]!=null).map(([k,v])=>k+" "+v+"/10");
    if(c.bikeId)pairs.push(c.bikeId);
    if(c.rpm!=null)pairs.push(c.rpm+" rpm");
    if(c.resistance)pairs.push("Resistance "+c.resistance);
    return [pairs.join(" · "),s.notes||c.notes,(c.tags||[]).join(" · ")].filter(Boolean).map(v=>'<p>'+esc(v)+'</p>').join("");
  }
  function annotationForm(s,mark,open,close,save) {
    const a=mark||{startMs:0}, category=phases.includes(a.label)?a.label:a.label?"Custom":"Drills";
    open("annotation",a.id?"Edit annotation":"Mark workout",'<form class="stack" id="annotation-form"><label class="field">Phase<select name="category">'+options(phases.map(x=>[x,x]),category)+'</select></label><label class="field" data-custom>Custom label<input name="custom" maxlength="120" value="'+esc(category==="Custom"?a.label:"")+'"></label>'+
      '<div class="analysis-fields"><label class="field">Start (min:sec)<input name="start" required value="'+clock(a.startMs)+'"></label><label class="field">End (optional)<input name="end" placeholder="min:sec" value="'+(a.endMs==null?"":clock(a.endMs))+'"></label></div><small class="subtext">Elapsed from the start of the workout · '+clock(s.elapsedMs)+'</small><p class="cue" role="status"></p><button class="primary">Save annotation</button></form>');
    const form=document.getElementById("annotation-form"),f=form.elements;
    const show=()=>{form.querySelector("[data-custom]").hidden=f.category.value!=="Custom";f.custom.required=f.category.value==="Custom";};
    show();f.category.onchange=show;
    form.onsubmit=e=>{
      e.preventDefault();
      // Keep the exact measured cursor time until the displayed time is edited.
      const startMs=f.start.value===clock(a.startMs)?a.startMs:parseTime(f.start.value);
      const endMs=f.end.value.trim()===""?null:a.endMs!=null&&f.end.value===clock(a.endMs)?a.endMs:parseTime(f.end.value);
      if(!Number.isFinite(startMs)||startMs>s.elapsedMs||endMs!=null&&(!Number.isFinite(endMs)||endMs<=startMs||endMs>s.elapsedMs)){
        form.querySelector("[role=status]").textContent="Enter times inside the workout, with the end after the start.";return;
      }
      if(save({id:s.id,annotationId:a.id||"",label:f.category.value==="Custom"?f.custom.value.trim():f.category.value,startMs,endMs}))close();
    };
  }
  function mergeRanges(rows,duration){
    const spans=rows.filter(a=>a.label==="Points / match play"&&a.endMs!=null)
      .map(a=>[Math.max(0,a.startMs),Math.min(duration,a.endMs)]).filter(([a,b])=>b>a).sort((a,b)=>a[0]-b[0]);
    const out=[];
    for(const r of spans){
      const last=out.at(-1);
      if(last&&last[1]>=r[0])last[1]=Math.max(last[1],r[1]);else out.push(r);
    }
    return out;
  }
  function periods(sessions,unit,P){
    const groups=new Map();
    for(const s of sessions){
      const date=P.today(new Date(s.startMs)), key=unit==="month"?date.slice(0,7):P.monday(date);
      if(!groups.has(key))groups.set(key,{key,total:0,sports:{},five:[0,0,0,0,0],three:[0,0,0],legacy:0});
      const row=groups.get(key), b=readBins(s), broad=combined(b);
      row.total+=s.activeMs;row.sports[s.sport]=(row.sports[s.sport]||0)+s.activeMs;
      if(b.length===5)b.forEach((v,i)=>row.five[i]+=v);
      else if(b.length===3)row.legacy+=b.reduce((sum,v)=>sum+v,0);
      if(broad)broad.forEach((v,i)=>row.three[i]+=v);
    }
    return [...groups.values()].sort((a,b)=>b.key.localeCompare(a.key));
  }
  function progress(root,sessions,P,load) {
    const journal=P.exportData(), sports=[...new Set(sessions.map(s=>s.sport))];
    root.innerHTML='<div class="stack"><div class="analysis-fields"><label class="field">Period<select name="period"><option value="week">Weekly</option><option value="month">Monthly</option></select></label><label class="field">HR intensity<select name="bins"><option value="five">Five zones</option><option value="three">Combined PK / VK / MK</option></select></label></div><div data-trends></div>'+
      '<details><summary>Weight & Cooper results</summary><div data-measures></div></details><details data-compare><summary>Compare two workouts</summary><div class="stack" data-comparison></div></details></div>';
    const q=sel=>root.querySelector(sel);
    const rows=(journal.weights||[]).map(v=>[v.date,"Weight",v.kg+" kg"]).concat((journal.cooper||[]).map(v=>[v.date,"Cooper",v.metres+" m"])).sort((a,b)=>b[0].localeCompare(a[0]));
    q("[data-measures]").innerHTML=rows.length?rows.map(r=>'<p>'+r.map(esc).join(" · ")+'</p>').join(""):'<p class="cue">No dated results yet.</p>';
    function trends(){
      const unit=q("[name=period]").value, group=q("[name=bins]").value, names=group==="five"?five:three;
      const groups=periods(sessions,unit,P);
      q("[data-trends]").innerHTML=groups.map(row=>'<article class="analysis-period"><strong>'+(unit==="week"?"Week of ":"")+esc(row.key)+' · '+duration(row.total)+'</strong><p>'+Object.entries(row.sports).map(([k,v])=>esc(sportName(k))+" "+duration(v)).join(" · ")+'</p><div class="zone-chips">'+row[group].map((n,i)=>'<span>'+names[i]+' '+duration(n)+'</span>').join("")+'</div>'+(group==="five"&&row.legacy?'<small>'+duration(row.legacy)+' available in combined zones only</small>':'')+'</article>').join("")||'<p class="cue">No recorded time yet.</p>';
    }
    q("[name=period]").onchange=q("[name=bins]").onchange=trends;trends();
    const panel=q("[data-comparison]");
    let serial=0;
    function fields(sport){
      const subset=sessions.filter(s=>s.sport===sport);
      const entries=subset.map(s=>[s.id,P.today(new Date(s.startMs))+' · '+s.title+' · '+duration(s.activeMs)]);
      panel.innerHTML='<label class="field">Sport<select name="sport">'+options(sports.map(v=>[v,sportName(v)]),sport)+'</select></label>'+
        (subset.length<2?'<p class="cue">Record two workouts of this sport to compare them.</p>':'<label class="field">First workout<select name="a">'+options(entries,entries[0][0])+'</select></label><label class="field">Second workout<select name="b">'+options(entries,entries[1][0])+'</select></label>'+
        (sport==="tennis"?'<label class="field">Section<select name="scope"><option value="all">Whole workout</option><option value="match">Marked match-play ranges</option></select></label>':"")+
        '<label class="field">Compare intensity<select name="zone">'+options([...five,"PK","VK"].map(z=>[z,z]),"PK")+'</select></label><div data-output aria-live="polite"></div>');
      serial++;panel.onchange=e=>{if(e.target.name==="sport")fields(e.target.value);else compare();};
      if(subset.length>=2)compare();
    }
    async function compare(){
      const token=++serial, out=panel.querySelector("[data-output]"), val=n=>panel.querySelector('[name="'+n+'"]')?.value;
      const a=sessions.find(s=>s.id===val("a")),b=sessions.find(s=>s.id===val("b")), zone=val("zone");
      if(a.id===b.id){out.textContent="Select two different workouts.";return;}
      const match=val("scope")==="match";
      out.textContent="Reading workouts…";
      const describe=async s=>{
        let bins=readBins(s),avg=s.avgHr,max=s.maxHr,coverage=s.coverageMs;
        const profile=readProfile(s);
        if(match){
          const spans=mergeRanges(s.annotations||[],s.elapsedMs);
          if(!spans.length)return '<p>'+esc(s.title)+' · No marked match-play range.</p>';
          coverage=0;let weighted=0;max=null;bins=Array(profile.bounds?.length===2?3:5).fill(0);
          for(const [start,end] of spans){
            const r=await window.HeartChart.rangeStats({...s,zoneDisplayProfile:profile},load,start,end);
            coverage+=r.coverageMs;weighted+=r.weightedBpmMs||0;
            if(r.maxHr!=null)max=Math.max(max??0,r.maxHr);
            r.zoneMs?.forEach((v,i)=>{if(i<bins.length)bins[i]+=v;});
          }
          avg=coverage?weighted/coverage:null;
        }
        const zoneTime=intensityTime(zone,bins,profile.bounds,coverage);
        const attribution=s.reclassifiedZones?"Reclassified using selected profile":s.zoneNote||"Recorded zone profile";
        const limits=(profile.bounds||[]).map(x=>x??"—").join(" / ");
        const c=s.context||{}, bike=[c.bikeId,c.rpm!=null?c.rpm+" rpm":"",c.resistance?"Resistance "+c.resistance:""].filter(Boolean);
        return '<article class="analysis-period"><strong>'+esc(s.title)+'</strong><p>Average '+(avg==null?"—":Math.round(avg))+' · Max '+(max??"—")+' bpm</p><p>'+esc(zone)+' '+(zoneTime==null?"unavailable":duration(zoneTime))+' · HR coverage '+duration(coverage)+'</p><small>'+esc(attribution)+(limits?' · '+esc(limits)+' bpm':'')+'</small>'+(bike.length?'<p>'+bike.map(esc).join(" · ")+'</p>':"")+'</article>';
      };
      try{const results=await Promise.all([describe(a),describe(b)]);if(token===serial&&root.isConnected)out.innerHTML=results.join("");}
      catch(e){if(token===serial)out.textContent="Could not read measurements for this comparison.";}
    }
    q("[data-compare]").ontoggle=e=>{if(e.target.open&&!panel.children.length)fields(sports[0]||"");};
  }
  const api={contextFields,readContext,contextSummary,annotationForm,progress,readProfile,readBins,clock,parseTime,mergeRanges,periods,combined,duration,intensityTime};
  if(typeof window!=="undefined")window.SessionAnalysis=api;
  if(typeof module!=="undefined")module.exports=api;
})();
