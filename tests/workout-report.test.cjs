const {test} = require("node:test");
const assert = require("node:assert/strict");
const {build} = require("../app/src/main/assets/workout-report.js");

const min = 60000;
const stamp = Date.parse("2026-11-27T09:00:00Z");
const ride = {
  id:"a", title:"Base ride", sport:"cycling", startMs:stamp, entryType:"sensor-workout",
  activeMs:60*min, elapsedMs:63*min, coverageMs:50*min, avgHr:133, maxHr:170,
  zoneMs:[5,30,10,5,0].map(n => n*min), zoneDisplayProfile:{bounds:[120,140,155,170],source:"estimated"},
  timeInTargetMs:39*min, config:{target:{type:"zone",from:"PK2",to:"PK2",resolved:true,min:120,max:139}},
  targetChanges:[{elapsedMs:20*min,choice:"custom",target:{type:"custom",resolved:true,min:130,max:145}},
    {elapsedMs:40*min,choice:"planned"}],
  context:{rpe:4,breathing:3,legs:6,bikeId:"Gym 2",resistance:"Level 7",rpm:83,
    tags:["commute","steady"],notes:"Stable cadence after the warm-up."},
  calorieMethod:"hr",kcal:310,calorieCoverageMs:42*min
};
const court = {
  id:"b", title:"Club night", sport:"tennis", startMs:stamp+86400000, entryType:"h10-memory",
  activeMs:70*min,elapsedMs:70*min,coverageMs:60*min,avgHr:146,maxHr:181,
  zoneMs:[20,35,5].map(n => n*min), config:{zoneBoundaries:[140,170]},
  reclassifiedZones:{profile:{bounds:[120,140,155,170],source:"measured"},
    zoneMs:[5,15,20,15,5].map(n => n*min),coverageMs:60*min},
  annotations:[{label:"Drills",startMs:0,endMs:10*min},{label:"Points / match play",startMs:20*min,endMs:40*min},
    {label:"Points / match play",startMs:35*min,endMs:65*min},{label:"New balls",startMs:35*min,endMs:null}],
  rpe:0,notes:"Windy."
};

test("all completed workouts, coverage, original profiles and explicit alternative analysis", () => {
  const sessions = [court,ride,{id:"c",title:"Mobility evening",sport:"mobility",manual:true,
    startMs:stamp+2*86400000,activeMs:20*min,elapsedMs:20*min,coverageMs:0},
    {...ride,finished:false,title:"unfinished"}, {...ride,status:"planned",title:"calendar only"}];
  const data = build(sessions), report = data.parts.join("\n");
  assert.equal(data.parts.length,1);
  assert.equal(data.sessionCount,3);
  assert.equal(data.firstDate,"2026-11-27");
  assert.equal(data.lastDate,"2026-11-29");
  assert.match(report,/Period totals · 3 workouts · active 2h 30m/);
  assert.match(report,/Valid HR 1h 50m · 73% .* missing 40m/);
  assert.match(report,/Cycling ×1 · 1h/);
  assert.match(report,/Recorded 5-zone · upper-zone starts 120\/140\/155\/170 bpm · estimated · 1 workout · PK1 5m · PK2 30m/);
  assert.match(report,/Recorded 3-zone · upper-zone starts 140\/170 bpm · source unrecorded · 1 workout · PK 20m · VK 35m · MK 5m/);
  assert.match(report,/Explicit reclassification \(alternative analysis\) 5-zone .*test-based · 1 workout · PK1 5m · PK2 15m/);
  assert.match(report,/Workout 1 · 2026-11-27 11:00 · Cycling · Base ride · H10 live/);
  assert.match(report,/Active 1h · elapsed 1h 3m/);
  assert.match(report,/HR avg 133 \/ max 170 bpm · valid HR 50m · missing 10m/);
  assert.match(report,/Workout 2 · .*H10 memory/);
  assert.match(report,/Manual entry · no sensor HR/);
  assert.doesNotMatch(report,/unfinished|calendar only|NaN|undefined|\bnull\b/);
});

