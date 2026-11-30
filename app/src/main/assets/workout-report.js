/* A plain-text export of completed session summaries. Sensor series are never needed here. */
(function (root, factory) {
  "use strict";
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./heart-model.js"), require("./analysis.js"));
  } else {
    root.WorkoutReport = factory(root.HeartModel, root.SessionAnalysis);
  }
})(typeof window === "undefined" ? globalThis : window, function (heart, analysis) {
  "use strict";
  const localTime = new Intl.DateTimeFormat("en-GB", {
    timeZone:"Europe/Helsinki", year:"numeric", month:"2-digit", day:"2-digit",
    hour:"2-digit", minute:"2-digit", hourCycle:"h23"
  });
  const sports = new Map(Object.entries({
    cycling:"Cycling", running:"Running", strength:"Strength", tennis:"Tennis",
    skiing:"Cross-country skiing", mobility:"Mobility"
  }));
  const sources = new Map(Object.entries({
    estimated:"estimated", user:"user-entered", measured:"test-based", mixed:"mixed sources"
  }));
  const text = value => typeof value === "string" ? value.trim() : "";
  const ms = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const hr = value => Number.isInteger(value) && value > 0 ? value : null;
  const list = value => Array.isArray(value) ? value : [];
  const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
  const workoutCount = n => n+" workout"+(n === 1 ? "" : "s");

  function elapsed(value) {
    if (value == null) return "unknown";
    if (value === 0) return "0s";
    if (value < 1000) return "<1s";
    const seconds = Math.floor(value / 1000);
    const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
    return [h && h+"h", m && m+"m", s && s+"s"].filter(Boolean).join(" ");
  }

  function dateParts(stamp) {
    if (!Number.isFinite(stamp) || !Number.isFinite(new Date(stamp).valueOf())) return null;
    const p = Object.fromEntries(localTime.formatToParts(stamp).map(item => [item.type,item.value]));
    return {day:p.year+"-"+p.month+"-"+p.day, time:p.hour+":"+p.minute};
  }

  function dateBound(value) {
    if (value == null || value === "") return "";
    const parsed = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(value+"T00:00:00Z") : null;
    if (!parsed || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0,10) !== value) {
      throw new RangeError("Choose a valid calendar date.");
    }
    return value;
  }

  function addWeek(weeks, day, active, rpe) {
    // The timezone conversion already produced a Helsinki date. UTC arithmetic on that
    // calendar label avoids changing weeks during summer-time or year transitions.
    const monday = new Date(day+"T12:00:00Z");
    monday.setUTCDate(monday.getUTCDate()-(monday.getUTCDay()+6)%7);
    const key = monday.toISOString().slice(0,10);
    if (!weeks.has(key)) weeks.set(key,{count:0,active:0,unknownActive:0,load:0,rated:0});
    const week = weeks.get(key);
    week.count++;
    if (active == null) { week.unknownActive++; return; }
    week.active += active;
    if (Number.isInteger(rpe) && rpe >= 0 && rpe <= 10) {
      week.load += active/60000*rpe;
      week.rated++;
    }
  }

  function coverage(session, active, manual) {
    if (manual) return 0;
    const covered = ms(session.coverageMs);
    if (covered == null) return null;
    return active == null || covered <= active ? covered : null;
  }

  function recordedProfile(s) {
    if (s.zoneDisplayProfile || s.recoveryZoneProfile) return s.zoneDisplayProfile || s.recoveryZoneProfile;
    const profile = s.config?.zoneProfile;
    return Array.isArray(profile?.bounds) ? profile : {...profile,bounds:s.config?.zoneBoundaries};
  }

  function zoneView(profile, values, covered, recovery) {
    const bounds = list(profile?.bounds);
    if (!(covered > 0) || !bounds.every(n => n == null || Number.isInteger(n))) return null;
    const bands = heart.zones(bounds);
    if (!bands.some(b => b.known) || bands.length !== list(values).length) return null;
    const times = bands.map((b,i) => b.known ? ms(values[i]) : null);
    if (times.every(n => n == null)) return null;
    const classified = times.reduce((sum,n) => sum + (n ?? 0), 0);
    if (classified > covered) return null;
    const source = sources.get(profile?.source) || "source unrecorded";
    const profileText = bands.length+"-zone · upper-zone starts "+
      bounds.map(n => n ?? "?").join("/")+" bpm · "+source+(recovery ? " · recovery snapshot" : "");
    return {profileText, names:bands.map(b => b.name), times, unattributed:covered-classified};
  }

  function distribution(z) {
    const fields = z.names.map((name,i) => name+" "+(z.times[i] == null ? "?" : elapsed(z.times[i])));
    if (z.unattributed) fields.push("unclassified or unattributed "+elapsed(z.unattributed));
    return fields.join(" · ");
  }

  function addZoneTotal(groups, view) {
    const key = view.profileText;
    if (!groups.has(key)) {
      groups.set(key,{...view,times:view.times.map(() => null),unattributed:0,count:0,partial:false});
    }
    const group = groups.get(key);
    view.times.forEach((n,i) => {
      if (n != null) group.times[i] = (group.times[i] ?? 0) + n;
    });
    group.partial ||= view.times.some(n => n == null);
    group.unattributed += view.unattributed;
    group.count++;
  }

  function targetLabel(t) {
    if (!t || typeof t !== "object") return "";
    const words = [];
    if (t.type === "zone" && text(t.from)) words.push(t.from+(text(t.to) && t.to !== t.from ? "–"+t.to : ""));
    const lo = hr(t.min ?? t.minBpm), hi = hr(t.max ?? t.maxBpm);
    if (t.resolved && (lo || hi)) {
      words.push((lo && hi ? lo+"–"+hi : lo ? "≥"+lo : "≤"+hi)+" bpm");
    } else if (t.type === "zone" || t.type === "custom") words.push("bpm unconfigured");
    if (text(t.cue)) words.push(text(t.cue));
    return words.join(" · ");
  }

  function workoutSection(row, index, totals) {
    const s = row.session, c = s.context || {}, cfg = s.config || {};
    const sportId = text(s.sport) || text(cfg.sport);
    const sport = sports.get(sportId) || sportId || "Sport unknown";
    const manual = s.manual === true || s.entryType === "manual-entry" || s.entryType === "manual-timer";
    const active = ms(s.activeMs), wallTime = ms(s.elapsedMs), covered = coverage(s,active,manual);
    const local = row.date ? row.date.day+" "+row.date.time : "date unknown";
    const reference = "Workout "+index+" · "+local;
    const source = manual ? "manual" : s.entryType === "h10-memory" ? "H10 memory" :
      s.entryType === "sensor-workout" ? "H10 live" : "";
    const title = text(s.title) || text(cfg.title);
    const lines = [[reference,sport,title && title !== sport ? title : "",source].filter(Boolean).join(" · ")];
    if (!totals.sports.has(sport)) totals.sports.set(sport,{count:0,active:0,unknown:0});
    const category = totals.sports.get(sport);
    category.count++;
    if (active == null) { category.unknown++; totals.unknownActive++; }
    else { category.active += active; totals.active += active; }
    const spans = ["Active "+elapsed(active)];
    if (wallTime !== active || wallTime == null) spans.push("elapsed "+elapsed(wallTime));
    if (s.startTimeSource === "user-assigned") spans.push("start time assigned by user");
    lines.push(spans.join(" · "));
    if (covered == null) totals.unknownCoverage++;
    else {
      totals.covered += covered;
      if (active != null) { totals.knownActive += active; totals.pairedCoverage += covered; }
    }
    if (manual) {
      lines.push("Manual entry · no sensor HR");
    } else {
      const average = covered === 0 ? null : hr(s.avgHr);
      const heartLine = ["HR avg "+(average ?? "?")+" / max "+(hr(s.maxHr) ?? "?")+" bpm",
        "valid HR "+elapsed(covered)];
      if (covered != null && active != null) heartLine.push("missing "+elapsed(active-covered));
      lines.push(heartLine.join(" · "));
    }
    const rpe = c.rpe ?? s.rpe;
    if (row.date) addWeek(totals.weeks,row.date.day,active,rpe);
    const efforts = [["RPE",rpe],["breathing difficulty",c.breathing],["leg fatigue",c.legs]]
      .filter(([,v]) => Number.isInteger(v) && v >= 0 && v <= 10)
      .map(([k,v]) => k+" "+v+"/10");
    if (efforts.length) lines.push(efforts.join(" · "));
    if (text(c.bikeId) || ms(c.rpm) != null || text(c.resistance)) {
      lines.push(["Bike workload",text(c.bikeId),ms(c.rpm) == null ? "" : c.rpm+" rpm",
        text(c.resistance) ? "resistance "+text(c.resistance) : ""].filter(Boolean).join(" · "));
    }
    if (Number.isFinite(s.kcal) && s.kcal >= 0) {
      const method = s.calorieMethod === "hr" ? "HR" : s.calorieMethod === "activity" ? "activity/MET" : "";
      const estimatedTime = ms(s.calorieCoverageMs);
      lines.push("Energy estimate ~"+s.kcal+" kcal"+(method ? " · "+method : "")+
        (estimatedTime != null && estimatedTime !== active ? " · covers "+elapsed(estimatedTime) : ""));
    }
    if (!manual && covered !== 0) {
      const z = zoneView(recordedProfile(s),s.zoneMs,covered,!!s.recoveryZoneProfile);
      if (z) {
        addZoneTotal(totals.original,z);
        lines.push("Recorded "+z.profileText+" · "+distribution(z));
      } else {
        lines.push("Recorded zone distribution unavailable");
        if (covered != null) totals.unattributed += covered;
      }
    }
    if (s.reclassifiedZones) {
      const d = s.reclassifiedZones;
      const z = zoneView(d.profile,d.zoneMs,coverage(d,active,false),false);
      if (z) {
        addZoneTotal(totals.derived,z);
        lines.push("Explicit reclassification · "+z.profileText+" · "+distribution(z));
      } else lines.push("Explicit reclassification · distribution unavailable");
    }
    const planned = targetLabel(cfg.target);
    const switches = list(s.targetChanges).filter(e => e && typeof e === "object");
    if (planned) lines.push("Planned target · "+planned);
    for (const event of switches) {
      const target = targetLabel(event.target);
      const label = event.choice === "planned" ? "return to plan" : event.choice === "custom" && target ?
        "custom "+target : target || text(event.choice) || "unspecified";
      lines.push("Target switch at "+elapsed(ms(event.elapsedMs))+" elapsed · "+label);
    }
    if (ms(s.timeInTargetMs) != null && covered > 0 &&
      (s.timeInTargetMs > 0 || cfg.target?.resolved || switches.length || list(cfg.phases).some(p => p?.target?.resolved))) {
      lines.push("Time in effective HR targets "+elapsed(s.timeInTargetMs));
    }
    const marks = list(s.annotations).filter(a => a && text(a.label) && ms(a.startMs) != null);
    if (sportId === "tennis" && wallTime != null) {
      const match = analysis.mergeRanges(marks,wallTime).reduce((sum,[a,b]) => sum+b-a,0);
      if (match) lines.push("Marked match play "+elapsed(match)+" elapsed (overlapping ranges counted once)");
    }
    for (const mark of marks) {
      const end = ms(mark.endMs);
      lines.push("Mark "+elapsed(mark.startMs)+(end != null ? "–"+elapsed(end) : "")+" elapsed · "+text(mark.label));
    }
    const tags = list(c.tags).map(text).filter(Boolean);
    if (tags.length) lines.push("Tags · "+tags.join(", "));
    const notes = text(c.notes ?? s.notes), planNotes = text(cfg.notes);
    if (planNotes && planNotes !== notes) lines.push("Plan note · "+planNotes);
    if (notes) lines.push((!text(c.notes) && notes === planNotes ? "Plan note" : "Notes")+" · "+notes);
    return {reference:reference+(sports.has(sportId) ? " · "+sport : ""), body:lines.join("\n")};
  }

  function totalTime(value, unknown, groupSize) {
    return unknown === groupSize ? "unknown" : elapsed(value)+(unknown ? " known ("+unknown+" unknown)" : "");
  }

  function weeklyTrend(weeks) {
    const lines = ["Weekly training · Monday starts in Helsinki · weeks with no recorded workouts omitted"];
    const showLoad = Array.from(weeks.values()).some(w => w.rated > 0);
    if (showLoad) lines.push("RPE load = active minutes × reported session RPE, summed in arbitrary units (AU).");
    for (const [monday,w] of weeks) {
      let line = monday+" · "+workoutCount(w.count)+" · active "+totalTime(w.active,w.unknownActive,w.count);
      if (showLoad) {
        const au = w.rated ? Math.round(w.load*10)/10+" AU" : "?";
        line += " · RPE load "+au+" ("+w.rated+"/"+w.count+" sessions with RPE and active time)";
      }
      lines.push(line);
    }
    return {reference:"Weekly training",body:lines.join("\n")};
  }

  function overview(t, count) {
    const rate = t.knownActive > 0 ? " · "+Math.round(100*t.pairedCoverage/t.knownActive)+
      "% of active time with known coverage · missing "+elapsed(t.knownActive-t.pairedCoverage)+" across those workouts" : "";
    const lines = ["Period totals · "+workoutCount(count)+" · active "+totalTime(t.active,t.unknownActive,count),
      "Valid HR "+totalTime(t.covered,t.unknownCoverage,count)+rate,
      "Active time by sport"];
    for (const [sport,s] of t.sports) lines.push("  "+sport+" ×"+s.count+" · "+totalTime(s.active,s.unknown,s.count));
    for (const [label,groups] of [["Recorded",t.original],["Explicit reclassification (alternative analysis)",t.derived]]) {
      for (const z of groups.values()) {
        lines.push(label+" "+z.profileText+" · "+workoutCount(z.count)+" · "+distribution(z)+
          (z.partial ? " · partial profile or bins" : ""));
      }
    }
    if (t.unattributed) lines.push("Covered time without an attributable recorded distribution "+elapsed(t.unattributed));
    return {reference:"Period totals",body:lines.join("\n")};
  }

  // Leave room for the fixed header, scope, part numbers and prompt. A continued section
  // is always identified without repeating its measured totals or its user-entered text.
  const bodyLimit = 13200;
  function sliceEnd(value,start,limit,segments) {
    const ceiling = Math.min(start+limit,value.length);
    if (ceiling === value.length) return ceiling;
    const newline = value.lastIndexOf("\n",ceiling-1), space = value.lastIndexOf(" ",ceiling-1);
    if (newline >= start+limit/2) return newline+1;
    if (space >= start+limit*0.8) return space+1;
    const boundary = segments?.containing(ceiling)?.index;
    if (boundary > start) return boundary;
    const previous = value.charCodeAt(ceiling-1);
    return previous >= 0xd800 && previous <= 0xdbff ? ceiling-1 : ceiling;
  }

  function paginate(sections) {
    const pages = [];
    let page = "";
    for (const {reference,body} of sections) {
      if (page && page.length+2+body.length > bodyLimit) { pages.push(page); page = ""; }
      if (body.length <= bodyLimit) {
        page += (page ? "\n\n" : "")+body;
        continue;
      }
      const segments = typeof Intl.Segmenter === "function" ? new Intl.Segmenter().segment(body) : null;
      for (let start=0; start<body.length;) {
        const prefix = start ? reference+" (continued)\n" : "";
        const end = sliceEnd(body,start,bodyLimit-prefix.length,segments);
        page = prefix+body.slice(start,end);
        if (end < body.length) { pages.push(page); page = ""; }
        start = end;
      }
    }
    if (page) pages.push(page);
    return pages;
  }

  function build(sessions, options = {}) {
    const from = dateBound(options.from), to = dateBound(options.to);
    if (from && to && to < from) throw new RangeError("The end date must be on or after the start.");
    let undatedCount = 0;
    const rows = [];
    // History is projected from the finished-session table. Accept older summaries with
    // missing fields and skip explicit pending records if a caller supplies a mixed list.
    for (const s of list(sessions)) {
      if (!s || typeof s !== "object" || s.finished === false || s.finished === 0 ||
        ["planned","skipped","pending","recording","in-progress"].includes(s.status)) continue;
      const date = dateParts(s.startMs);
      if (!date) undatedCount++;
      if ((from || to) && (!date || (from && date.day < from) || (to && date.day > to))) continue;
      rows.push({session:s,date});
    }
    rows.sort((a,b) => cmp(a.date ? a.session.startMs : Infinity,b.date ? b.session.startMs : Infinity) ||
      cmp(text(a.session.id),text(b.session.id)));
    const firstDate = rows[0]?.date?.day ?? null;
    let lastDate = null;
    for (const row of rows) if (row.date) lastDate = row.date.day;
    const result = {parts:[],sessionCount:rows.length,firstDate,lastDate,undatedCount};
    if (!rows.length) return result;
    const totals = {active:0,unknownActive:0,covered:0,unknownCoverage:0,pairedCoverage:0,knownActive:0,
      unattributed:0,sports:new Map(),weeks:new Map(),original:new Map(),derived:new Map()};
    const sections = rows.map((r,i) => workoutSection(r,i+1,totals));
    if (totals.weeks.size > 1) sections.unshift(weeklyTrend(totals.weeks));
    sections.unshift(overview(totals,rows.length));
    const pages = paginate(sections);
    const scope = from || to ? (from || "earliest")+" through "+(to || "latest") :
      "All completed workouts"+(firstDate ? " · "+firstDate+" through "+lastDate : "");
    const dateNote = undatedCount ? " · "+undatedCount+" undated "+(from || to ? "excluded" : "included") : "";
    result.parts = pages.map((body,i) => [
      "KARPAASI workout report · Part "+(i+1)+" of "+pages.length,
      scope+" · "+workoutCount(rows.length)+" · Helsinki time"+dateNote,
      "Review my training consistency, intensity balance and effort at comparable workloads. Suggest one next step and flag gaps in the evidence."+
        (pages.length > 1 && i < pages.length-1 ? " Wait for the remaining parts before the full review." : ""),
      "? means unavailable. Optional fields appear when recorded."+
        (totals.derived.size ? " Explicit reclassifications are alternative views of the same HR time." : ""),
      "",body
    ].join("\n"));
    return result;
  }

  return {build};
});
