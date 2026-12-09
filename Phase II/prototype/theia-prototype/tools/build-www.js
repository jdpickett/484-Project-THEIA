// Copies the web app (index.html, css/, js/) into www/, the folder Capacitor packages into the native app.
// Usage: npm run build:web   (run automatically by npm run android / npm run ios)
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const www = path.join(root, 'www');

fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(www, { recursive: true });
for (const item of ['index.html', 'css', 'js']) {
  fs.cpSync(path.join(root, item), path.join(www, item), { recursive: true });
}
console.log('Copied index.html, css/ and js/ into www/');
