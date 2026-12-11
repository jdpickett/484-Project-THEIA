# THEIA — Indoor Navigation Prototype

Cpt S 484 Phase II · Pancake Patrollers

THEIA guides blind and low-vision students through campus buildings with spoken step-by-step directions, obstacle alerts, fall and lost detection, an emergency contact, caretaker-assisted setup and class reminders. This prototype runs all four updated AS-IS/TO-BE scenarios and the top-priority indoor-navigation sub-scenarios:

| Scenario | What it shows |
| --- | --- |
| 1 · Stevie: indoor navigation | "Take me to Room 205": beacons, "Walk ahead 9 steps, then turn left", elevator and call button, barometer floor check, wrong-turn recalculation, approaching and arrival |
| 2 · Calvin: obstacles and falls | Chair detected about 9 steps ahead (STOP, tone, vibration, reroute), then a fall with a countdown and an emergency call with building, floor and nearest room. "I'm okay" cancels. |
| 3 · Rosa: caretaker initial setup | Notice read aloud, voice choice on location sharing, voice caretaker invite, the caretaker's own phone (Caretaker app tab), permission, every setting read back for keep / change / remove, later schedule and contact updates, location shown to the caretaker only in an emergency |
| 4 · Emily: class schedule and alternate routes | Suggestion about 20 minutes before class, accessible / fastest / quiet routes, cross-building trip, reroute around a blocked hallway, suggestions on and off |

You can run it three ways:

| Way | What you see | Command |
| --- | --- | --- |
| Browser (fastest) | Desktop page: a simulated phone on the left, the simulation console on the right | `npm start` |
| Android Emulator | THEIA installed as a real app on a virtual phone | `npm run android` |
| iOS Simulator (Mac only) | THEIA installed as a real app on a virtual iPhone | `npm run ios` |

---

## 1. Open in VS Code

1. Install **Node.js 22 LTS or newer** from https://nodejs.org and **VS Code**.
2. Unzip the project, then in VS Code choose **File → Open Folder…** and select `theia-prototype`.
3. Accept the recommended extensions if prompted (Live Server, ESLint and Prettier are all optional).
4. Open a terminal (**Terminal → New Terminal**) and run:

   ```bash
   npm install
   ```

## 2. Run in the browser (simulated phone screen)

```bash
npm start
```

Open http://localhost:5173. Or press **F5** and pick **Run THEIA in Chrome**, which starts the server and opens Chrome with the debugger attached, so breakpoints in `js/app.js` work.

- The left side is a phone frame showing the app exactly as in our mockup.
- For a full-screen phone view in the browser, open Chrome DevTools (F12), click the device toolbar icon (Ctrl+Shift+M or Cmd+Shift+M) and pick a phone such as Pixel 7 or iPhone 14. The page switches to the full-screen phone layout. Tap the **Demo console** tab on the right edge to open the simulator controls.
- Hold to talk uses the browser's speech recognition (Chrome or Edge, works on localhost). In other browsers a typed box appears.

## 3. Run in the Android Emulator (native app)

**One-time setup**

1. Install **Android Studio**: https://developer.android.com/studio
2. In Android Studio open **More Actions → Virtual Device Manager → Create device**. Pick **Pixel 7** (or similar) and a system image that has the **Google Play** icon. Play images include Google's speech recognition and text-to-speech, which THEIA needs.
3. In the VS Code terminal, run once:

   ```bash
   npm run android:setup
   ```

   This copies the web app into `www/`, creates the `android/` project, and adds the microphone and vibration permissions.

**Every time you want to run it**

```bash
npm run android
```

Android Studio opens the project. Wait for Gradle sync to finish (the first time takes a few minutes), pick your emulator at the top, and press the green **Run ▶** button. THEIA launches full screen on the virtual phone.

Or, with the emulator already running, `npm run android:run` builds and installs it without opening Android Studio.

**Emulator tips for the demo**

- **Voice input:** open the emulator's **⋯ (Extended controls) → Microphone** and turn on **Virtual microphone uses host audio input**. The first time you hold Hold to talk, Android asks for microphone permission; tap Allow.
- **Fall detection:** tap the **Demo console** tab → **Simulate a fall**. Or, after **Enable phone motion sensors**, use **Extended controls → Virtual sensors → Accelerometer** and move the phone sharply.
- **Sound:** spoken directions use the emulator's text-to-speech. Turn the emulator volume up with its side buttons.
- **Vibration:** the emulator can't vibrate, so the phone frame shakes on screen and the log shows each vibration. On a real Android phone it vibrates.
- **Real phone:** enable Developer options and USB debugging, plug the phone in, and pick it instead of the emulator in Android Studio.

## 4. Run in the iOS Simulator (Mac only)

1. Install **Xcode** from the Mac App Store, then run `xcode-select --install` once.
2. Run once: `npm run ios:setup`
3. Every time: `npm run ios`. Xcode opens; pick an iPhone simulator and press **Run ▶**.