test("coach receives comparable bike workload, targets, tennis intervals, meaningful zeros and notes", () => {
  const report = build([ride,court]).parts[0];
  for (const fragment of [
    "RPE 4/10 · breathing difficulty 3/10 · leg fatigue 6/10", "RPE 0/10",
    "Bike workload · Gym 2 · 83 rpm · resistance Level 7", "Tags · commute, steady", "Notes · Windy.",
    "Energy estimate ~310 kcal · HR · covers 42m", "Planned target · PK2 · 120–139 bpm",
    "Target switch at 20m elapsed · custom 130–145 bpm", "Target switch at 40m elapsed · return to plan",
    "Time in effective HR targets 39m", "Marked match play 45m elapsed",
    "Mark 20m–40m elapsed · Points / match play", "Mark 35m elapsed · New balls"
  ]) assert.ok(report.includes(fragment),fragment);
  assert.ok(!report.includes("50m elapsed (overlapping"));
  assert.match(report,/Review my training consistency/);
});

test("missing and partially known bounds or corrupt bins cannot produce a fictitious zone or total", () => {
  const lost = {...ride, coverageMs:10*min,zoneDisplayProfile:{bounds:[]},zoneMs:[min,2*min,7*min]};
  const partial = {...ride,id:"partial",coverageMs:10*min, zoneDisplayProfile:{bounds:[null,140,155,170]},
    zoneMs:[0,0,4*min,3*min,0]};
  const corrupt = {...ride,id:"corrupt",zoneDisplayProfile:{bounds:[155,140,155,170]}};
  const recovered = {...court,id:"recovered",zoneDisplayProfile:null,config:{zoneProfile:{bounds:[120,140,155,170]}},
    recoveryZoneProfile:{bounds:[140,165]},reclassifiedZones:null};
  const invalidSum = {...ride,coverageMs:min};
  const report = build([lost,partial,corrupt,recovered,invalidSum]).parts[0];
  assert.match(report,/PK1 \? · PK2 \? · VK1 4m · VK2 3m · MK 0s · unclassified or unattributed 3m/);
  assert.match(report,/Recorded 3-zone · upper-zone starts 140\/165 bpm · source unrecorded · recovery snapshot/);
  assert.equal(report.match(/Recorded zone distribution unavailable/g).length,3);
  assert.match(report,/Covered time without an attributable recorded distribution 1h 1m/);
  const unavailable = build([{sport:"cycling",coverageMs:null}]).parts[0];
  assert.match(unavailable,/active unknown/);
  assert.match(unavailable,/Valid HR unknown/);
  assert.match(unavailable,/HR avg \? \/ max \? bpm · valid HR unknown/);
  assert.doesNotMatch(unavailable,/active 0s|Valid HR 0s/);
  const isolated = build([{...ride,avgHr:null,maxHr:149,coverageMs:0}]).parts[0];
  assert.match(isolated,/HR avg \? \/ max 149 bpm · valid HR 0s/);
  assert.doesNotMatch(isolated,/Recorded 5-zone/);
});

test("inclusive range uses Helsinki calendar dates even at daylight-saving changes", () => {
  const logs = [
    ["late", "2026-10-25T21:59:59Z"], ["after","2026-10-25T22:00:00Z"],
    ["first","2026-10-24T21:00:00Z"], ["early","2026-10-24T20:59:59Z"]
  ].map(([id,t]) => ({id,title:id,startMs:Date.parse(t),sport:"mobility",manual:true}));
  logs.push({title:"undated session",startMs:null});
  const filtered = build(logs,{from:"2026-10-25",to:"2026-10-25"});
  assert.equal(filtered.sessionCount,2);
  assert.equal(filtered.firstDate,filtered.lastDate);
  assert.equal(filtered.undatedCount,1);
  assert.match(filtered.parts[0],/1 undated excluded/);
  assert.match(filtered.parts[0],/2026-10-25 00:00 .* first/);
  assert.match(filtered.parts[0],/2026-10-25 23:59 .* late/);
  assert.equal(build(logs).sessionCount,5);
  assert.match(build(logs).parts[0],/date unknown .*undated session/);
  assert.equal(build(logs,{from:"2026-10-26"}).sessionCount,1);
  assert.equal(build(logs,{to:"2026-10-24"}).sessionCount,1);
  assert.deepEqual(build(logs,{from:"2027-01-01"}).parts,[]);
  assert.throws(() => build(logs,{to:"2026-02-30"}),RangeError);
  assert.throws(() => build(logs,{from:"2026-09-01",to:"2025-01-01"}),RangeError);
});

