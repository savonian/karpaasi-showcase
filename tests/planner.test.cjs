"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const plannerPath = require.resolve("../app/src/main/assets/planner.js");

function freshPlanner(withRules=true) {
  const entries = new Map();
  global.localStorage = {getItem:key=>entries.get(key) ?? null,setItem:(key,value)=>entries.set(key,value)};
  delete require.cache[plannerPath];
  const p=require(plannerPath);
  if (!withRules) return p;
  // Synthetic recurrence fixtures exercise plan editing independently of the empty initial calendar.
  const key="karpaasi.planner.v1", state=JSON.parse(localStorage.getItem(key)), start=p.monday(p.today());
  const defs=[
    ["class-a",0,"easy","evening","planned"],["series-b",1,"strength","afternoon","planned"],
    ["class-c",3,"easy","afternoon","planned"],["mid-bike",2,"bike","morning","optional"],
    ["mid-mate",4,"easy","morning","planned"],["weekend",5,"long","morning","optional"]
  ];
  state.rules=defs.map(([id,offset,kind,placement,status])=>{
    const fixture=p.templates().find(t=>t.template===(kind==="strength"?"pull":kind));
    return {id,versions:[{from:start,offset,item:{...fixture,placement,status,title:"Example "+id}}]};
  });
  localStorage.setItem(key,JSON.stringify(state)); delete require.cache[plannerPath];
  return require(plannerPath);
}
function seeded(p,id,offset=0) {
  return p.lookup(id+"@"+p.addDays(p.monday(p.today()),7*offset));
}

