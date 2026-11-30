# KARPAASI

I built KARPAASI to see how much of each workout I actually spent at a given intensity. It is an offline Android training log for the Polar H10 chest strap. I can record cycling with my phone, leave it off court during tennis, and export the results from both sessions for review.

<img src="docs/images/cycling-intervals.png" width="385" alt="The running Android app showing a labelled synthetic cycling session, its heart-rate chart in bpm, a gap in coverage and a five-zone legend.">

*Android 14 emulator, running the public app. The sample generates three four-minute efforts and a 30-second gap in a 30-minute session.* [Watch the Android walkthrough](https://github.com/savonian/karpaasi-showcase/releases/download/v1.3.2/KARPAASI-demo.mp4)

## Try it without a strap

On Android 13 or newer, install the signed showcase APK, open **History → Explore sample workout**, and tap **Full**. Expand the chart and drag across an effort with the range tool to see its average HR and covered time. The sample runs entirely in memory and stays out of your history and exports. You can also log a manual workout and reopen it from **History → Calendar**. [Download the Android APK](https://github.com/savonian/karpaasi-showcase/releases/latest/download/KARPAASI-showcase.apk)

## What the app records

| Mode | What you get |
| --- | --- |
| Live with a Polar H10 | Heart rate in bpm, RR intervals when the strap reports them, optional ECG display and full-resolution storage. The phone records host receipt times and marks acquisition gaps. |
| H10 memory | Start a one-second HR recording on the strap, leave the phone behind, then reconnect to stop and import it. The strap holds one exercise. RR and ECG capture require live mode. |
| Phone only | Plan recurring workouts, run a manual timer or log a past session. Browse by date, add notes and perceived effort, and compare sessions. |

Each sport has editable intensity boundaries. Workout details show saved targets, time in zones, annotations and valid HR coverage. Energy expenditure and default zone boundaries are estimates. The app is a training log and has no medical validation.

**History → Export** produces a pasteable training report or a JSON file of finished workouts, HR and RR. Both exclude ECG waveforms. A saved ECG can be exported separately from its workout. Files stay on the phone until you save or share them.

## Inside the Android app

A Kotlin adapter talks to the Polar BLE SDK. A Java foreground service journals live sessions and sensor events in SQLite. The Android activity hosts a bundled HTML/CSS/JavaScript interface in a WebView with local JavaScript bridges. The planner uses WebView local storage; raw ECG samples go into separate app-private files. The app opens and records offline. [Android source](app/src/main/java/fi/karpaasi/app) and [Bundled interface](app/src/main/assets)

- **Keep the original workout reproducible.** Each recording stores its zone settings. Reclassifying it adds a separate result, so later edits to a profile leave the original distribution available. [Zone projection and reclassification](app/src/main/java/fi/karpaasi/app/HistoryZones.java)
- **Make gaps visible.** The chart reads the journal in pages. Statistics use intervals with valid measurements and report missing time. The synthetic viewer feeds the same chart a deliberate interruption. [Journal reader](app/src/main/java/fi/karpaasi/app/HeartRateSeries.java) and [Chart model](app/src/main/assets/heart-model.js)
- **Make strap transfers retryable.** The memory workflow persists the association with the exercise, verifies the imported sample count and digest, and only then clears the matching sensor copy. [Import workflow](app/src/main/java/fi/karpaasi/app/H10MemoryWorkflow.kt)

## Build and run

Install JDK 21 and the Android SDK with Platform 35, Build Tools 35.0.0 and platform-tools. Set `JAVA_HOME` and `ANDROID_HOME`, and put the SDK's platform-tools directory on `PATH`. Start an Android 13+ emulator or attach an Android 13+ device with USB debugging enabled. The first Gradle build downloads the pinned dependencies, including the Polar SDK from JitPack.

```sh
git clone https://github.com/savonian/karpaasi-showcase.git
cd karpaasi-showcase
./gradlew :app:installDebug
adb shell am start -n fi.karpaasi.showcase/fi.karpaasi.app.MainActivity
```

On Windows use `.\gradlew.bat` in place of `./gradlew`. The showcase has its own Android package and can be installed alongside the personal edition. A locally debug-signed build and the downloadable release use different signing identities. Use separate emulator instances to keep both distributions' local data.

## Checks and limitations

```sh
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleRelease
node --test tests/*.test.cjs
```

The Android suite uses synthetic callbacks and SQLite to exercise pause, disconnect, recovery, persistence, memory import and export. The Node suite covers the planner, zones, report generation and chart model. Mobile Chromium tests exercise the packaged interface and verify the synthetic session stays isolated. The workflow includes the browser installation and the commands used in CI. [Android workflow](.github/workflows/android.yml) and [Tests](tests)

This is a runnable public edition of my personal app. I defined the training workflows, hardware requirements and export format and used AI coding assistance for implementation, tests and documentation. The original repository retains my private configuration and release history. This edition starts with a blank athlete profile and calendar. Calendar dates use Helsinki time. The emulator can exercise the UI and offline flows; physical H10 pairing, radio reconnect, ECG acquisition and a phone-free transfer require a strap.

Bundled fonts and the Polar SDK retain their original notices. [Font notices](app/src/main/assets/type) and [Polar SDK notice](app/src/main/assets/licenses/Polar_SDK_License.txt)