test("a Helsinki Monday week spans New Year and weekly RPE load uses only rated active minutes", () => {
  const logs = [
    {id:"A",startMs:Date.parse("2026-12-27T22:15:00Z"),activeMs:30*min,rpe:4},
    {id:"B",startMs:Date.parse("2027-01-03T20:59:00Z"),activeMs:40*min,rpe:null},
    {id:"C",startMs:Date.parse("2027-01-03T22:01:00Z"),activeMs:10*min,context:{rpe:0}},
    {id:"no duration",startMs:Date.parse("2027-01-05T10:00:00Z"),activeMs:null,rpe:7},
    {id:"later",startMs:Date.parse("2037-06-10T10:00:00Z"),activeMs:15*min}
  ];
  const report = build(logs).parts.join("\n");
  assert.match(report,/weeks with no recorded workouts omitted/);
  assert.match(report,/RPE load = active minutes × reported session RPE/);
  assert.match(report,/2026-12-28 · 2 workouts · active 1h 10m · RPE load 120 AU \(1\/2 sessions/);
  assert.match(report,/2027-01-04 · 2 workouts · active 10m known \(1 unknown\) · RPE load 0 AU \(1\/2 sessions/);
  assert.match(report,/2037-06-08 · 1 workout · active 15m · RPE load \? \(0\/1 sessions/);
  assert.doesNotMatch(report,/2027-01-11|2028-|2029-/);
  assert.doesNotMatch(build(logs,{to:"2027-01-03"}).parts[0],/Weekly training/);
  const unrated = build(logs.map(s => ({...s,rpe:null,context:{}}))).parts[0];
  assert.match(unrated,/Weekly training/);
  assert.doesNotMatch(unrated,/RPE load/);
});

test("the clipboard only reads summary fields, never raw arrays or personal identifiers", () => {
  const forbid = () => { throw new Error("Raw data was read"); };
  const data = {...ride,deviceId:"PRIVATE_STRAP_ID",config:{...ride.config,profile:{secret:"PRIVATE_PROFILE"}},
    extraSensor:{timestamp:"PRIVATE_SENSOR_TIMESTAMP"}};
  for (const name of ["hr","rr","ecg","heartRateSeries","rawEcgBytes","gaps","rawEcg"]) {
    Object.defineProperty(data,name,{get:forbid,enumerable:true});
  }
  const result = build([data]).parts.join("");
  assert.doesNotMatch(result,/PRIVATE_|rawEcg|sensor timestamp/i);
});

test("large histories preserve every session exactly once, paginate deterministically and keep emoji intact", () => {
  const emoji = "👩🏽‍🚴‍♀️", longNote = emoji.repeat(3400)+"ENDNOTE";
  const history = Array.from({length:680},(_,i) => ({...ride,id:"id"+i,startMs:stamp+i*min,
    title:"unique-title-"+i+"!",context:{notes:i===200 ? longNote : "note "+i}}));
  const report = build(history);
  assert.equal(report.sessionCount,history.length);
  assert.ok(report.parts.length > 15);
  assert.deepEqual(build([...history].reverse()),report);
  for (const [i,part] of report.parts.entries()) {
    assert.ok(part.startsWith("KARPAASI workout report · Part "+(i+1)+" of "+report.parts.length+"\n"));
    assert.ok(part.length < 14000);
    assert.equal(part.includes("\uFFFD"),false);
    assert.equal(part.isWellFormed?.() ?? true,true);
  }
  const joined = report.parts.join("\n");
  const titles = Array.from(joined.matchAll(/unique-title-(\d+)!/g),m => Number(m[1]));
  assert.deepEqual(titles,history.map((_,i) => i));
  assert.equal(joined.split(emoji).length-1,3400);
  assert.equal(joined.split("ENDNOTE").length-1,1);
  assert.match(joined,/Workout 201 · 2026-11-27 14:20 · Cycling \(continued\)/);
});
