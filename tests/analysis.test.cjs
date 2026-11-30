const {test}=require("node:test");
const assert=require("node:assert/strict");
const {mergeRanges,periods,combined,parseTime,clock,intensityTime,duration}=require("../app/src/main/assets/analysis.js");

test("tagged match-play comparisons merge overlapping ranges and exclude open notes and drills",()=>{
  const mark=(startMs,endMs,label="Points / match play")=>({startMs,endMs,label});
  assert.deepEqual(mergeRanges([mark(4000,9000),mark(2000,6000),mark(100,null),mark(1000,2000,"Drills"),mark(12000,20000)],15000),[[2000,9000],[12000,15000]]);
});
test("weekly and monthly totals retain original three-zone time until explicit five-zone reclassification",()=>{
  const sessions=[{sport:"cycling",activeMs:60000,startMs:1,zoneMs:[1000,2000,3000]},
    {sport:"tennis",activeMs:90000,startMs:2,zoneMs:[100,200,300,400,500]},
    {sport:"tennis",activeMs:30000,startMs:3,zoneMs:[700,800,900],reclassifiedZones:{zoneMs:[300,400,300,500,900]}}];
  const P={today:d=>d.getTime()===1?"2026-11-29":"2026-11-30",monday:d=>d.endsWith("29")?"2026-11-23":"2026-11-30"};
  const month=periods(sessions,"month",P)[0], weeks=periods(sessions,"week",P);
  assert.deepEqual(weeks.map(p=>p.total),[120000,60000]);assert.equal(month.total,180000);
  assert.deepEqual(month.sports,{cycling:60000,tennis:120000});
  assert.deepEqual(month.five,[400,600,600,900,1400]);assert.deepEqual(month.three,[2000,3500,4400]);
  assert.equal(month.legacy,6000);assert.equal(combined([]),null);
});
test("annotation field accepts workout elapsed time through long tennis matches",()=>{
  assert.equal(parseTime("98:30"),5910000);assert.equal(parseTime("1:38:30"),5910000);
  assert.equal(clock(5910123),"98:30");assert.equal(parseTime("3:99"),NaN);
});

test("comparison distinguishes observed zero duration from an unavailable zone",()=>{
  const bins=[3000,0,6000,0,0],normal=[125,140,155,170];
  assert.equal(intensityTime("PK2",bins,normal,9000),0);
  assert.equal(intensityTime("VK",bins,normal,9000),6000);
  assert.equal(intensityTime("PK2",bins,[null,140,155,170],9000),null);
  assert.equal(intensityTime("PK",bins,[null,140,155,170],9000),null);
  assert.equal(intensityTime("PK2",[3000,6000,0],[140,170],9000),null);
  assert.equal(intensityTime("MK",bins,normal,0),null);
  assert.equal(duration(600*60000),"10 h");assert.equal(duration(3617000),"1 h 17 s");
});
