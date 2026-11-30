/* Optional end-to-end check: node --test tests/chart.browser.cjs with Playwright and Chromium installed. */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.KARPAASI_PLAYWRIGHT || 'playwright');
const assets = path.resolve(__dirname,'../app/src/main/assets');

test('bundled worker and fullscreen chart support real pointer gestures, marked ranges, rotation and live follow',async()=>{
  const allowed = new Set(['style.css','heart-chart.css','heart-model.js','heart-chart.js']);
  const server = http.createServer((req,res)=>{
    const f=req.url.slice(1);
    if(!f) {
      res.setHeader('Content-Type','text/html');
      res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; worker-src blob:; style-src 'self' 'unsafe-inline'");
      return res.end('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="style.css">'+
        '<link rel="stylesheet" href="heart-chart.css"><script defer src="heart-model.js"></script><script defer src="heart-chart.js"></script><main></main>');
    }
    if(!allowed.has(f)){res.writeHead(404);return res.end();}
    res.setHeader('Content-Type',f.endsWith('.css')?'text/css':'application/javascript');
    fs.createReadStream(path.join(assets,f)).pipe(res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.KARPAASI_CHROMIUM || undefined,headless:true});
    const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const page=await context.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.evaluate(()=>{
      // Tests use an isolated synthetic SQLite page source. No Android bridge is exposed.
      const base=1795617987490, points=[];
      for(let i=0;i<=7200;i++){
        const value=i>3450&&i<3750 ? null : i===4800 ? 217 : 100+i%65;
        points.push([i*1000,value,1,base+i*1000]);
      }
      const s={id:'fixture',title:'Test session',startMs:base,elapsedMs:7200000,config:{zoneProfile:{bounds:[125,140,155,170]}}};
      const load=(_id,after)=>({points:points.slice(after,after+1024),next:Math.min(after+1024,points.length),more:after+1024<points.length});
      const main=document.querySelector('main');main.innerHTML=HeartChart.markup();
      HeartChart.update(main.firstChild,s,load,true);
      window.updateFixture=()=>{s.elapsedMs+=60000;points.push([s.elapsedMs,227,2,base+s.elapsedMs]);HeartChart.update(main.firstChild,s,load,true);};
      window.getRange=()=>HeartChart.rangeStats(s,load,0,7200000);
      document.addEventListener('karpaasimarkrange',e=>window.marked=e.detail);
    });
    await page.waitForSelector('.hr-series .hr-intensity:nth-child(5)');
    assert((await page.evaluate(()=>window.getRange())).maxHr===217);
    await page.getByRole('button',{name:'Expand heart-rate chart'}).click();
    const modal=page.getByRole('dialog'), canvas=modal.locator('canvas');
    await modal.getByRole('button',{name:'Full',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('dialog canvas')?.getAttribute('aria-label').endsWith('2:00:00'));
    const bounds=await canvas.boundingBox(), w=bounds.width-45, y=bounds.y+bounds.height/2;
    const x=f=>bounds.x+36+w*f;
    await page.mouse.click(x(.5),y);
    await page.waitForFunction(()=>document.querySelector('.hr-inspection').textContent.includes('No measurement'));
    await page.mouse.click(x(.25),y);
    await page.waitForFunction(()=>document.querySelector('.hr-inspection').textContent.includes('Helsinki'));

    const cdp=await context.newCDPSession(page);
    const touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([pos,id])=>({x:x(pos),y,id}))});
    const initial=await canvas.getAttribute('aria-label');
    await touch('touchStart',[[.35,1],[.65,2]]);
    await touch('touchMove',[[.2,1],[.8,2]]);
    await touch('touchEnd',[]);
    await page.waitForFunction(before=>document.querySelector('dialog canvas').getAttribute('aria-label')!==before,initial);
    const zoomed=await canvas.getAttribute('aria-label');
    await modal.getByRole('button',{name:'Pan',exact:true}).click();
    await page.mouse.move(x(.75),y);await page.mouse.down();await page.mouse.move(x(.40),y,{steps:6});await page.mouse.up();
    await page.waitForFunction(before=>document.querySelector('dialog canvas').getAttribute('aria-label')!==before,zoomed);
    await page.mouse.dblclick(x(.5),y,{delay:30});
    await page.waitForFunction(()=>document.querySelector('dialog [data-window="0"]').getAttribute('aria-pressed')==='true');

    await modal.getByRole('button',{name:'Select range'}).click();
    await page.mouse.move(x(.1),y);await page.mouse.down();await page.mouse.move(x(.22),y,{steps:8});await page.mouse.up();
    await page.waitForSelector('.hr-range-summary:not([hidden])');
    assert.match(await modal.locator('.hr-range-summary').innerText(),/bpm average/);
    await modal.getByRole('button',{name:'Mark range'}).click();
    const marked=await page.evaluate(()=>window.marked);
    assert.equal(marked.id,'fixture');assert(marked.endMs-marked.startMs>800000);
    assert.equal(await page.getByRole('dialog').count(),0);
    await page.getByRole('button',{name:'Expand heart-rate chart'}).click();
    await modal.getByRole('button',{name:'5 min',exact:true}).click();
    await modal.getByRole('button',{name:'Zoom in'}).click();
    await modal.getByRole('button',{name:'Live',exact:true}).click();
    await page.evaluate(()=>window.updateFixture());
    await page.waitForFunction(()=>document.querySelector('dialog canvas')?.getAttribute('aria-label').endsWith('2:01:00'));
    await page.setViewportSize({width:844,height:390});
    await page.emulateMedia({colorScheme:'dark'});
    await page.waitForFunction(()=>document.querySelector('dialog canvas').getBoundingClientRect().width>750);
    assert.match(await modal.locator('.hr-legend').innerText(),/VK2/);
    assert.equal(await page.evaluate(()=>HeartChart.closeExpanded()),true);
    assert.equal(await page.evaluate(()=>HeartChart.closeExpanded()),false);
    assert.deepEqual(errors,[]);
  }finally{
    if(browser)await browser.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
