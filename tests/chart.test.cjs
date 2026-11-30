const {test}=require('node:test');
const assert=require('node:assert/strict');
const {reduce}=require('../app/src/main/assets/heart-chart.js');
const {zones,zoneIndex,Journal,viewport,pan,zoom,attach}=require('../app/src/main/assets/heart-model.js');
const bounds=[125,140,155,170];

test('a compressed display column preserves the first, lowest, highest and final HR in time order',()=>{
  const rows=[[0,128,1],[1,109,1],[2,200,1],[3,131,1],[4,127,1]];
  assert.deepEqual(reduce(rows,0,100,1,4000).map(p=>p[1]),[128,109,200,127]);
});
test('missing measurements, pauses, and long gaps start separate lines',()=>{
  const rows=[[0,132,1],[1000,null,1],[2000,142,1],[3000,143,2],[9000,175,2]];
  const out=reduce(rows,0,9000,80,4000);
  assert.equal(new Set(out.map(p=>p[2])).size,4);
  assert.deepEqual(out.map(p=>p[1]),[132,142,143,175]);
  assert.deepEqual(reduce(rows,4000,9000,80,4000).map(p=>p[0]),[9000]);
});

test('every 10 bpm is labelled; the axis uses visible observations and editable boundaries',()=>{
  const j=new Journal();j.append([[0,74,1],[1000,121,1],[600000,202,2],[601000,221,2]]);
  const f=j.frame([0,10000],260,bounds,null,null,601000);
  assert.deepEqual(f.ticks,[60,70,80,90,100,110,120,130,140,150,160,170,180]);
  assert.deepEqual(f.bands.map(z=>[z.name,z.range,z.color]),[
    ['PK1','<125',0],['PK2','125–139',1],['VK1','140–154',2],['VK2','155–169',3],['MK','≥170',4]]);
  const custom=[121,147,161,178];
  const high=j.frame([590000,602000],260,custom,null,null,602000);
  assert.deepEqual(high.boundaries,custom);assert.deepEqual(high.bands.slice(1).map(z=>z.lo),custom);
  assert.equal(high.high,230);assert.equal(high.low,110);assert(high.points.some(p=>p[1]===221));
});

test('unknown and historical boundaries never receive guessed bands or subdivisions',()=>{
  assert.deepEqual(zones([140,170]).map(z=>z.name),['PK','VK','MK']);
  assert.equal(zoneIndex(154,zones([null,140,null,170])),-1);
  assert.equal(zoneIndex(180,zones([null,140,null,170])),4);
  assert.deepEqual(zones([130,125,160,170]),[]);
  assert.deepEqual(zones([]),[]);
  assert.deepEqual([124,125,139,140,154,155,169,170].map(x=>zoneIndex(x,zones(bounds))),[0,1,1,2,2,3,3,4]);
});

test('inspection returns the timestamp of the nearest real observation and none in gaps',()=>{
  const t=1795617987490, j=new Journal();
  j.append([[0,110,1,t],[1000,124,1,t+1000],[2000,null,1],[3000,135,1],[3500,158,2],[9000,162,2]]);
  assert.deepEqual(j.inspect(601,10000),[1000,124,1,t+1000]);
  for(const n of [1500,2000,2700,3200,4000,8500,9001])assert.equal(j.inspect(n,10000),null);
  assert.equal(j.frame([0,10000],12,bounds,3500,null,10000).inspected.zone,'VK2');
});

test('range statistics clip true elapsed intervals across pauses, missing contact and packet boundaries',()=>{
  const j=new Journal();
  j.append([[0,124,1],[1000,130,1],[2000,170,1],[2500,null,1]]);
  j.append([[3000,145,1],[4000,158,1],[4500,189,2],[5000,211,2]]);
  const r=j.stats(500,4750,bounds);
  assert.deepEqual(r.zoneMs,[500,1000,1000,0,250]);
  assert.equal(r.coverageMs,2750);assert.equal(r.missingMs,1500);
  assert.equal(r.minHr,124);assert.equal(r.maxHr,189);
  assert.equal(r.weightedBpmMs,500*124+1000*130+1000*145+250*189);
  assert.equal(r.avgHr,r.weightedBpmMs/r.coverageMs);
  assert.equal(j.stats(2100,2400,bounds).avgHr,null);
});

test('memory sample slots include the final measured interval and never fill missing slots',()=>{
  const j=new Journal(1000);
  j.append([[0,124,1,100000],[1000,140,1,101000],[2000,null,1],[4000,172,1,104000]]);
  const r=j.stats(500,5000,bounds);
  assert.deepEqual(r.zoneMs,[500,0,1000,0,1000]);assert.equal(r.coverageMs,2500);
  assert.equal(j.inspect(1999,5000)[1],140);assert.equal(j.inspect(2010,5000),null);
  assert.equal(j.inspect(3500,5000),null);assert.equal(j.inspect(4999,5000)[3],104000);
  assert.equal(j.inspect(5000,5000),null);
});

test('pinch preserves the touched time, pan clamps to recorded history, reset restores the full range',()=>{
  const total=7200000,view=viewport(0,total,total);
  const zoomed=zoom(view,4,.7,.65,total);
  assert.equal(zoomed[1]-zoomed[0],total/4);
  assert.equal(zoomed[0]+.65*(zoomed[1]-zoomed[0]),.7*total);
  assert.deepEqual(pan(zoomed,100,total),[0,total/4]);
  assert.deepEqual(pan(zoomed,-100,total),[total*3/4,total]);
  assert.deepEqual(zoom(zoomed,0.01,0.3,0.3,total),view);
});

test('the worker appends pages before deriving a full range or responding to touch analysis',()=>{
  const replies=[],host={postMessage:m=>replies.push(m)};attach(host);
  for(const m of [{op:'init',interval:1000},{op:'append',points:[[0,120,1],[1000,215,1]]},
    {op:'frame',seq:12,view:[0,2000],width:1,bounds,cursor:1000,selection:[0,2000],total:2000},
    {op:'stats',start:0,end:2000,bounds}])host.onmessage({data:m});
  assert.equal(replies[0].seq,12);
  assert.equal(replies[0].frame.inspected.bpm,215);assert.equal(replies[0].frame.stats.maxHr,215);
  assert.equal(replies[1].stats.avgHr,167.5);assert.equal(replies[1].stats.coverageMs,2000);
});
