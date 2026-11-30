/* Packaged History UI with synthetic read-only native history. */
"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path");
const {chromium}=require(process.env.KARPAASI_PLAYWRIGHT || "playwright");
const assets=path.resolve(__dirname,"../app/src/main/assets");

function fixture() {
  function record(id,title,sport,start,activeMs,planId=null) {
    return {id,title,sport,startMs:Date.parse(start),activeMs,elapsedMs:activeMs+30000,manual:true,
      config:{planId,date:"2025-11-01",profile:{weightKg:72},zoneProfile:{bounds:[120,140,160,180]},calorie:{mode:"off"},target:{},phases:[]},
      entryType:"manual-entry",calorieMethod:"off",coverageMs:0,missingMs:activeMs,zoneMs:[0,0,0,0,0]};
  }
  const records=[record("old","Morning jog","running","2020-01-01T22:45:00Z",600000),
    record("b","Court practice","tennis","2025-11-01T07:15:00Z",2700000,"mate@2025-10-27"),
    record("a","Midnight bike","cycling","2025-10-31T22:30:00Z",1800000),
    record("latest","Pull & core","strength","2025-11-15T10:00:00Z",900000)];
  window.calendarFixtureCalls=[];
  window.Recorder={call(name,input) {
    window.calendarFixtureCalls.push(name);
    if(name==="history")return JSON.stringify({ok:true,sessions:records});
    if(name==="detail")return JSON.stringify({ok:true,session:records.find(s=>s.id===JSON.parse(input).id)});
    if(name==="live")return JSON.stringify({ok:true,workout:null,recovery:null});
    return JSON.stringify({ok:true});
  }};
}
test("phone History calendar opens saved sessions, jumps years and preserves the selected day on Back",async t=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.KARPAASI_CHROMIUM || undefined});
  t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true,timezoneId:"America/Los_Angeles"});
  const errors=[];p.on("pageerror",error=>errors.push(error.message));p.setDefaultTimeout(8000);
  await p.addInitScript(fixture);
  await p.route("https://app.karpaasi.local/**",async route=>{
    const name=new URL(route.request().url()).pathname.slice(1)||"index.html";
    await route.fulfill({path:path.join(assets,name)});
  });
  await p.goto("https://app.karpaasi.local/index.html");
  await p.locator(".bottomnav").getByRole("button",{name:"History"}).click();
  await p.getByRole("button",{name:"Calendar",exact:true}).click();
  assert.match(await p.locator(".hc-summary").innerText(),/3 completed workouts · 1 h 30 min active/);
  assert.equal(await p.locator(".hc-day[aria-pressed=true]").getAttribute("data-hc-date"),"2025-11-15");
  const both=p.getByRole("button",{name:/Saturday,? 1 November 2025, 2 completed workouts/});
  assert.equal(await both.locator(".hc-marks svg").count(),2);await both.click();
  const details=p.locator(".hc-agenda");
  assert.match(await details.innerText(),/00:30 · Indoor cycling · Unplanned/);
  assert.match(await details.innerText(),/09:15 · Tennis · From plan/);
  await details.getByRole("button",{name:/Court practice/}).click();
  await p.getByRole("heading",{name:"Court practice",exact:true}).waitFor();
  assert.equal(await p.evaluate(()=>window.handleBack()),true);
  assert.equal(await p.locator(".hc-day[aria-pressed=true]").getAttribute("data-hc-date"),"2025-11-01");
  const jump=p.getByLabel("Jump to training month");
  await jump.selectOption("2020-01");
  assert.match(await details.innerText(),/Thursday,? 2 January 2020/);
  await details.getByRole("button",{name:/Morning jog/}).click();
  await p.getByRole("heading",{name:"Morning jog",exact:true}).waitFor();
  await p.evaluate(()=>window.handleBack());
  assert.equal(await jump.inputValue(),"2020-01");
  const selected=p.locator(".hc-day[aria-pressed=true]");
  await selected.press("ArrowLeft");await selected.press("ArrowLeft");
  assert.equal(await selected.getAttribute("data-hc-date"),"2019-12-31");
  await p.getByRole("button",{name:"List",exact:true}).click();
  await p.getByRole("button",{name:"Calendar",exact:true}).click();
  assert.equal(await selected.getAttribute("data-hc-date"),"2019-12-31");
  await p.getByRole("button",{name:"Next month",exact:true}).click();
  assert.equal(await selected.getAttribute("data-hc-date"),"2020-01-02");
  await p.emulateMedia({colorScheme:"dark"});await p.setViewportSize({width:320,height:700});
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual([...new Set(await p.evaluate(()=>window.calendarFixtureCalls))].sort(),["detail","history","live"]);
  assert.deepEqual(errors,[]);
});