test("Helsinki local dates retain a Monday week across both clock changes",()=>{
  const p=freshPlanner();
  for (const [iso,expected] of [
    ["2026-03-28T21:59:59Z","2026-03-28"],["2026-03-28T22:00:00Z","2026-03-29"],
    ["2026-03-29T20:59:59Z","2026-03-29"],["2026-03-29T21:00:00Z","2026-03-30"],
    ["2026-10-24T21:00:00Z","2026-10-25"],["2026-10-25T21:59:59Z","2026-10-25"],
    ["2026-10-25T22:00:00Z","2026-10-26"]
  ]) assert.equal(p.today(new Date(iso)),expected);
  assert.equal(p.monday("2026-03-29"),"2026-03-23");
  assert.equal(p.addDays("2026-10-24",2),"2026-10-26");
});
test("first run has an empty calendar and profile with independently editable estimated sport zones",()=>{
  const p=freshPlanner(false), state=p.exportData(), profile=p.profile();
  assert.equal(state.schemaVersion,3);
  assert.deepEqual(p.week(p.today()).flat(),[]);
  assert.deepEqual(state.weights,[]);assert.deepEqual(state.cooper,[]);
  for(const k of ["age","birthYear","heightCm","weightKg","estimatedMaxHr","restHr","maxHr","sex"])
    assert.equal(profile[k],null);
  assert.equal(profile.trainingBackground,"");assert.equal(profile.goals,"");
  assert.equal(profile.zoneAlertSeconds,20);assert.equal(profile.zoneAlerts,false);
  for(const v of Object.values(state.zones)) {
    assert.deepEqual(v.bounds,[125,140,155,170]);assert.equal(v.source,"estimated");assert.ok(v.changedAt);
    assert.deepEqual(v.boundarySources,Array(4).fill("estimated"));
    assert.deepEqual(v.measuredThresholds,{aerobicBpm:null,anaerobicBpm:null,date:null});
  }
  const template=key=>p.templates().find(t=>t.template===key);
  const bike=p.config(template("bike")),court=p.config(template("easy")),ski=p.config(template("ski"));
  assert.equal(bike.schemaVersion,3);assert.equal(bike.recordingMode,"live");
  assert.equal(court.recordingMode,"h10-memory");assert.equal(court.target.resolved,false);
  assert.equal(ski.calorie.met,6.8);assert.equal(p.config(template("recoveryRide")).target.max,124);
  assert.deepEqual(bike.phases.map(i=>i.minutes),[5,50,5]);
});
test("one occurrence can move across weeks, without changing its identity or duplicating it",()=>{
  const p=freshPlanner(),a=seeded(p,"series-b"),b=seeded(p,"series-b",1);
  const next={...a,date:p.addDays(a.date,8),time:"21:30",minutes:40};
  p.put(next);
  assert.ok(!p.day(a.date).some(i=>i.id===a.id));
  assert.equal(p.day(next.date).filter(i=>i.id===a.id).length,1);
  assert.deepEqual(p.lookup(a.id),next);
  assert.deepEqual(p.lookup(b.id),b);
});
test("recurrence versions preserve earlier occurrences and explicit later exceptions",()=>{
  const p=freshPlanner(),first=seeded(p,"class-a"),second=seeded(p,"class-a",1),later=seeded(p,"class-a",3);
  p.put({...later,minutes:35});
  p.put({...second,minutes:45,date:p.addDays(second.date,1),time:"18:00"},"future");
  assert.equal(p.lookup(first.id).minutes,60);
  assert.equal(p.lookup(second.id).date,p.addDays(second.date,1));
  assert.equal(seeded(p,"class-a",2).minutes,45);
  assert.equal(p.lookup(later.id).minutes,35);
  assert.ok(!p.day(second.date).some(i=>i.id===second.id));
});
test("deletion survives reopen; future cancellation clears later exceptions while retaining completed sessions",()=>{
  let p=freshPlanner();
  const first=seeded(p,"class-a"),later=seeded(p,"class-a",2),completed=seeded(p,"class-a",3);
  p.put({...later,minutes:10});p.markCompleted(completed.id);
  p.remove(first,"future");p.persist();
  delete require.cache[plannerPath];p=require(plannerPath);
  assert.equal(p.lookup(first.id),null);assert.equal(p.lookup(later.id),null);
  assert.equal(p.lookup(completed.id).status,"completed");
});
test("Wednesday/Friday alternatives swap exactly once, by weekly choice or ordinary move",()=>{
  const p=freshPlanner(),mon=p.monday(p.today());
  for (const choice of [2,4,2]) {
    assert.ok(p.setMateDay(mon,choice));
    const items=p.week(mon).flat();
    for(const id of ["mid-mate","mid-bike"])assert.equal(items.filter(x=>x.ruleId===id).length,1);
    assert.equal(seeded(p,"mid-mate").date,p.addDays(mon,choice));
    assert.equal(seeded(p,"mid-bike").date,p.addDays(mon,choice===4?2:4));
    assert.equal(seeded(p,"mid-mate",1).date,p.addDays(mon,11));
  }
  const m=seeded(p,"mid-mate"),b=seeded(p,"mid-bike");
  p.saveWorkout({...m,date:b.date},"once");
  assert.equal(p.lookup(b.id).date,m.date);
  assert.equal(p.lookup(m.id).date,b.date);
});
test("competition on Sunday replaces the optional Saturday ride for this week",()=>{
  const p=freshPlanner(),ride=seeded(p,"weekend"),competition=p.templates().find(t=>t.template==="match");
  const id=p.saveWorkout({...competition,date:p.addDays(ride.date,1)},"once");
  assert.equal(id,ride.id);
  assert.deepEqual(p.day(ride.date),[]);
  assert.equal(p.lookup(id).sport,"tennis");
  assert.equal(seeded(p,"weekend",1).sport,"cycling");
});
test("four transitions classify all edges, open ends, selected bands and combined target ranges",()=>{
  const p=freshPlanner(),all={bounds:[125,140,155,170]};
  assert.ok(!p.validateBounds([125,140,139,170],190));assert.ok(!p.validateBounds([125,140,140,170],190));
  assert.ok(!p.validateBounds([null,140,155,170],190));assert.ok(p.validateBounds(all.bounds,169));
  assert.deepEqual([124,125,139,140,154,155,169,170,203].map(hr=>p.zoneAt(hr,all.bounds)),
    ["PK1","PK2","PK2","VK1","VK1","VK2","VK2","MK","MK"]);
  const target=(from,to=from) => ({type:"zone",from,to});
  const pk=p.resolve(target("PK"),all);
  assert.equal(pk.resolved,true);assert.equal(pk.min,null);assert.equal(pk.max,139);
  assert.equal(p.resolve(target("VK1"),all).min,140);
  assert.equal(p.resolve(target("VK1"),all).max,154);
  assert.equal(p.resolve(target("VK2"),all).min,155);
  assert.equal(p.resolve(target("VK"),all).max,169);
  assert.equal(p.resolve(target("MK"),all).min,170);
  assert.equal(p.resolve(target("MK"),all).max,null);
  assert.equal(p.resolve({type:"custom",min:121,max:120},all).resolved,false);
});
test("snapshot preserves chosen MET value, profile and alternate work/recovery repetitions",()=>{
  const p=freshPlanner(),bike=seeded(p,"mid-bike");
  bike.activityCode="01214";bike.target={type:"custom",min:110,max:130};
  bike.phases=[{name:"Work",minutes:2,repeat:2,target:{type:"inherit"},recovery:{name:"Recovery",minutes:1,target:{type:"effort",cue:"Easy"}}}];
  const c=p.config(bike);
  assert.equal(c.calorie.code,"01214");assert.equal(c.calorie.met,4);assert.equal(c.planId,bike.id);
  assert.deepEqual(c.phases.map(x=>[x.name,x.durationSec]),[["Work",120],["Recovery",60],["Work",120],["Recovery",60]]);
  assert.deepEqual(c.phases.map(x=>x.allowAlerts),[true,false,true,false]);
  assert.equal(c.phases[0].target.minBpm,110);assert.equal(c.phases[1].target.resolved,false);
  c.profile.weightKg=55;c.zoneProfile.bounds[0]=110;
  assert.equal(p.profile().weightKg,null);assert.equal(p.config(bike).zoneProfile.bounds[0],125);
  p.put({...bike,title:"Changed later"});assert.notEqual(c.title,p.lookup(bike.id).title);
  assert.equal(p.config(p.templates()[0]).planId,null);
});
test("v1 upgrades directly with every original measured boundary, target, exception and note intact",()=>{
  let p=freshPlanner();
  const key="karpaasi.planner.v1";
  const old=JSON.parse(localStorage.getItem(key));
  old.schemaVersion=1;old.zones={cycling:{bounds:[115,143,155,173],max:194,source:"test",date:"2026-01-12",version:7},
    tennis:{bounds:[null,147,null,null],source:"user",version:2},running:{bounds:[null,null,null,null],source:"",version:1}};
  delete old.profile.birthYear;delete old.profile.estimatedMaxHr;old.profile.sex="female";old.profile.weightKg=90;
  old.singles.cycle={id:"cycle",title:"PK1 ride",sport:"cycling",target:{type:"zone",from:"PK1",to:"PK2"},
    phases:[{name:"VK1",target:{type:"zone",from:"VK1",to:"VK2"},recovery:{name:"Recovery",target:{type:"custom",min:110,max:121}}}]};
  old.weights=[{date:"2026-11-01",kg:90}];
  old.exceptions["mid-bike@2026-11-23"]=null;
  localStorage.setItem(key,JSON.stringify(old));
  delete require.cache[plannerPath];p=require(plannerPath);
  let projected=p.exportData();
  assert.deepEqual(projected.zones.cycling.bounds,[115,143,155,173]);assert.equal(projected.zones.cycling.source,"measured");
  assert.equal(projected.zones.cycling.date,"2026-01-12");assert.equal(projected.zones.cycling.max,194);
  assert.deepEqual(projected.zones.tennis.bounds,[132,147,159,170]);assert.equal(projected.zones.tennis.source,"mixed");
  assert.deepEqual(projected.zones.tennis.boundarySources,["estimated","user","estimated","estimated"]);
  assert.equal(projected.profile.sex,"female");assert.equal(projected.profile.weightKg,90);assert.equal(projected.profile.birthYear,null);
  assert.deepEqual(projected.weights,old.weights);assert.deepEqual(projected.exceptions,old.exceptions);
  assert.equal(projected.singles.cycle.title,"PK1 ride");assert.equal(projected.singles.cycle.target.to,"PK2");
  assert.equal(projected.singles.cycle.phases[0].target.from,"VK1");
  assert.deepEqual(projected.singles.cycle.phases[0].recovery.target,{type:"custom",min:110,max:121});
  const upgraded=localStorage.getItem(key);
  delete require.cache[plannerPath];p=require(plannerPath);assert.equal(localStorage.getItem(key),upgraded);
});
test("a single former main threshold survives the upgrade, including when it crosses the opposite preset",()=>{
  let p=freshPlanner();
  const key="karpaasi.planner.v1",old=p.exportData();
  old.schemaVersion=1;
  old.zones={
    cycling:{bounds:[110,null,165,179],source:"test"},tennis:{bounds:[110,174,181,null],source:"user"},
    running:{bounds:[null,null,null,134],source:"test"},strength:{bounds:[null,173,null,125],source:"test"}
  };
  localStorage.setItem(key,JSON.stringify(old));
  delete require.cache[plannerPath];p=require(plannerPath);
  const sports=p.zoneProfiles();
  assert.deepEqual(sports.cycling.bounds,[110,140,165,179]);assert.deepEqual(sports.cycling.boundarySources,["measured","estimated","measured","measured"]);
  assert.deepEqual(sports.tennis.bounds,[110,174,181,null]);assert.deepEqual(sports.running.bounds,[null,null,null,134]);
  assert.equal(p.zoneAt(140,sports.running.bounds),"MK");assert.equal(p.zoneAt(120,sports.running.bounds),null);
  assert.deepEqual(sports.strength.bounds,[null,173,null,125]);assert.equal(p.zoneAt(160,sports.strength.bounds),null);
});
test("v2 measured and edited main thresholds survive, with only new subdivisions estimated",()=>{
  let p=freshPlanner();
  const key="karpaasi.planner.v1",old=JSON.parse(localStorage.getItem(key));
  old.schemaVersion=2; old.profile.zoneAlerts=true;old.profile.estimatedMaxHr=null;
  old.zones.cycling={bounds:[149,176],source:"mixed",boundarySources:["measured","user"],max:195,
    changedAt:"2026-05-14T10:00:00Z",date:"2026-05-14",version:4};
  old.zones.tennis={bounds:[138,139],source:"measured",max:202,version:9};
  old.zones.running={bounds:[null,171],source:"user",boundarySources:[null,"user"]};
  const v=old.rules[0].versions[0];v.item.title="My PK work";v.item.target={type:"zone",from:"PK",to:"PK",cue:"PK"};
  v.item.phases=[{name:"VK cruise",target:{type:"zone",from:"VK",to:"VK"},recovery:{target:{type:"custom",min:120,max:130}}}];
  localStorage.setItem(key,JSON.stringify(old));delete require.cache[plannerPath];p=require(plannerPath);
  const saved=p.exportData(),cycling=saved.zones.cycling;
  assert.deepEqual(cycling.bounds,[134,149,163,176]);assert.equal(cycling.source,"mixed");
  assert.deepEqual(cycling.boundarySources,["estimated","measured","estimated","user"]);
  assert.equal(cycling.max,195);assert.equal(cycling.date,"2026-05-14");assert.equal(cycling.changedAt,old.zones.cycling.changedAt);
  assert.deepEqual(saved.zones.tennis.bounds,[123,138,null,139]);assert.equal(saved.zones.tennis.boundarySources[2],null);
  assert.equal(p.zoneAt(138,saved.zones.tennis.bounds),null);
  assert.deepEqual(saved.zones.running.bounds,[125,140,156,171]);
  assert.equal(p.profile().estimatedMaxHr,null);assert.equal(p.profile().zoneAlerts,true);
  const item=saved.rules[0].versions[0].item;
  assert.equal(item.title,v.item.title);assert.deepEqual(item.target,{type:"zone",from:"PK1",to:"PK2",cue:"PK"});
  assert.equal(item.phases[0].target.from,"VK1");assert.equal(item.phases[0].target.to,"VK2");
  assert.deepEqual(item.phases[0].recovery.target,v.item.phases[0].recovery.target);
  const serialized=localStorage.getItem(key);delete require.cache[plannerPath];p=require(plannerPath);assert.equal(localStorage.getItem(key),serialized);
});
test("future edits to a completed occurrence do not mark future weeks as completed",()=>{
  const p=freshPlanner(),bike=seeded(p,"mid-bike");
  p.markCompleted(bike.id);
  p.saveWorkout({...p.lookup(bike.id),minutes:45},"future");
  assert.equal(p.lookup(bike.id).status,"completed");
  const next=seeded(p,"mid-bike",1);
  assert.equal(next.status,"optional");assert.equal(next.minutes,45);
});
test("Helsinki appointments preserve the wall clock and explicitly resolve missing and repeated times",()=>{
  const p=freshPlanner();
  assert.equal(p.localStart("2026-03-22","18:00").startUtc,"2026-03-22T16:00:00.000Z");
  assert.equal(p.localStart("2026-03-29","18:00").startUtc,"2026-03-29T15:00:00.000Z");
  assert.equal(p.localStart("2026-03-29","03:15").status,"clock-gap");
  assert.equal(p.localStart("2026-03-29","03:15").startUtc,null);
  assert.equal(p.localStart("2026-10-25","03:15").status,"first-of-two");
  assert.equal(p.localStart("2026-10-25","03:15").startUtc,"2026-10-25T00:15:00.000Z");
});
test("linked mobility follows a recurring parent's individual changes, including past midnight",()=>{
  const p=freshPlanner(),push=seeded(p,"series-b"),mob=p.templates().find(x=>x.template==="mobility");
  const link=p.put({...mob,attachedTo:push.id,date:push.date,status:"optional"},"weekly");
  const nextPush=seeded(p,"series-b",1);
  const nextChild=p.day(nextPush.date).find(x=>x.attachedTo===nextPush.id);
  assert.ok(nextChild);assert.equal(p.lookup(link).attachedTo,push.id);
  p.put({...nextPush,date:p.addDays(nextPush.date,2),minutes:50,time:"23:30"});
  const moved=p.lookup(nextChild.id);
  assert.equal(moved.date,p.addDays(nextPush.date,3));assert.equal(moved.time,"00:20");
  assert.equal(p.day(moved.date).filter(x=>x.id===moved.id).length,1);
  assert.ok(!p.day(nextPush.date).some(x=>x.id===moved.id));
  p.markCompleted(moved.id);
  p.remove(p.lookup(nextPush.id));
  assert.equal(p.lookup(moved.id).status,"completed");
  assert.equal(p.day(moved.date).filter(x=>x.id===moved.id).length,1);
  p.remove(push);assert.equal(p.lookup(link),null);
});
test("a saved single mobility attachment uses elapsed duration across DST changes",()=>{
  const p=freshPlanner(),mob=p.templates().find(x=>x.template==="mobility");
  for(const [date,expectedTime,expectedUtc] of [
    ["2026-03-29","04:15","2026-03-29T01:15:00.000Z"],
    ["2026-10-25","03:15","2026-10-25T01:15:00.000Z"]
  ]) {
    const minutes=date.includes("-03-")?30:90;
    const id=p.put({...p.templates()[0],date,time:"02:45",minutes});
    const child=p.put({...mob,date,attachedTo:id});
    assert.equal(p.lookup(child).time,expectedTime);
    assert.equal(p.config(p.lookup(child)).scheduledStart.startUtc,expectedUtc);
  }
});
