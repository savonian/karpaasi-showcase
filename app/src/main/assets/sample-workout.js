/* A generated, read-only cycling session. Its data source lives only in this view. */
(() => {
  "use strict";
  const bounds = [120, 138, 152, 166];
  const durationMs = 30 * 60000;
  const session = {
    id: "synthetic-cycling-intervals", title: "Cycling intervals · Synthetic sample", elapsedMs: durationMs,
    config: {zoneProfile: {bounds}},
    annotations: [6, 12, 18].map((minute, i) => ({
      startMs: minute * 60000, endMs: (minute + 4) * 60000, label: "Effort " + (i + 1)
    }))
  };

  function generatePoints() {
    const points = [];
    let hr = 96;
    for (let second = 0; second <= durationMs / 1000; second++) {
      let target;
      if (second < 360) {
        target = 100 + second / 12;
      } else if (second < 1440) {
        const block = Math.floor((second - 360) / 360);
        target = (second - 360) % 360 < 240 ? 155 + block * 6 : 124;
      } else {
        target = 123 - (second - 1440) / 16;
      }
      hr += (target - hr) / 42;
      const bpm = Math.round(hr + 1.4 * Math.sin(second / 13) + 0.9 * Math.sin(second / 5));
      // One deliberate gap exercises the same discontinuity handling as a saved journal.
      if (second <= 1050 || second >= 1080) points.push([second * 1000, bpm, second < 1080 ? 1 : 2]);
    }
    return points;
  }

  function render(host, {button, ic, metric, time}) {
    const points = generatePoints();
    const journal = new HeartModel.Journal();
    journal.append(points);
    const stats = journal.stats(0, durationMs, bounds);
    const zones = HeartModel.zones(bounds);
    host.innerHTML = '<article class="record-detail sample-detail stack">'+
      '<div class="between">'+button("nav", ic("back")+"History", "text-action", "history")+
      '<span class="sample-label">Synthetic sample</span></div>'+
      '<header class="sample-heading"><h1>Cycling intervals</h1><p>3 × 4 min efforts with 2 min recoveries</p></header>'+
      '<section class="panel sample-metrics stats" aria-label="Sample workout summary">'+
      metric(time(durationMs), "Duration")+metric(Math.round(stats.avgHr), "Average bpm")+metric(stats.maxHr, "Peak bpm")+'</section>'+
      '<section class="panel sample-chart">'+HeartChart.markup()+
      '<p class="sample-coverage">'+ic("sensor")+'Generated HR · '+time(stats.coverageMs)+' covered · '+time(stats.missingMs)+' gap</p></section>'+
      '<section class="panel"><h2>Time in zones</h2><div class="sample-zones">'+zones.map((z, i) =>
        '<div class="sample-zone"><span>'+z.name+'</span><progress aria-label="'+z.name+' share of covered time" max="'+
        stats.coverageMs+'" value="'+stats.zoneMs[i]+'" style="--band:var(--hr-color-'+i+')"></progress><b>'+
        time(stats.zoneMs[i])+'</b></div>').join("")+
      '</div><p class="cue">These zones and heart rates belong to the sample. Your training history and exports contain only your workouts.</p></section></article>';
    const load = (_id, after) => {
      const next = Math.min(after + 1024, points.length);
      return {points: points.slice(after, next), next, more: next < points.length};
    };
    HeartChart.update(host.querySelector(".hr-series"), session, load, false, {allowMark:false});
  }
  window.SampleWorkout = {render};
})();
