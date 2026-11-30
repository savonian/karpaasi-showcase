package fi.karpaasi.app;

/** Elapsed-realtime anchors include device sleep; a process outage never earns active minutes. */
final class WorkoutClock {
    private long activeBase, elapsedBase, activeAnchor, elapsedAnchor;
    private boolean paused;

    WorkoutClock(long now) { activeAnchor = elapsedAnchor = now; }
    static WorkoutClock recovered(long now,long wall,long previousMono,long previousWall,int boot,int previousBoot,
                                  long savedElapsed,long savedActive) {
        WorkoutClock clock = new WorkoutClock(now);
        long gap = boot >= 0 && boot == previousBoot && now >= previousMono
                ? now - previousMono : Math.max(0, wall - previousWall);
        clock.activeBase = savedActive;
        clock.elapsedBase = savedElapsed + gap;
        clock.paused = true;
        return clock;
    }
    long active(long mono) { return activeBase + (paused ? 0 : Math.max(0,mono - activeAnchor)); }
    long elapsed(long mono) { return elapsedBase + Math.max(0,mono - elapsedAnchor); }
    boolean accepts(long mono) { return !paused && mono >= activeAnchor; }
    void pause(long mono) {
        if (!paused) { activeBase=active(mono); paused=true; }
    }
    void resume(long mono) {
        if (paused) { activeAnchor=mono; paused=false; }
    }
}
