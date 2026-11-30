package fi.karpaasi.app;

import org.json.JSONObject;

/** Sustained deviation uses the monotonic receiver clock; recovery and easy targets only warn above. */
final class ZoneAlert {
    private int previousSide;
    private long since, phaseEnd=-1, lastAlert=-90000;

    void reset() { previousSide=0;since=0; }

    boolean due(SessionMetrics.Phase phase,JSONObject planned,boolean valid,int hr,long mono,int seconds) {
        if (phase.end!=phaseEnd) { phaseEnd=phase.end;reset(); }
        JSONObject target=phase.target;
        if (!valid || !phase.allowAlerts || target==null || !target.optBoolean("resolved")) {
            reset();return false;
        }
        boolean easy=easy(target) || ("custom".equals(target.optString("type")) && easy(planned));
        int low=easy || target.isNull("min") ? 0 : target.optInt("min");
        int high=target.isNull("max") ? Integer.MAX_VALUE-2 : target.optInt("max");
        int side=hr<low-2 ? -1 : hr>high+2 ? 1 : 0;
        if ((previousSide<0 && hr<low) || (previousSide>0 && hr>high)) side=previousSide;
        if (side!=previousSide) { previousSide=side;since=mono; }
        long delay=Math.max(5,Math.min(600,seconds))*1000L;
        if (side==0 || mono-since<delay || mono-lastAlert<90000) return false;
        lastAlert=mono;
        return true;
    }

    private static boolean easy(JSONObject target) {
        return target!=null && "zone".equals(target.optString("type")) && target.optString("from").startsWith("PK");
    }
}
