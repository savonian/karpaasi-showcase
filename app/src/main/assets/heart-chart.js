/* ECG and workout recording have independent lifecycles. This view only pages the HR journal. */
(() => {
  "use strict";
  const M = typeof module !== "undefined" && module.exports ? require("./heart-model.js") : window.HeartModel;
  const windows = [["5 min",300000],["15 min",900000],["Full",0]];
  const left = 36, right = 9, top = 12, bottom = 27;
  const icon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/></svg>';
  function time(ms) {
    const sec = Math.floor(Math.max(0,ms||0)/1000), mins = Math.floor(sec/60);
    return (mins>=60 ? Math.floor(mins/60)+":"+String(mins%60).padStart(2,"0") : mins)+":"+String(sec%60).padStart(2,"0");
  }
  function profile(s) { return (s.zoneDisplayProfile || s.config?.zoneProfile)?.bounds || []; }
  function interval(s) { return s.entryType==="h10-memory" ? (s.sampleIntervalSeconds || 1)*1000 : 0; }
  function zoneName(bpm,bounds) {const z=M.zones(bounds);return z[M.zoneIndex(bpm,z)]?.name || "Unclassified";}
  function timeInZones(values,coverageMs,combined=false) {
    const five = values?.length===5, three = values?.length===3;
    if (!five&&!three) return '<span class="series-note">No recorded zone breakdown.</span>';
    const names = five&&!combined ? ["PK1","PK2","VK1","VK2","MK"] : ["PK","VK","MK"];
    const valuesToShow = five&&combined ? [values[0]+values[1],values[2]+values[3],values[4]] : values;
    const colors=names.length===5 ? [0,1,2,3,4] : [1,3,4];
    return names.map((name,i)=>{
      const ms=valuesToShow[i]||0;
      const share=Number.isFinite(coverageMs)&&coverageMs>0 ? ", "+Math.round(ms*100/coverageMs)+"%" : "";
      return '<span class="hr-intensity" data-band="'+colors[i]+'"><i></i>'+name+' <b>'+time(ms)+share+'</b></span>';
    }).join("");
  }
  const rangeControls=()=>'<div class="chart-window hr-windows" role="group" aria-label="Chart time range">'+windows.map(([label,ms])=>
    '<button type="button" data-window="'+ms+'">'+label+'</button>').join("")+'</div>';
  const plot=()=>'<div class="hr-plot"><small class="hr-unit">bpm</small><canvas role="img" aria-label="Heart rate over elapsed workout time"></canvas><small class="hr-time-unit">Elapsed time</small></div>';
  function markup() {
    return '<div class="hr-series"><div class="hr-bar"><h2>Heart rate</h2>'+rangeControls()+
      '<button class="hr-expand" type="button" data-expand aria-label="Expand heart-rate chart" title="Expand chart">'+icon+'</button></div>'+
      plot()+'<div class="hr-legend" aria-label="Heart-rate zones"></div><small class="series-note">Loading heart rate…</small></div>';
  }
  function dialogMarkup() {
    return '<div class="hr-full-head"><div><small class="hr-session-name"></small><h2>Heart rate</h2></div>'+
      '<button type="button" data-close class="hr-close" aria-label="Close full-screen chart">Close <span aria-hidden="true">×</span></button></div>'+
      '<div class="hr-tools">'+rangeControls()+'<button type="button" class="hr-line-button" data-latest></button></div>'+
      plot()+'<div class="hr-inspection" aria-live="off"></div><div class="hr-tool-row"><div class="chart-window" role="group" aria-label="Chart interaction">'+
      [["inspect","Inspect"],["pan","Pan"],["range","Select range"]].map(([mode,label])=>'<button type="button" data-mode="'+mode+'">'+label+'</button>').join("")+
      '</div><div class="hr-zoom"><button type="button" data-zoom="2" aria-label="Zoom in">+</button><button type="button" data-zoom="0.5" aria-label="Zoom out">−</button></div></div>'+
      '<div class="hr-range-summary" hidden></div><div class="hr-legend" aria-label="Heart-rate zones"></div><small class="series-note"></small>';
  }
  let active=null;
  function endOf(chart) {return Math.max(1000,chart.session.elapsedMs||0,chart.lastElapsed);}
  function viewOf(chart) {
    const end=endOf(chart);
    return chart.manualView ? M.viewport(chart.manualView[0],chart.manualView[1]-chart.manualView[0],end)
      : M.viewport(chart.span ? end-chart.span : 0,chart.span || end,end);
  }
  function surface(chart) {return chart.dialog || chart.box;}
  function buttons(chart) {
    for(const b of surface(chart).querySelectorAll("[data-window]")) b.setAttribute("aria-pressed", !chart.manualView && chart.span===Number(b.dataset.window));
    for(const b of surface(chart).querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed",b.dataset.mode===chart.mode);
  }
  function errorNote(chart) {
    surface(chart).querySelector(".series-note").textContent="Chart data could not be loaded. Reopen the workout to retry.";
  }
  function requestDraw(chart) {
    if(active!==chart||!chart.box.isConnected||!chart.worker||chart.requested)return;
    chart.requested=requestAnimationFrame(()=>{
      chart.requested=0;
      if(active!==chart||!chart.box.isConnected)return;
      const canvas=surface(chart).querySelector("canvas"), width=canvas.clientWidth;
      if(!width)return;
      chart.seq++;
      chart.worker.postMessage({op:"frame",seq:chart.seq,view:viewOf(chart),total:endOf(chart),width:Math.max(1,width-left-right),
        bounds:profile(chart.session),cursor:chart.cursor,selection:chart.selection});
    });
  }
  function showLegend(el,bands) {
    const key=JSON.stringify(bands.map(b=>[b.name,b.range,b.color]));
    if(el.dataset.key===key)return;
    el.dataset.key=key;
    el.replaceChildren();
    for(const z of bands) {
      const item=document.createElement("span");
      item.className="hr-intensity";item.dataset.band=z.color;
      item.append(document.createElement("i"),z.name+" "+(z.known?z.range+" bpm":z.range.toLowerCase()));
      el.append(item);
    }
  }
  const localStamp=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Helsinki",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  function detail(chart,f) {
    const box=chart.dialog;
    if(!box)return;
    const inspect=box.querySelector(".hr-inspection"),p=f.inspected;
    let label="";
    if(f.cursor!=null) {
      if(!p)label=time(f.cursor)+", No measurement";
      else {
        const utc=p.wall ?? (Number.isFinite(chart.session.startMs) ? chart.session.startMs+p.elapsed : null);
        label=time(p.elapsed)+", "+p.bpm+" bpm, "+p.zone+(utc!=null?", "+localStamp.format(utc)+" Helsinki":"");
      }
    } else if(chart.mode==="range") label="Drag across the graph to select a time range.";
    else if(chart.mode==="pan") label="Drag to pan. Pinch to zoom or double-tap to reset.";
    else label="Touch a measurement to see its time, HR and zone.";
    if(f.cursor!=null) {
      const t=p?.elapsed??f.cursor;
      const labels=(chart.session.annotations || []).filter(a=>a.startMs<=t && t<=(a.endMs??a.startMs+1000)).map(a=>a.label);
      if(labels.length)label+=", "+labels.join(" / ");
    }
    if(inspect.textContent!==label)inspect.textContent=label;
    const panel=box.querySelector(".hr-range-summary"),stats=f.stats;
    panel.hidden=!stats;
    if(stats) {
      const title=time(f.selection[0])+" – "+time(f.selection[1]);
      const summary=stats.avgHr==null?"Average unavailable":Math.round(stats.avgHr)+" bpm average";
      const text=summary+", "+(stats.maxHr==null?"maximum unavailable":stats.maxHr+" bpm max")+", "+time(stats.coverageMs)+" covered, "+time(stats.missingMs)+" missing";
      const mark=chart.allowMark?'<button type="button" class="hr-line-button" data-mark>Mark range</button>':"";
      const html='<div class="hr-selected"><strong>'+title+'</strong>'+mark+'</div><p>'+text+'</p>'+
        (stats.zoneMs.length?'<div class="hr-legend">'+timeInZones(stats.zoneMs,stats.coverageMs)+'</div>':"");
      if(panel.innerHTML!==html)panel.innerHTML=html;
    }
  }
  function xTicks(view,width) {
    const span=view[1]-view[0], labelWidth=span>=3600000||view[1]>=3600000?64:46;
    const desired=span/Math.max(1,Math.floor(width/labelWidth));
    const steps=[1000,2000,5000,10000,15000,30000,60000,120000,300000,600000,900000,1800000,3600000,7200000,14400000,43200000,86400000];
    const step=steps.find(n=>n>=desired) || Math.ceil(desired/86400000)*86400000;
    const out=[];
    for(let t=Math.ceil(view[0]/step)*step;t<=view[1];t+=step)out.push(t);
    return out;
  }
  function draw(chart,f) {
    const host=surface(chart),canvas=host.querySelector("canvas");
    if(!canvas.isConnected)return;
    const expanded=!!chart.dialog;
    const minHeight=top+bottom+(f.ticks.length-1)*(expanded?18:15);
    const targetHeight=expanded ? Math.max(minHeight,Math.round(window.innerHeight*(window.innerWidth>window.innerHeight?0.52:0.48))) : Math.max(180,minHeight);
    const w=canvas.clientWidth,h=targetHeight;
    if(!w)return;
    if(canvas.style.height!==h+"px")canvas.style.height=h+"px";
    const dpr=Math.min(2,window.devicePixelRatio||1),cw=Math.round(w*dpr),ch=Math.round(h*dpr);
    if(canvas.width!==cw||canvas.height!==ch){canvas.width=cw;canvas.height=ch;}
    const ctx=canvas.getContext("2d"),css=getComputedStyle(canvas);
    const color=name=>css.getPropertyValue(name).trim();
    const x1=left,x2=w-right,y1=top,y2=h-bottom,span=f.view[1]-f.view[0];
    const x=t=>x1+(t-f.view[0])*(x2-x1)/span,y=hr=>y2-(hr-f.low)*(y2-y1)/(f.high-f.low);
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
    ctx.font="11px sans-serif";ctx.textBaseline="middle";
    function line(ax,ay,bx,by) {ctx.beginPath();ctx.moveTo(ax,ay);ctx.lineTo(bx,by);ctx.stroke();}
    ctx.save();ctx.beginPath();ctx.rect(x1,y1,x2-x1,y2-y1);ctx.clip();
    for(const z of f.bands) {
      if(!z.known)continue;
      const a=y(Math.min(f.high,z.hi)),b=y(Math.max(f.low,z.lo));
      if(b>a){ctx.fillStyle=color("--hr-fill-"+z.color);ctx.fillRect(x1,a,x2-x1,b-a);}
    }
    ctx.lineWidth=0.7;ctx.strokeStyle=color("--hr-grid");
    for(const v of f.ticks)line(x1,y(v),x2,y(v));
    ctx.setLineDash([4,3]);ctx.lineWidth=1;
    for(const v of f.boundaries){ctx.strokeStyle=color("--hr-boundary");line(x1,y(v),x2,y(v));}
    ctx.setLineDash([]);
    if(expanded) {
      for(const a of chart.session.annotations || []) {
        if(!Number.isFinite(a.startMs)||a.startMs>f.view[1]||(a.endMs??a.startMs)<f.view[0])continue;
        ctx.strokeStyle=color("--muted");ctx.lineWidth=1;
        const ax=x(a.startMs),ex=x(a.endMs??a.startMs);
        ctx.beginPath();ctx.moveTo(ax,y1+2);ctx.lineTo(ax,y1+8);ctx.lineTo(Math.max(ex,ax+3),y1+8);ctx.lineTo(Math.max(ex,ax+3),y1+2);ctx.stroke();
      }
    }
    if(f.selection) {
      ctx.fillStyle=color("--hr-selection");ctx.fillRect(x(f.selection[0]),y1,x(f.selection[1])-x(f.selection[0]),y2-y1);
      ctx.strokeStyle=color("--muted");ctx.lineWidth=1;
      for(const t of f.selection)line(x(t),y1,x(t),y2);
    }
    ctx.strokeStyle=color("--ink");ctx.fillStyle=color("--ink");ctx.lineWidth=expanded?2:1.8;
    ctx.lineJoin="round";ctx.beginPath();
    let run=null;
    for(const p of f.points) {
      if(run!==p[2]){ctx.moveTo(x(p[0]),y(p[1]));ctx.fillRect(x(p[0])-1,y(p[1])-1,2,2);run=p[2];}
      else ctx.lineTo(x(p[0]),y(p[1]));
    }
    ctx.stroke();
    if(f.cursor!=null) {
      const p=f.inspected,cx=x(p?p.elapsed:f.cursor);
      ctx.strokeStyle=color("--ink");ctx.lineWidth=1;ctx.setLineDash([3,3]);line(cx,y1,cx,y2);ctx.setLineDash([]);
      if(p){ctx.beginPath();ctx.arc(cx,y(p.bpm),4,0,Math.PI*2);ctx.fillStyle=color("--card");ctx.fill();ctx.lineWidth=2;ctx.stroke();}
    }
    ctx.restore();
    ctx.fillStyle=color("--muted");ctx.textAlign="right";
    for(const n of f.ticks)ctx.fillText(String(n),x1-6,y(n));
    for(const t of xTicks(f.view,x2-x1)) {
      const label=time(t),half=ctx.measureText(label).width/2;
      ctx.textAlign="center";ctx.fillText(label,Math.max(x1+half,Math.min(x2-half,x(t))),h-10);
    }
    showLegend(host.querySelector(":scope > .hr-legend"),f.bands);
    const msg=[chart.session.zoneNote,chart.reconstructed?"Elapsed time reconstructed from recorded phone times.":"",
      chart.failed?"Chart data could not be loaded.":!f.points.length?(chart.loading?"Loading measurements…":"No HR measurements in this window."):""].filter(Boolean).join(" ");
    host.querySelector(".series-note").textContent=msg;
    canvas.setAttribute("aria-label","Heart rate, "+f.low+" to "+f.high+" bpm, elapsed "+time(f.view[0])+" to "+time(f.view[1]));
    buttons(chart);detail(chart,f);
  }
  function setWindow(chart,ms) {chart.span=ms;chart.manualView=null;chart.cursor=null;chart.selection=null;requestDraw(chart);}
  function eventFraction(chart,event) {
    const canvas=surface(chart).querySelector("canvas"),rect=canvas.getBoundingClientRect();
    return Math.min(1,Math.max(0,(event.clientX-rect.left-left)/Math.max(1,rect.width-left-right)));
  }
  function tAt(view,fraction){return view[0]+(view[1]-view[0])*fraction;}
  function gestures(chart,canvas) {
    const fingers=new Map();
    let origin=null,pinch=null,tap=null,suppressTap=false;
    function startOne(p) {
      const view=viewOf(chart),fraction=eventFraction(chart,p);
      origin={view,fraction,t:tAt(view,fraction),x:p.clientX,y:p.clientY};
    }
    function geometry() {
      const [a,b]=[...fingers.values()];
      return {d:Math.max(2,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)),center:eventFraction(chart,{clientX:(a.clientX+b.clientX)/2})};
    }
    canvas.onpointerdown=e=>{
      if(e.button!==0||fingers.size>=2)return;
      fingers.set(e.pointerId,e);canvas.setPointerCapture(e.pointerId);
      if(fingers.size===2){
        pinch={...geometry(),view:viewOf(chart)};origin=null;tap=null;suppressTap=true;chart.cursor=null;return;
      }
      suppressTap=false;startOne(e);
      if(chart.mode==="inspect"){chart.cursor=origin.t;requestDraw(chart);}
      if(chart.mode==="range"){chart.selection=null;chart.cursor=null;requestDraw(chart);}
    };
    canvas.onpointermove=e=>{
      if(!fingers.has(e.pointerId))return;
      fingers.set(e.pointerId,e);
      if(fingers.size===2 && pinch) {
        const g=geometry();
        chart.manualView=M.zoom(pinch.view,g.d/pinch.d,pinch.center,g.center,endOf(chart));requestDraw(chart);return;
      }
      if(!origin||suppressTap)return;
      const frac=eventFraction(chart,e);
      if(chart.mode==="pan")chart.manualView=M.pan(origin.view,frac-origin.fraction,endOf(chart));
      else if(chart.mode==="range") {
        const other=tAt(origin.view,frac);
        chart.selection=other===origin.t?null:[Math.min(origin.t,other),Math.max(origin.t,other)].map(Math.round);
      } else chart.cursor=tAt(viewOf(chart),frac);
      requestDraw(chart);
    };
    function release(e) {
      if(!fingers.has(e.pointerId))return;
      if(e.type==="pointerup" && fingers.size===1 && origin && !suppressTap) {
        if(Math.hypot(e.clientX-origin.x,e.clientY-origin.y)<8){
          const stamp=performance.now();
          if(tap && stamp-tap.stamp<360 && Math.hypot(e.clientX-tap.x,e.clientY-tap.y)<24){
            setWindow(chart,0);tap=null;
          }else tap={stamp,x:e.clientX,y:e.clientY};
        }else tap=null;
      }
      fingers.delete(e.pointerId);origin=null;pinch=null;
      if(fingers.size)suppressTap=true;
    }
    canvas.onpointerup=release;canvas.onpointercancel=release;canvas.onlostpointercapture=release;
    canvas.addEventListener("wheel",e=>{
      e.preventDefault();
      const view=viewOf(chart),fraction=eventFraction(chart,e);
      chart.manualView=e.shiftKey ? M.pan(view,-e.deltaY/Math.max(1,canvas.clientWidth),endOf(chart))
        : M.zoom(view,Math.exp(-Math.sign(e.deltaY)*0.2),fraction,fraction,endOf(chart));
      requestDraw(chart);
    },{passive:false});
    canvas.onkeydown=e=>{
      if(!["ArrowLeft","ArrowRight","+","=","-","Home"].includes(e.key))return;
      e.preventDefault();
      const view=viewOf(chart),span=view[1]-view[0];
      if(e.key==="Home"){setWindow(chart,0);return;}
      if(e.key==="+"||e.key==="="||e.key==="-")chart.manualView=M.zoom(view,e.key==="-"?0.5:2,0.5,0.5,endOf(chart));
      else if(chart.mode==="pan")chart.manualView=M.pan(view,e.key==="ArrowRight"?-0.2:0.2,endOf(chart));
      else chart.cursor=Math.max(view[0],Math.min(view[1],(chart.cursor??view[0])+(e.key==="ArrowRight"?1:-1)*Math.max(1000,span/100)));
      requestDraw(chart);
    };
  }
  function bind(chart,host) {
    host.onclick=e=>{
      const b=e.target.closest("button");if(!b)return;
      if(b.hasAttribute("data-window")) setWindow(chart,Number(b.dataset.window));
      else if(b.hasAttribute("data-expand"))expand(chart);
      else if(b.hasAttribute("data-close"))closeExpanded();
      else if(b.hasAttribute("data-mode")){
        chart.mode=b.dataset.mode;chart.cursor=null;
        if(chart.mode!=="range")chart.selection=null;
        requestDraw(chart);
      }else if(b.hasAttribute("data-zoom")){
        chart.manualView=M.zoom(viewOf(chart),Number(b.dataset.zoom),.5,.5,endOf(chart));requestDraw(chart);
      }else if(b.hasAttribute("data-latest")){
        setWindow(chart,chart.manualView ? chart.manualView[1]-chart.manualView[0] : chart.span);
      }else if(b.hasAttribute("data-mark")&&chart.allowMark&&chart.selection){
        const [startMs,endMs]=chart.selection;
        closeExpanded();document.dispatchEvent(new CustomEvent("karpaasimarkrange",{detail:{id:chart.session.id,startMs,endMs}}));
      }
    };
  }
  function expand(chart) {
    if(chart.dialog)return;
    const d=document.createElement("dialog");
    d.className="hr-full";d.setAttribute("aria-label","Full-screen heart-rate chart");
    d.innerHTML=dialogMarkup();
    d.querySelector(".hr-session-name").textContent=chart.session.title || "Workout";
    d.querySelector("[data-latest]").textContent=chart.live?"Live":"Latest";
    const canvas=d.querySelector("canvas");canvas.tabIndex=0;
    document.body.append(d);chart.dialog=d;document.documentElement.classList.add("hr-expanded");
    bind(chart,d);gestures(chart,canvas);
    d.addEventListener("cancel",e=>{e.preventDefault();closeExpanded();});
    d.showModal();chart.resize.observe(d);requestDraw(chart);
  }
  function closeExpanded(){
    const chart=active,d=chart?.dialog;if(!d)return false;
    chart.resize.unobserve(d);chart.dialog=null;chart.cursor=null;chart.selection=null;
    d.close();d.remove();document.documentElement.classList.remove("hr-expanded");
    requestDraw(chart);return true;
  }
  function dispose() {
    const chart=active;if(!chart)return;
    closeExpanded();chart.resize.disconnect();chart.worker?.terminate();cancelAnimationFrame(chart.requested);
    active=null;
  }
  function makeChart(box,session,live,allowMark) {
    dispose();
    const chart={box,session,live,allowMark,span:live?300000:0,manualView:null,mode:"inspect",cursor:null,selection:null,
      seq:0,after:0,lastElapsed:0,loading:false,completed:false,reconstructed:false,requested:0};
    active=chart;
    chart.resize=new ResizeObserver(()=>requestDraw(chart));chart.resize.observe(box);
    try{
      chart.worker=window.createHeartWorker();
      chart.worker.onmessage=({data})=>{
        if(active!==chart||!box.isConnected)return;
        if(data.error){chart.failed=true;errorNote(chart);return;}
        if(data.seq===chart.seq)draw(chart,data.frame);
      };
      chart.worker.onerror=()=>{chart.failed=true;errorNote(chart);};
      chart.worker.postMessage({op:"init",interval:interval(session)});
    }catch(e){chart.failed=true;errorNote(chart);}
    bind(chart,box);
    return chart;
  }
  function update(box,session,load,live,{allowMark=true}={}) {
    if(!box||!session)return;
    const chart=active?.box===box && active.session.id===session.id ? active : makeChart(box,session,live,allowMark);
    chart.session=session;
    if(!chart.worker)return;
    requestDraw(chart);
    if(chart.loading||(!live&&chart.completed)||chart.failed)return;
    chart.loading=true;
    async function page() {
      if(active!==chart||!box.isConnected){chart.loading=false;return;}
      try {
        const part=await load(session.id,chart.after);
        if(active!==chart)return;
        if(!part || !Array.isArray(part.points))throw Error("Missing chart page");
        chart.worker.postMessage({op:"append",points:part.points});
        for(const p of part.points)if(p[0]>chart.lastElapsed)chart.lastElapsed=p[0];
        if(part.more && part.next<=chart.after)throw Error("Invalid chart cursor");
        chart.after=part.next;chart.reconstructed ||= !!part.reconstructed;
        if(part.more){setTimeout(page,0);return;}
        chart.completed=true;
      }catch(e){chart.failed=true;errorNote(chart);}
      chart.loading=false;requestDraw(chart);
    }
    page();
  }
  async function rangeStats(session,load,startMs,endMs) {
    const worker=window.createHeartWorker();
    try {
      const reply=new Promise((resolve,reject)=>{
        worker.onerror=()=>reject(Error("HR analysis worker unavailable"));
        worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.stats);
      });
      worker.postMessage({op:"init",interval:interval(session)});
      let after=0;
      for(;;) {
        const p=await load(session.id,after);
        if(!p||!Array.isArray(p.points))throw Error("Workout observations unavailable");
        worker.postMessage({op:"append",points:p.points});
        if(!p.more)break;
        if(p.next<=after)throw Error("Invalid chart cursor");
        after=p.next;await new Promise(resolve=>setTimeout(resolve,0));
      }
      const end=Math.min(session.elapsedMs??endMs,endMs);
      worker.postMessage({op:"stats",start:Math.max(0,startMs),end,bounds:profile(session)});
      return await reply;
    }finally{worker.terminate();}
  }
  if(typeof window!=="undefined"){
    window.HeartChart={markup,update,dispose,closeExpanded,timeInZones,zoneName,rangeStats,selection:()=>active?.selection?.slice() || null};
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change",()=>{if(active)requestDraw(active);});
  }
  if(typeof module!=="undefined")module.exports={timeInZones,xTicks,reduce(points,start,end,width,gap){
    const journal=new M.Journal();journal.gap=gap;journal.append(points);return journal.display(start,end,width,false);
  }};
})();