Speech recognition doesn't work in the iOS Simulator (Apple limitation), so THEIA falls back to the typed box there. It works on a real iPhone.

## 5. After changing code

Edit files in `index.html`, `css/` and `js/`, then:

- **Browser:** refresh the page.
- **Android/iOS:** run `npm run android` (or `npm run ios`) again. This copies your changes into the native project.

## 6. Other commands

```bash
npm test          # unit tests for the routing engine (planner, instructions, parser, lost detection)
npm run build     # one self-contained file: dist/THEIA_Prototype.html (for submission or GitHub Pages)
```

In VS Code you can also use **Terminal → Run Task…** (Start THEIA server, Run engine tests, Build single-file HTML), and **Run and Debug → Debug engine tests**.

---

## Project structure

```
theia-prototype/
├── index.html               App shell: the phone screen + simulation console + in-app docs
├── css/style.css            Black-and-white mockup styling; full-screen layout on phones
├── js/engine.js             Pure logic (no DOM), unit-tested in Node:
│                              building model (Sloan Hall 2 floors, Dana Hall 3 floors),
│                              turn-aware Dijkstra route planner, route options
│                              (accessible / fastest / quiet), hallway closures,
│                              spoken-instruction generation, live guidance,
│                              "where am I" / "around me", destination search,
│                              voice-command and contact (name + phone) parser,
│                              lost detector, sensor models
├── js/app.js                The app: 9 mockup screens + setup screens, voice in/out,
│                              guidance loop, obstacle / fall / lost / heat safety logic,
│                              caretaker invite, permission and read-back, the caretaker's
│                              phone (console tab), map, sensors panel, event log, scenario runner,
│                              native bridge (Capacitor plugins on Android/iOS)
├── test/engine.test.js      Engine unit tests (npm test)
├── server.js                Zero-dependency local web server (npm start)
├── capacitor.config.json    Native app settings (app id, name, web folder)
├── tools/
│   ├── build-www.js         Copies the web app into www/ for Capacitor
│   ├── patch-native.js      Adds microphone / speech / vibration permissions
│   └── build-single-file.js Bundles everything into dist/THEIA_Prototype.html
└── .vscode/                 Launch configs (F5), tasks, recommended extensions
```

`android/`, `ios/`, `www/`, `dist/` and `node_modules/` are generated. Don't edit them by hand, and don't commit them.

## Where things live

| To change… | Edit |
| --- | --- |
| Rooms, buildings, floors, landmarks | `FLOORPLANS`, `SLOTS`, `LANDMARK_SLOTS` in `js/engine.js` |
| Wording of spoken directions | `instructions()` and `transitionText()` in `js/engine.js` |
| Voice commands | `parseCommand()` in `js/engine.js`, handled in `handleCommand()` in `js/app.js` |
| Lost-detection rules | `LostDetector` in `js/engine.js` |
| Route option labels, crowded hallways | `routeOptions()` and `crowd` in `js/engine.js` |
| Caretaker flow (invite, permission, read-back, later updates) | "caretaker" section and `renderCaretaker()` in `js/app.js` |
| Screens | `SCREENS` in `js/app.js` |
| Demo scenarios | `SCENARIOS` in `js/app.js` |
| Demo class schedule, demo and fresh-install profiles | `DEMO_SCHEDULE`, `DEFAULTS` and `FRESH` at the top of `js/app.js` |
| When class suggestions fire | `SUGGEST_BEFORE_MIN` (20 minutes) in `js/app.js` |

## How the native app differs from the browser

When THEIA runs as an app (Android or iOS), `js/app.js` detects Capacitor and uses native plugins instead of browser APIs:

| Feature | Browser | Native app |
| --- | --- | --- |
| Spoken directions | Web Speech API (`speechSynthesis`) | `@capacitor-community/text-to-speech` |
| Hold to talk | Web Speech API (`SpeechRecognition`) | `@capacitor-community/speech-recognition` |
| Vibration | `navigator.vibrate` | `@capacitor/haptics` |
| Step counting / fall detection | `devicemotion` | `devicemotion` (same) |

If a native plugin isn't available, the app falls back to the browser API, then to the typed box, so it never gets stuck.

## Assumptions and simulated parts

The building, BLE positioning, camera object recognition and sign reading, ultrasonic range, barometer, temperature, GPS, hallway-closure alerts, the caretaker's phone, and emergency calls and texts are **simulated** in the console. The Sensors tab labels every sensor as DEVICE or SIMULATED. The full assumption list (A1–A14) and the scenario-by-scenario assessment are in the app's **Docs & assumptions** tab and in the User Manual doc.

Scenarios load a demo profile each time they run (Rosa's loads a fresh install), which replaces the settings stored in the browser. Use **Controls → App data** to switch between a fresh install and the demo profile by hand.

THEIA is a student prototype, not a medical device, and sends no real calls, texts or data.
