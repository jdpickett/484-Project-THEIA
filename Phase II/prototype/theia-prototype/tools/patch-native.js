// Adds the permissions THEIA needs to the generated native projects. Safe to run more than once.
// Usage: npm run patch:native   (run automatically by npm run android / npm run ios)
//  - Android: microphone (speech recognition), vibration, and the speech-recognition service query (Android 11+)
//  - iOS: microphone, speech recognition and motion usage descriptions
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

const manifest = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifest)) {
  let xml = fs.readFileSync(manifest, 'utf8');
  const perms = ['android.permission.RECORD_AUDIO', 'android.permission.VIBRATE', 'android.permission.INTERNET'];
  for (const p of perms) {
    if (!xml.includes(`"${p}"`)) xml = xml.replace('</manifest>', `    <uses-permission android:name="${p}" />\n</manifest>`);
  }
  if (!xml.includes('android.speech.RecognitionService')) {
    xml = xml.replace('</manifest>', '    <queries>\n        <intent>\n            <action android:name="android.speech.RecognitionService" />\n        </intent>\n        <intent>\n            <action android:name="android.intent.action.TTS_SERVICE" />\n        </intent>\n    </queries>\n</manifest>');
  }
  fs.writeFileSync(manifest, xml);
  console.log('Android: permissions added to AndroidManifest.xml');
} else console.log('Android project not found (run "npx cap add android" first) — skipped');

const plist = path.join(root, 'ios', 'App', 'App', 'Info.plist');
if (fs.existsSync(plist)) {
  let xml = fs.readFileSync(plist, 'utf8');
  const keys = {
    NSMicrophoneUsageDescription: 'THEIA listens when you hold the Hold to talk button so you can give voice commands.',
    NSSpeechRecognitionUsageDescription: 'THEIA turns your voice commands into text, for example "Take me to room 201".',
    NSMotionUsageDescription: 'THEIA uses motion sensors to count steps and detect falls.',
  };
  for (const [k, v] of Object.entries(keys)) {
    if (!xml.includes(`<key>${k}</key>`)) xml = xml.replace(/<dict>/, `<dict>\n\t<key>${k}</key>\n\t<string>${v}</string>`);
  }
  fs.writeFileSync(plist, xml);
  console.log('iOS: usage descriptions added to Info.plist');
} else console.log('iOS project not found (run "npx cap add ios" on a Mac first) — skipped');
