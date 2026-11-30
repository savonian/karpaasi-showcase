"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {render,reveal,indexSessions,monthDays,shiftMonth}=require("../app/src/main/assets/history-calendar.js");
const session=(id,iso,fields={})=>({id,title:id,sport:"tennis",startMs:Date.parse(iso),activeMs:60000,...fields});

test("records are indexed by actual Helsinki start day and month across midnight and both clock changes",()=>{
  const sessions=[
    session("winter","2026-11-30T22:15:00Z",{config:{date:"2026-11-28",planId:"mate"},endMs:Date.parse("2026-12-02T12:00:00Z")}),
    session("summer","2026-03-29T21:15:00Z"),
    session("before spring","2026-03-28T21:15:00Z"),
    session("before autumn","2026-10-24T21:15:00Z"),
    session("after autumn","2026-10-25T21:15:00Z"),
    session("wrong timestamp","invalid"),{id:"null start",startMs:null,activeMs:99000000}
  ];
  const data=indexSessions(sessions);
  assert.equal(data.latest,"2026-12-01");
  assert.deepEqual([...data.days.keys()].sort(),["2026-03-28","2026-03-30","2026-10-25","2026-12-01"]);
  assert.deepEqual(data.days.get("2026-10-25").map(s=>s.id),["before autumn","after autumn"]);
  assert.equal(data.links.get("mate")[0].date,"2026-12-01");
  assert.equal(data.months.get("2026-10").activeMs,120000);
});

test("multiple recordings for one occurrence count separately, preserve snapshot links, and sum only active time",()=>{
  const entries=[
    session("later","2026-05-01T12:00:00Z",{planId:"moved",activeMs:2700000,elapsedMs:3000000}),
    session("earlier","2026-05-01T06:00:00Z",{config:{planId:"moved"},activeMs:0,elapsedMs:1800000}),
    session("unplanned","2026-05-02T09:00:00Z",{config:{planId:null},activeMs:null}),
    session("legacy","2026-05-03T05:00:00Z")
  ];
  const data=indexSessions(entries);
  assert.deepEqual(data.days.get("2026-05-01").map(s=>s.id),["earlier","later"]);
  assert.deepEqual(data.links.get("moved").map(x=>x.session.id),["earlier","later"]);
  assert.deepEqual(data.months.get("2026-05"),{count:4,activeMs:2760000,unknownDuration:1,latest:"2026-05-03"});
  assert.equal(data.links.size,1);
  assert.equal(entries[0].id,"later");
});

test("Monday-first grids cover leap days, Sunday-first months and year navigation",()=>{
  assert.equal(monthDays("2026-06").offset,0);
  assert.equal(monthDays("2026-11").offset,6);
  assert.equal(monthDays("2024-02").days.at(-1),"2024-02-29");
  assert.equal(monthDays("2025-02").days.at(-1),"2025-02-28");
  assert.equal(shiftMonth("2026-01",-1),"2025-12");
  assert.equal(shiftMonth("2026-12",1),"2027-01");
});

test("selected day's editable plan and completed records remain independently dated",()=>{
  const records=[session("game","2026-10-24T09:00:00Z",{config:{planId:"mate",date:"2026-10-22"}})];
  const host={}, options={today:"2026-10-25",plannedDay:date=>date==="2026-10-25"?[
    {id:"mate",title:"Moved match",minutes:60,sport:"tennis",status:"completed"},
    {id:"other",title:"Tentative ride",minutes:40,sport:"cycling",status:"tentative"},
    {id:"deleted-record",title:"Manual plan completion",minutes:10,sport:"mobility",status:"completed"}
  ]:[]};
  reveal("2026-10-24");render(host,records,options);
  assert.match(host.innerHTML,/Planned for 22 Oct 2026/);
  assert.doesNotMatch(host.innerHTML,/Moved match/);
  reveal("2026-10-25");render(host,records,options);
  assert.match(host.innerHTML,/No completed workouts/);
  assert.match(host.innerHTML,/Recorded 24 Oct 2026/);
  assert.match(host.innerHTML,/1 recording/);
  assert.match(host.innerHTML,/Tentative</);
  assert.match(host.innerHTML,/Marked complete/);
  assert.doesNotMatch(host.innerHTML,/missed/i);
});

test("repeated local start times carry the correct offsets, legacy unknown links stay neutral, and text is escaped",()=>{
  const host={},options={today:"2026-10-25"};
  const records=[
    session("a","2026-10-25T00:15:00Z",{title:"Bike <easy>"}),
    session("b","2026-10-25T01:15:00Z",{config:{planId:null}})
  ];
  reveal("2026-10-25");render(host,records,options);
  assert.match(host.innerHTML,/03:15 UTC\+3/);assert.match(host.innerHTML,/03:15 UTC\+2/);
  assert.match(host.innerHTML,/Bike &lt;easy&gt;/);assert.doesNotMatch(host.innerHTML,/<easy>/);
  assert.equal(host.innerHTML.match(/Unplanned/g).length,1);
  assert.match(host.innerHTML,/2 completed workouts · 2 min active/);
  render(host,[],options);assert.doesNotMatch(host.innerHTML,/Bike &lt;easy&gt;|>Unplanned</);
  assert.match(host.innerHTML,/No completed workouts/);
});
