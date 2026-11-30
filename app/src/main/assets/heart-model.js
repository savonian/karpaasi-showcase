/* The same pure model runs in a dedicated Worker in Android and in the chart tests. */
(function (root, factory) {
  "use strict";
  const model = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = model;
  else {
    root.HeartModel = model;
    root.createHeartWorker = function () {
      // Packaged code only. Blob workers also work on Android's intercepted local HTTPS origin.
      const script = '(' + factory.toString() + ')().attach(self)';
      const url = URL.createObjectURL(new Blob([script], {type:'text/javascript'}));
      try { return new Worker(url); } finally { URL.revokeObjectURL(url); }
    };
  }
})(typeof window === 'undefined' ? globalThis : window, function heartModel() {
  "use strict";
  const five = ['PK1','PK2','VK1','VK2','MK'], three = ['PK','VK','MK'];
  const finite = Number.isFinite;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  function zones(bounds) {
    if (!Array.isArray(bounds) || ![2,4].includes(bounds.length)) return [];
    let previous = 0;
    for (const n of bounds) {
      if (n == null) continue;
      if (!finite(n) || n <= previous) return [];
      previous = n;
    }
    const names = bounds.length === 4 ? five : three;
    return names.map((name, i) => {
      const lo = i === 0 ? -Infinity : bounds[i - 1];
      const hi = i === bounds.length ? Infinity : bounds[i];
      const known = lo != null && hi != null;
      const range = !known ? 'Unconfigured' : !finite(lo) ? '<' + hi : !finite(hi) ? '≥' + lo : lo + '–' + (hi - 1);
      return {name, lo, hi, known, range, color: names === five ? i : [1,3,4][i]};
    });
  }
  function zoneIndex(hr, bands) {
    if (!finite(hr) || hr <= 0) return -1;
    return bands.findIndex(z => z.known && z.lo <= hr && hr < z.hi);
  }

  function viewport(start, span, total) {
    total = Math.max(1000, total || 0);
    span = clamp(span, Math.min(1000, total), total);
    start = clamp(start, 0, total - span);
    return [start, start + span];
  }
  function zoom(view, scale, oldFraction, newFraction, total) {
    const oldSpan = view[1] - view[0];
    const span = clamp(oldSpan / Math.max(0.001, scale), Math.min(1000,total), total);
    return viewport(view[0] + oldSpan * oldFraction - span * newFraction, span, total);
  }
  function pan(view, fraction, total) {
    const span = view[1] - view[0];
    return viewport(view[0] - fraction * span, span, total);
  }
  function lowerBound(rows, t) {
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (rows[mid][0] < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function joined(a,b) { return a && b && a[1] != null && b[1] != null && a[2] === b[2]; }

  class Journal {
    constructor(intervalMs = 0) {
      this.interval = finite(intervalMs) && intervalMs > 0 ? intervalMs : 0;
      this.gap = this.interval ? this.interval * 1.5 : 4000;
      this.rows = [];
      this.last = null;
      this.lastSegment = null;
      this.needsSort = false;
      this.run = 0;
      this.end = 0;
    }
    append(points) {
      for (const input of points) {
        if (!input || !finite(input[0]) || input[0] < 0) continue;
        const [t, value, segment, wall] = input;
        const hr = finite(value) && value > 0 ? value : null;
        if (!this.last || this.last[1] == null || hr == null || segment !== this.lastSegment ||
            t < this.last[0] || t - this.last[0] > this.gap) this.run++;
        if (this.rows.length && t < this.end) this.needsSort = true;
        this.last = [t,hr,this.run,finite(wall) ? wall : null];
        this.lastSegment = segment;
        this.end = Math.max(this.end,t);
        this.rows.push(this.last);
      }
    }
    ordered() {
      // Old journals reconstructed from wall clocks can have out-of-order host timestamps.
      if (this.needsSort) {
        this.rows.sort((a,b) => a[0] - b[0]);
        this.needsSort = false;
      }
      return this.rows;
    }
    inspect(t, end) {
      if (!finite(t) || t < 0 || t > end) return null;
      const rows = this.ordered(), idx = lowerBound(rows,t);
      const right = rows[idx], left = rows[idx-1];
      if (right && right[0] === t) return right[1] == null ? null : right;
      if (this.interval) return left && left[1] != null && t < left[0] + this.interval ? left : null;
      if (!joined(left,right)) return null;
      return t-left[0] <= right[0]-t ? left : right;
    }
    stats(start, end, bounds) {
      const rows = this.ordered(), bands = zones(bounds);
      const result = {coverageMs:0,weightedBpmMs:0,avgHr:null,maxHr:null,minHr:null,
        zoneMs:bands.map(() => 0),unclassifiedMs:0,missingMs:Math.max(0,end-start)};
      if (!finite(start) || !finite(end) || end <= start) return result;
      const first = Math.max(0,lowerBound(rows,start)-1);
      for (let i=first; i<rows.length; i++) {
        const row = rows[i], next = rows[i+1], [t,hr] = row;
        if (t > end) break;
        if (hr == null) continue;
        // BLE coverage needs a confirming second observation in the same acquisition segment.
        // H10 memory entries are fixed-duration slots, including the final slot.
        const until = this.interval ? Math.min(t+this.interval,next?.[0] ?? Infinity)
          : joined(row,next) ? next[0] : t;
        const ms = Math.max(0, Math.min(until,end)-Math.max(start,t));
        if (t >= start || ms > 0) {
          result.minHr = result.minHr == null ? hr : Math.min(result.minHr,hr);
          result.maxHr = result.maxHr == null ? hr : Math.max(result.maxHr,hr);
        }
        if (!ms) continue;
        result.coverageMs += ms;
        result.weightedBpmMs += ms * hr;
        const z = zoneIndex(hr,bands);
        if (z >= 0) result.zoneMs[z] += ms;
        else result.unclassifiedMs += ms;
      }
      if (result.coverageMs) result.avgHr = result.weightedBpmMs / result.coverageMs;
      result.missingMs = Math.max(0,end-start-result.coverageMs);
      return result;
    }
    display(start,end,width,includeEdges=true) {
      const rows = this.ordered(), points = [];
      let from = lowerBound(rows,start), to = lowerBound(rows,end);
      while (to < rows.length && rows[to][0] === end) to++;
      if (includeEdges && joined(rows[from-1],rows[from])) from--;
      if (includeEdges && joined(rows[to-1],rows[to])) to++;
      let first,low,high,last,column,segment = 0,previous = null;
      function flush() {
        if (first == null) return;
        const indices = [...new Set([first,low,high,last])].sort((a,b)=>a-b);
        for (const i of indices) points.push([rows[i][0],rows[i][1],segment]);
        first = null;
      }
      for (let i=from;i<to;i++) {
        const row=rows[i];
        if (row[1] == null) {flush();previous=null;continue;}
        const bucket = Math.floor((row[0]-start) * width / Math.max(1,end-start));
        if (!joined(previous,row)) {flush();segment++;}
        if (bucket!==column) {flush();column=bucket;}
        if (first == null) first=low=high=i;
        if (row[1]<rows[low][1]) low=i;
        if (row[1]>rows[high][1]) high=i;
        last=i;previous=row;
      }
      flush();
      return points;
    }
    frame(view,width,bounds,cursor,selection,total) {
      const [start,end]=view;
      const points=this.display(start,end,width);
      const bands=zones(bounds), boundaries=bands.length ? bounds.filter(finite) : [];
      let low=Infinity,high=-Infinity;
      for(const n of boundaries){low=Math.min(low,n);high=Math.max(high,n);}
      for(const p of points){low=Math.min(low,p[1]);high=Math.max(high,p[1]);}
      low=finite(low)?Math.floor((low-5)/10)*10:80;
      high=finite(high)?Math.ceil((high+5)/10)*10:160;
      low=Math.max(0,low);
      const ticks=[];
      for(let tick=low;tick<=high;tick+=10)ticks.push(tick);
      const point=this.inspect(cursor,total);
      const inspected=point ? {elapsed:point[0],bpm:point[1],wall:point[3],zone:bands[zoneIndex(point[1],bands)]?.name || 'Unclassified'} : null;
      return {view,points,bands,boundaries,low,high,ticks,cursor,inspected,selection,
        stats:selection ? this.stats(selection[0],selection[1],bounds) : null};
    }
  }

  function attach(host) {
    let journal;
    host.onmessage = ({data:m})=>{
      try {
        if (m.op==='init') journal=new Journal(m.interval);
        else if(m.op==='append') journal.append(m.points);
        else if(m.op==='stats') host.postMessage({stats:journal.stats(m.start,m.end,m.bounds)});
        else if(m.op==='frame') host.postMessage({seq:m.seq,frame:journal.frame(m.view,m.width,m.bounds,m.cursor,m.selection,m.total)});
      } catch(error) {host.postMessage({error:String(error.message||error)});}
    };
  }
  return {zones,zoneIndex,viewport,zoom,pan,Journal,attach};
});
