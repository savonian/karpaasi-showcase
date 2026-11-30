package fi.karpaasi.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Time-weighted statistics. Each interval requires two valid observations in the same segment. */
final class SessionMetrics {
    static final long MAX_HR_INTERVAL_MS = 4000;
    static final String ACTIVITY_VERSION = "2024 Adult Compendium, gross MET-hours v1";
    static final String HR_VERSION = "Keytel 2005, no VO2max, Table V; DOI 10.1080/02640410470001730089";
    private final JSONObject config;
    private final JSONArray boundaries, phases, changes;
    private final JSONObject profile, calorie;
    final String method;
    final long[] zoneMs;
    private int lastBpm, lastSegment = -1, max;
    private long lastActive, coverage, weightedSum, inTarget, hrEnergyMs;
    private double hrEnergy;
    private long lastTargetStart = -1, currentTargetTime;

    SessionMetrics(JSONObject config) {
        this(config,new JSONArray());
    }

    SessionMetrics(JSONObject config,JSONArray changes) {
        this.config = config;
        this.changes = changes;
        this.profile = child(config, "profile");
        this.calorie = child(config, "calorie");
        JSONArray nested = child(config, "zoneProfile").optJSONArray("bounds");
        this.boundaries = nested != null ? nested : config.optJSONArray("zoneBoundaries");
        this.zoneMs = new long[boundaries != null && boundaries.length()==2 ? 3 : 5];
        this.phases = config.optJSONArray("phases");
        String selected = calorie.optString("mode", "activity");
        String sport = config.optString("sport");
        boolean aerobic = sport.equalsIgnoreCase("cycling") || sport.equalsIgnoreCase("running")
                || sport.equalsIgnoreCase("indoor cycling");
        this.method = "hr".equals(selected) && !aerobic ? "activity" : selected;
    }

    static JSONObject child(JSONObject object, String key) {
        JSONObject found = object.optJSONObject(key);
        return found == null ? new JSONObject() : found;
    }

    static int zone(int hr, JSONArray bounds) {
        if (hr <= 0 || bounds == null || (bounds.length()!=2 && bounds.length()!=4)) return -1;
        int previous=0;
        for (int i=0;i<bounds.length();i++) {
            if (bounds.isNull(i)) continue;
            int v=bounds.optInt(i,0);
            if (v<=previous || bounds.optDouble(i)!=v) return -1;
            previous=v;
        }
        for (int i=0;i<=bounds.length();i++) {
            boolean lower=i==0 || (!bounds.isNull(i-1) && hr>=bounds.optInt(i-1));
            boolean upper=i==bounds.length() || (!bounds.isNull(i) && hr<bounds.optInt(i));
            if (lower && upper) return i;
        }
        return -1;
    }

    static boolean within(JSONObject target, int hr) {
        if (target == null || !target.optBoolean("resolved")) return false;
        if (target.isNull("min") && target.isNull("max")) return false;
        return (target.isNull("min") || hr >= target.optInt("min"))
                && (target.isNull("max") || hr <= target.optInt("max"));
    }

    /** A phase with its own target overrides the whole-workout target, including no-target phases. */
    Phase phase(long position) {
        long cursor = 0;
        if (phases != null) {
            for (int i = 0; i < phases.length(); i++) {
                JSONObject phase = phases.optJSONObject(i);
                if (phase == null) continue;
                long duration = Math.round(phase.optDouble("minutes", 0) * 60000);
                int count = Math.max(1, phase.optInt("repeat", 1));
                if (duration <= 0) continue;
                long end = cursor + duration * count;
                if (position < end) {
                    long rep = (position - cursor) / duration;
                    return new Phase(phase.optString("name"),cursor + duration * rep, cursor + duration * (rep + 1),
                            phase.optJSONObject("target"),phase.optBoolean("allowAlerts",true));
                }
                cursor = end;
            }
        }
        return new Phase("",cursor,Long.MAX_VALUE,config.optJSONObject("target"),true);
    }

    static final class Phase {
        final String name;
        final long start,end;
        final JSONObject target;
        final boolean allowAlerts;
        Phase(String name,long start,long end,JSONObject target,boolean allowAlerts) {
            this.name = name; this.start=start; this.end = end; this.target = target;
            String label=name.toLowerCase(java.util.Locale.ROOT).replace("-","").replace(" ","");
            this.allowAlerts=allowAlerts && !label.contains("warmup") && !label.contains("cooldown") && !label.contains("recovery");
        }
    }

    /** The event timeline uses active time; paused edits at the same instant resolve in insertion order. */
    Phase effectiveTarget(long position) {
        int lo=0,hi=changes.length();
        while (lo<hi) {
            int mid=(lo+hi)>>>1;
            if (changes.optJSONObject(mid).optLong("activeMs")<=position) lo=mid+1;
            else hi=mid;
        }
        JSONObject selected=lo>0 ? changes.optJSONObject(lo-1) : null;
        long until=lo<changes.length() ? changes.optJSONObject(lo).optLong("activeMs") : Long.MAX_VALUE;
        long start=selected==null ? 0 : selected.optLong("activeMs");
        Phase planned=phase(position);
        if (selected!=null && !"planned".equals(selected.optString("choice"))) {
            return new Phase("",start,until,selected.optJSONObject("target"),planned.allowAlerts);
        }
        return new Phase(planned.name,Math.max(start,planned.start),Math.min(until,planned.end),
                planned.target,planned.allowAlerts);
    }

