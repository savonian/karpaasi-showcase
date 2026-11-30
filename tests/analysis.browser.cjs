/* Full packaged UI with synthetic native bridge responses; no Android data is accessed. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(process.env.KARPAASI_PLAYWRIGHT||'playwright');
const assets=path.resolve(__dirname,'../app/src/main/assets');

function installFixture(live) {
  const origin=Date.UTC(2026,10,24,9), bounds=[125,140,155,170], points={};
  function session(id,sport,schema,offset) {
    const startMs=origin-offset*86400000, duration=3600000;
    const zoneProfile={bounds:schema===2?[140,170]:bounds,source:'estimated'};
    const target={type:'zone',from:'PK1',to:'PK1',max:124,resolved:true};
    points[id]=Array.from({length:3600},(_,i)=>[i*1000,i>=1800?160:120,1,startMs+i*1000]);
    return {id,title:id,sport,startMs,elapsedMs:duration,activeMs:duration,entryType:sport==='tennis'?'h10-memory':'sensor-workout',
      config:{sport,zoneProfile,target,profile:{weightKg:72},calorie:{mode:'off'},phases:[]},
      avgHr:140,maxHr:160,coverageMs:duration,missingMs:0,zoneDisplayProfile:zoneProfile,zoneNote:schema===2?'Original three-zone profile':'Original five-zone profile',
      zoneMs:schema===2?[1800000,1800000,0]:[1800000,0,0,1800000,0],calorieMethod:'off',annotations:[],
      sampleIntervalSeconds:1,context:sport==='cycling'?{bikeId:'Gym bike',rpm:84,resistance:'L3'}:{}};
  }
  const sessions=[session('Bike legacy','cycling',2,6),session('Bike new','cycling',3,7),
    session('Tennis A','tennis',2,0),session('Tennis B','tennis',3,32)];
  sessions[2].annotations=[{id:'a1',label:'Points / match play',startMs:1200000,endMs:3000000},{id:'a2',label:'Points / match play',startMs:1800000,endMs:3600000}];
  sessions[3].annotations=[{id:'b1',label:'Points / match play',startMs:0,endMs:600000}];
  const ongoing=session('Cycling now','cycling',3,0);
  ongoing.elapsedMs=900000;ongoing.activeMs=900000;ongoing.currentTarget=ongoing.config.target;ongoing.targetChanges=[];
  points[ongoing.id]=points[ongoing.id].slice(0,901);
  window.trainingFixture={sessions,ongoing,mutations:[]};
  window.Karpaasi={awake:()=>{},status:()=>JSON.stringify({state:'receiving',bpm:138,contact:true,deviceId:'synthetic-test',devices:[]}),
    copyWorkoutReport:value=>{window.trainingFixture.copy=value;return !window.trainingFixture.clipboardDenied;},
    saveWorkoutReport:value=>{window.trainingFixture.file=value;}};
  window.Recorder={call(name,data) {
    const args=JSON.parse(data),s=sessions.find(s=>s.id===args.id)||ongoing;
    const reply={ok:true};
    if(name==='history')reply.sessions=sessions;
    else if(name==='live'){reply.workout=live?ongoing:null;reply.recovery=null;}
    else if(name==='detail')reply.session=s;
    else if(name==='chart'){
      const list=points[args.id], from=args.after||0;
      const next=Math.min(from+1024,list.length);
      reply.series={points:list.slice(from,next),more:next<list.length,next};
    }else{
      window.trainingFixture.mutations.push({name,args});
      if(name==='switchTarget'){
        const choice=args.choice,target=choice==='custom'?{type:'custom',min:args.min,max:args.max,resolved:true}:
          {type:'zone',from:choice,to:choice,min:choice==='PK2'?125:null,max:139,resolved:true};
        ongoing.targetChanges.push({choice,target,elapsedMs:ongoing.elapsedMs});ongoing.currentTarget=target;
      }
      if(name==='annotation'){
        s.annotations=s.annotations.filter(a=>a.id!==args.annotationId);
        s.annotations.push({id:args.annotationId||'added',startMs:args.startMs,endMs:args.endMs,label:args.label});
      }
      if(name==='saveContext') {s.context=args.context;s.rpe=args.context.rpe;s.notes=args.context.notes;}
      if(name==='reclassify')s.reclassifiedZones={profile:args.profile,zoneMs:[1800000,0,0,1800000,0],coverageMs:s.coverageMs,unclassifiedMs:0};
      if(name==='clearReclassification')delete s.reclassifiedZones;
    }
    return JSON.stringify(reply);
  }};
}

async function setup(t,live=false) {
  const browser=await chromium.launch({headless:true,executablePath:process.env.KARPAASI_CHROMIUM||undefined});
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true,timezoneId:'Europe/Helsinki'});
  p.setDefaultTimeout(8000);
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await p.addInitScript(installFixture,live);
  await p.route('https://app.karpaasi.local/**',async route=>{
    const file=new URL(route.request().url()).pathname.slice(1)||'index.html';
    try{await route.fulfill({path:path.join(assets,file)});}catch(e){await route.fulfill({status:404,body:''});}
  });
  await p.goto('https://app.karpaasi.local/index.html');
  return p;
}
const action=(p,name)=>p.locator('[data-action="'+name+'"]').last();
async function checkWidth(p) {
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
}
test('the synthetic workout uses the production chart without entering the recorder, history or exports',async t=>{
  const p=await setup(t);
  await p.locator('.bottomnav').getByRole('button',{name:'History'}).click();
  const snapshot=()=>p.evaluate(()=>JSON.stringify({sessions:trainingFixture.sessions,planner:Planner.exportData().profile,storage:{...localStorage}}));
  const before=await snapshot();
  await p.evaluate(()=>{
    const call=Recorder.call.bind(Recorder);
    window.sampleBridgeCalls=[];
    Recorder.call=(name,args)=>{sampleBridgeCalls.push(name);return call(name,args);};
  });
  await p.getByRole('button',{name:'Explore sample workout'}).click();
  await p.locator('.hr-series .hr-intensity:nth-child(5)').waitFor();
  assert.match(await p.locator('main').innerText(),/Synthetic sample/);
  assert.match(await p.locator('.sample-coverage').innerText(),/29:30 covered, 0:30 gap/);
  assert.equal(await p.locator('.sample-zone progress').evaluateAll(bars=>bars.reduce((sum,b)=>sum+b.value,0)),1770000);
  await p.getByRole('button',{name:'Expand heart-rate chart'}).click();
  const modal=p.getByRole('dialog');
  assert.equal(await modal.locator('.hr-session-name').innerText(),'Cycling intervals (synthetic sample)');
  await modal.getByRole('button',{name:'Select range'}).click();
  const box=await modal.locator('canvas').boundingBox();
  await p.mouse.move(box.x+48,box.y+70);await p.mouse.down();await p.mouse.move(box.x+180,box.y+70,{steps:5});await p.mouse.up();
  await modal.locator('.hr-range-summary:not([hidden])').waitFor();
  assert.equal(await modal.getByRole('button',{name:'Mark range'}).count(),0);
  await p.evaluate(()=>window.handleBack());
  await p.setViewportSize({width:320,height:710});await p.emulateMedia({colorScheme:'dark'});
  await checkWidth(p);
  assert.deepEqual(await p.evaluate(()=>sampleBridgeCalls.filter(n=>n!=='live')),[]);
  await p.evaluate(()=>window.handleBack());
  await p.getByRole('button',{name:'Export',exact:true}).click();
  assert.match(await p.locator('.export-count').innerText(),/4 completed workouts/);
  await p.getByRole('button',{name:'Copy for ChatGPT'}).click();
  assert.doesNotMatch(await p.evaluate(()=>trainingFixture.copy),/synthetic-cycling-intervals|Cycling intervals/);
  assert.equal(await snapshot(),before);
});

test('missing BLE and history-read failures give actionable states while the sample stays available',async t=>{
  const p=await setup(t);
  await p.evaluate(()=>{
    Karpaasi.status=()=>JSON.stringify({state:'bluetooth_unavailable',message:'Bluetooth Low Energy is unavailable on this device.',devices:[]});
    Karpaasi.stopScan=()=>{};
    const call=Recorder.call.bind(Recorder);
    Recorder.call=(name,args)=>name==='history'?'{"error":"Read failed"}':call(name,args);
  });
  await p.getByRole('button',{name:'Bluetooth unavailable'}).click();
  const modal=p.getByRole('dialog');
  assert.match(await modal.innerText(),/Bluetooth Low Energy is unavailable/);
  assert.equal(await modal.getByRole('button',{name:'Find Polar H10'}).count(),0);
  await modal.getByRole('button',{name:'Explore sample workout'}).click();
  await p.getByRole('heading',{name:'Cycling intervals'}).waitFor();
  await p.evaluate(()=>window.handleBack());
  await p.getByRole('heading',{name:'Workout history unavailable'}).waitFor();
  assert.equal(await p.getByText('No workouts recorded yet').count(),0);
  await p.getByRole('button',{name:'Explore sample workout'}).click();
  await p.getByRole('heading',{name:'Cycling intervals'}).waitFor();
});
test('phone history opens recorded dates and exports the same workout period to clipboard or Files',async t=>{
  const p=await setup(t);
  await p.locator('.bottomnav').getByRole('button',{name:'History'}).click();
  await p.getByRole('button',{name:'Calendar',exact:true}).click();
  await p.getByLabel('Jump to training month').selectOption('2026-10');
  await p.locator('[data-hc-workout="Tennis B"]').first().click();
  await p.getByRole('button',{name:'All workouts'}).click();
  assert.equal(await p.getByLabel('Jump to training month').inputValue(),'2026-10');
  await checkWidth(p);
  await p.getByRole('button',{name:'Export',exact:true}).click();
  assert.match(await p.locator('.export-count').innerText(),/4 completed workouts/);
  await p.getByRole('button',{name:'Copy for ChatGPT'}).click();
  const report=await p.evaluate(()=>trainingFixture.copy);
  assert.match(report,/Bike legacy/);assert.match(report,/Tennis B/);
  await p.getByRole('button',{name:'Save full report (.txt)'}).click();
  assert.equal(await p.evaluate(()=>trainingFixture.file),report);
  await p.getByRole('button',{name:'Download workouts (.json)'}).click();
  assert.deepEqual(await p.evaluate(()=>trainingFixture.mutations.at(-1)),{name:'bulkExport',args:{}});
  await p.getByLabel('Workout period').selectOption('custom');
  await p.getByLabel('From',{exact:true}).fill('2026-10-23');
  await p.getByLabel('Through',{exact:true}).fill('2026-10-23');
  assert.match(await p.locator('.export-count').innerText(),/1 completed workout/);
  await p.getByRole('button',{name:'Copy for ChatGPT'}).click();
  const one=await p.evaluate(()=>trainingFixture.copy);
  assert.match(one,/Tennis B/);assert.doesNotMatch(one,/Bike legacy/);
  await p.getByRole('button',{name:'Download workouts (.json)'}).click();
  assert.deepEqual(await p.evaluate(()=>trainingFixture.mutations.at(-1).args),{from:'2026-10-23',to:'2026-10-23'});
  await p.evaluate(()=>{trainingFixture.clipboardDenied=true;});
  await p.getByRole('button',{name:'Copy for ChatGPT'}).click();
  assert.equal(await p.getByRole('textbox',{name:'Workout report text'}).inputValue(),one);
  assert.match(await p.locator('[data-report-status]').innerText(),/selected report text/);
  await p.getByLabel('From',{exact:true}).fill('2026-10-24');
  assert.equal(await p.getByRole('button',{name:'Download workouts (.json)'}).isDisabled(),true);
  await checkWidth(p);
});
test('multipart report can be pasted in order or saved together',async t=>{
  const p=await setup(t);
  await p.evaluate(()=>{trainingFixture.sessions[0].context.notes='Long note '.repeat(3800);});
  await p.locator('.bottomnav').getByRole('button',{name:'History'}).click();
  await p.getByRole('button',{name:'Export',exact:true}).click();
  const part=p.getByLabel('Report part'),count=await part.locator('option').count();
  assert.ok(count>1);
  const values=[];
  for(let i=0;i<count;i++){
    await part.selectOption(String(i));
    await p.getByRole('button',{name:'Copy part '+(i+1)+' of '+count}).click();
    const value=await p.evaluate(()=>trainingFixture.copy);
    assert.ok(value.length<=14000);values.push(value);
    assert.match(await part.locator('option:checked').innerText(),/✓/);
  }
  await p.getByRole('button',{name:'Save full report (.txt)'}).click();
  assert.equal(await p.evaluate(()=>trainingFixture.file),values.join('\n\n'));
});
test('History compares two recorded zone schemes, weighted match-play ranges and context on a phone',async t=>{
  const p=await setup(t);
  await p.locator('.bottomnav').getByRole('button',{name:'History'}).click();
  await p.getByText('Progress & comparisons',{exact:true}).click();
  await p.getByLabel('Period').selectOption('month');
  await p.getByLabel('HR intensity').selectOption('three');
  assert((await p.locator('[data-trends]').innerText()).includes('2026-10'));
  await p.getByText('Compare two workouts',{exact:true}).click();
  await p.getByLabel('Compare intensity').selectOption('PK2');
  await p.waitForFunction(()=>document.querySelector('[data-output]').innerText.includes('unavailable'));
  assert((await p.locator('[data-output]').innerText()).includes('84 rpm'));
  await p.getByLabel('Sport').selectOption('tennis');
  await p.getByLabel('Section').selectOption('match');
  await p.waitForFunction(()=>document.querySelector('[data-output]').innerText.includes('Average 150'));
  const compare=await p.locator('[data-output]').innerText();
  assert.match(compare,/Average 120/);assert.match(compare,/HR coverage 40 min/);
  await checkWidth(p);
  await p.locator('[data-action="detail"][data-value="Bike legacy"]').click();
  await p.waitForFunction(()=>document.querySelector('.hr-series .hr-legend')?.children.length===3);
  await action(p,'chooseZones').click();
  await p.getByRole('button',{name:'Calculate five zones'}).click();
  await p.waitForFunction(()=>document.querySelector('.hr-series .hr-legend')?.children.length===5);
  await action(p,'originalZones').click();
  await p.waitForFunction(()=>document.querySelector('.hr-series .hr-legend')?.children.length===3);
  await p.getByText('Effort & context',{exact:true}).first().click();
  await action(p,'context').click();
  await p.getByLabel('Breathing difficulty (0–10)').fill('3');
  await p.getByLabel('Leg / muscle fatigue (0–10)').fill('8');
  await p.getByLabel('Tags, comma separated').fill('sleep, court');
  await p.getByRole('button',{name:'Save details'}).click();
  assert.equal(await p.evaluate(()=>trainingFixture.sessions[0].context.legs),8);
  assert.deepEqual(await p.evaluate(()=>trainingFixture.sessions[0].context.tags),['sleep','court']);
  await action(p,'addAnnotation').click();
  await p.getByLabel('Phase').selectOption('Custom');
  await p.getByLabel('Custom label').fill('Recovery spin');
  await p.getByLabel('Start (min:sec)').fill('2:10');await p.getByLabel('End (optional)').fill('4:10');
  await p.getByRole('button',{name:'Save annotation'}).click();
  assert.match(await p.locator('.annotation-row').innerText(),/Recovery spin/);
  await checkWidth(p);
});
test('live target and annotation controls preserve the journal and issue only requested commands',async t=>{
  const p=await setup(t,true);
  await p.getByRole('button',{name:'PK2',exact:true}).click();
  await p.waitForFunction(()=>document.querySelector('[data-action=switchTarget][data-value=PK2]').getAttribute('aria-pressed')==='true');
  assert.match(await p.locator('#active-target').innerText(),/125–139 bpm/);
  await p.getByRole('button',{name:'Custom',exact:true}).click();
  await p.getByLabel('Minimum bpm').fill('115');await p.getByLabel('Maximum bpm').fill('130');
  await p.getByRole('button',{name:'Use target'}).click();
  await p.waitForFunction(()=>document.querySelector('#active-target').innerText.includes('115–130 bpm'));
  await p.getByRole('button',{name:'Expand heart-rate chart'}).click();
  await p.evaluate(()=>window.handleBack());
  assert.equal(await p.getByRole('dialog').count(),0);
  await p.getByRole('button',{name:'Mark workout',exact:true}).click();
  await p.getByLabel('Phase').selectOption('Cooldown');
  await p.getByRole('button',{name:'Save annotation'}).click();
  assert.equal(await p.locator('#elapsed-clock').innerText(),'15:00');
  const events=await p.evaluate(()=>trainingFixture.mutations);
  assert.deepEqual(events.map(x=>x.name),['switchTarget','switchTarget','annotation']);
  assert.equal(events[2].args.startMs,900000);
  await p.getByText('Time at HR intensity',{exact:true}).click();
  await p.waitForFunction(()=>document.querySelector('#zone-chips').innerText.includes('PK1'));
  await checkWidth(p);
});
