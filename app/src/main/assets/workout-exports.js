(() => {
  "use strict";

  function mount(host, {sessions, today, addDays, copy, saveText, download, progress}) {
    host.innerHTML = `<div class="workout-exports stack">
      <label class="field">Workout period<select name="period">
        <option value="all">All time</option><option value="7">Last 7 days</option>
        <option value="30">Last 30 days</option><option value="custom">Choose dates</option>
      </select></label>
      <div class="export-dates" hidden>
        <label class="field">From<input type="date" name="from" required></label>
        <label class="field">Through<input type="date" name="to" required></label>
      </div>
      <p class="export-count" aria-live="polite"></p>
      <section class="export-format stack">
        <h3>ChatGPT report</h3><p class="subtext">Workout summaries, effort, notes and training totals in plain text.</p>
        <label class="field" hidden>Report part<select name="part"></select></label>
        <button class="primary" data-copy>Copy for ChatGPT</button>
        <p class="export-status" data-report-status role="status"></p>
        <button class="text-action" data-text>Save full report (.txt)</button>
        <details data-preview><summary>Preview report</summary><textarea readonly aria-label="Workout report text" spellcheck="false"></textarea></details>
      </section>
      <section class="export-format stack">
        <h3>Workout data</h3><p class="subtext">One JSON file with workout details and every saved heart-rate and RR sample. ECG is excluded.</p>
        <button class="secondary" data-json>Download workouts (.json)</button>
        <p class="export-status" data-archive-status role="status"></p>
      </section>
      <details class="extra-exports"><summary>Calendar, profile &amp; progress export</summary>
        <p class="subtext">All-time planner, profile, weigh-ins, Cooper tests and workout summaries.</p>
        <div class="buttons"><button class="secondary" data-progress>Save progress JSON</button><button class="quiet" data-share>Share progress</button></div>
      </details></div>`;
    const el = selector => host.querySelector(selector);
    const period = el('[name="period"]'), dates = el(".export-dates");
    const from = el('[name="from"]'), to = el('[name="to"]'), part = el('[name="part"]');
    const preview = el("[data-preview]"), text = el("textarea"), status = el("[data-report-status]");
    const archiveStatus = el("[data-archive-status]");
    const copyButton = el("[data-copy]"), saveButton = el("[data-text]"), jsonButton = el("[data-json]");
    let report, scope, copied = new Set();
    from.value = addDays(today, -29);
    to.value = today;

    function selectPart() {
      const i = Number(part.value) || 0;
      text.value = report?.parts[i] || "";
      const total = report?.parts.length || 0;
      copyButton.textContent = total > 1 ? "Copy part " + (i + 1) + " of " + total : "Copy for ChatGPT";
      status.textContent = copied.has(i) ? "Copied. Paste this part into your chat." : "";
    }
    function refresh() {
      dates.hidden = period.value !== "custom";
      archiveStatus.textContent = "";
      scope = {};
      let message = "";
      if (period.value === "custom") {
        scope = {from: from.value, to: to.value};
        if (!scope.from || !scope.to || scope.from > scope.to) message = "Choose a start date on or before the end date.";
      } else if (period.value !== "all") {
        scope = {from: addDays(today, 1 - Number(period.value)), to: today};
      }
      const validRange = !message;
      if (!sessions && validRange) message = "Could not load the text report. Workout data can still be downloaded from Android.";
      report = null;
      if (!message) {
        try { report = WorkoutReport.build(sessions, scope); }
        catch (error) { message = error instanceof RangeError ? error.message : "Could not prepare the workout report."; }
      }
      const count = report?.sessionCount || 0;
      el(".export-count").textContent = message || (count ?
        count + (count === 1 ? " completed workout" : " completed workouts") +
          (report.firstDate ? " · " + report.firstDate + (report.lastDate && report.lastDate !== report.firstDate ? " – " + report.lastDate : "") : "") :
        "No completed workouts in this period.");
      copied = new Set();
      part.replaceChildren();
      const parts = report?.parts || [];
      for (let i = 0; i < parts.length; i++) part.add(new Option("Part " + (i + 1) + " of " + parts.length, String(i)));
      part.parentElement.hidden = parts.length <= 1;
      copyButton.disabled = saveButton.disabled = !count;
      jsonButton.disabled = !validRange || (report !== null && !count);
      preview.hidden = !count;
      selectPart();
    }
    period.onchange = from.onchange = to.onchange = refresh;
    part.onchange = selectPart;
    copyButton.onclick = async () => {
      const value = text.value, i = Number(part.value);
      try {
        if (copy) {
          if (!copy(value)) throw new Error();
        } else {
          await navigator.clipboard.writeText(value);
        }
        copied.add(i);
        if (part.options.length > 1) part.options[i].text = "Part " + (i + 1) + " of " + part.options.length + " ✓";
        status.textContent = part.options.length > 1 ?
          "Part " + (i + 1) + " copied. Paste it into your chat." : "Copied. Open ChatGPT and paste into your chat.";
      } catch {
        preview.open = true;
        text.focus();
        text.select();
        status.textContent = "Use Copy on the selected report text, or save the full report as a file.";
      }
    };
    saveButton.onclick = () => {
      const fullText = report.parts.join("\n\n");
      if (saveText) {
        saveText(fullText);
      } else {
        const url = URL.createObjectURL(new Blob([fullText], {type:"text/plain;charset=utf-8"}));
        const a = document.createElement("a");
        a.href = url;
        a.download = "karpaasi-report-" + today + ".txt";
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
      }
    };
    jsonButton.onclick = () => {
      const result = download(scope);
      archiveStatus.textContent = result.ok ? "" :
        (result.error || "Open KARPAASI on Android to download the workout data.");
    };
    el("[data-progress]").onclick = () => progress(false);
    el("[data-share]").onclick = () => progress(true);
    refresh();
  }
  window.WorkoutExports = {mount};
})();