    JSONObject targetForSwitch(JSONObject request) throws JSONException {
        String choice=request.getString("choice");
        if (choice.equals("planned")) return null;
        JSONObject target=new JSONObject();
        Object min=JSONObject.NULL,max=JSONObject.NULL;
        switch(choice) {
            case "PK1": case "PK2": case "PK":
                boolean five=boundaries!=null && boundaries.length()==4;
                int upper=choice.equals("PK1") ? 0 : five ? 1 : 0;
                if (boundaries==null || (!five && !choice.equals("PK")) || boundaries.isNull(upper)
                        || (choice.equals("PK2") && boundaries.isNull(0)))
                    throw new IllegalArgumentException("This zone needs configured boundaries in the recorded profile.");
                max=boundaries.getInt(upper)-1;
                if (choice.equals("PK2")) min=boundaries.getInt(0);
                target.put("type","zone").put("from",choice.equals("PK") && five ? "PK1" : choice)
                        .put("to",choice.equals("PK") && five ? "PK2" : choice);
                break;
            case "custom":
                int low=request.optInt("min"),high=request.optInt("max");
                if (low<=0 || high<low || high>300 || request.optDouble("min")!=low || request.optDouble("max")!=high)
                    throw new IllegalArgumentException("Enter a whole-bpm range between 1 and 300.");
                min=low;max=high;target.put("type","custom");break;
            default: throw new IllegalArgumentException("Choose a cycling target.");
        }
        return target.put("resolved",true).put("min",min).put("max",max).put("minBpm",min).put("maxBpm",max);
    }

    void sample(long active, int segment, int hr, boolean valid) {
        long delta = active - lastActive;
        if (valid && lastBpm > 0 && lastSegment == segment && delta > 0 && delta <= MAX_HR_INTERVAL_MS) {
            addCoverage(lastActive, delta, lastBpm);
        }
        lastBpm = valid ? hr : 0;
        lastActive = active;
        lastSegment = segment;
        if (valid) max = Math.max(max, hr);
    }

    /** A slot of known duration reported by H10 onboard HR recording, including its final slot. */
    void sampledInterval(long activeMs,int segment,int bpm,long intervalMs,boolean valid) {
        if (!valid || bpm<=0 || intervalMs<=0) return;
        max=Math.max(max,bpm);
        addCoverage(activeMs,intervalMs,bpm);
    }

    private void addCoverage(long start,long duration,int bpm) {
        coverage+=duration;
        weightedSum+=bpm*duration;
        int zone=zone(bpm,boundaries);
        if (zone>=0) zoneMs[zone]+=duration;
        long stop=start+duration;
        for (long position=start; position<stop;) {
            Phase phase=effectiveTarget(position);
            long end=Math.min(phase.end,stop);
            if (phase.start!=lastTargetStart) { lastTargetStart=phase.start;currentTargetTime=0; }
            if (within(phase.target,bpm)) {
                inTarget+=end-position;
                currentTargetTime+=end-position;
            }
            position=end;
        }
        if ("hr".equals(method) && calorie.optBoolean("steady")) {
            double kcal=hrKcal(bpm,duration,profile.optDouble("weightKg"),profile.optInt("age"),profile.optString("sex"));
            if (Double.isFinite(kcal)) { hrEnergy+=kcal; hrEnergyMs+=duration; }
        }
    }

    static double hrKcal(int hr, long ms, double kg, int age, String sex) {
        // Conservative supported range from the study population and the reported linear HR range.
        if (!Double.isFinite(kg) || kg < 47 || kg > 120 || age < 18 || age > 45 || hr < 90 || hr > 150)
            return Double.NaN;
        double kjPerMin;
        if ("male".equals(sex)) kjPerMin = -55.0969 + .6309 * hr + .1988 * kg + .2017 * age;
        else if ("female".equals(sex)) kjPerMin = -20.4022 + .4472 * hr - .1263 * kg + .074 * age;
        else return Double.NaN;
        return kjPerMin / 4.184 * ms / 60000.0;
    }

    void addTo(JSONObject result, long active) throws JSONException {
        result.put("coverageMs", coverage).put("missingMs", Math.max(0, active - coverage))
                .put("avgHr", coverage > 0 ? Math.round((double) weightedSum / coverage) : JSONObject.NULL)
                .put("maxHr", max > 0 ? max : JSONObject.NULL).put("timeInTargetMs", inTarget)
                .put("currentTargetTimeMs",effectiveTarget(active).start==lastTargetStart ? currentTargetTime : 0);
        JSONArray zones = new JSONArray();
        long classified = 0;
        for (long duration : zoneMs) { zones.put(duration); classified += duration; }
        result.put("zoneMs", zones).put("combinedZoneMs",combined(zones))
                .put("unclassifiedMs", Math.max(0, coverage - classified));
        double kcal = Double.NaN;
        long estimable = 0;
        String version = "";
        if ("hr".equals(method)) {
            version = HR_VERSION;
            if (hrEnergyMs > 0) { kcal = hrEnergy; estimable = hrEnergyMs; }
        } else if ("activity".equals(method)) {
            version = ACTIVITY_VERSION;
            double met = calorie.optDouble("met");
            double weight = profile.optDouble("weightKg");
            if (weight > 0 && met > 0) { kcal = met * weight * active / 3600000.0; estimable = active; }
        }
        result.put("calorieMethod", method).put("calorieVersion", version).put("calorieCoverageMs", estimable)
                .put("kcal", Double.isFinite(kcal) ? Math.round(kcal) : JSONObject.NULL);
    }

    static JSONArray combined(JSONArray bins) {
        if (bins==null) return null;
        if (bins.length()==3) return bins;
        if (bins.length()!=5) return null;
        return new JSONArray().put(bins.optLong(0)+bins.optLong(1))
                .put(bins.optLong(2)+bins.optLong(3)).put(bins.optLong(4));
    }
}
