// Bundles index.html + css + js into one self-contained file: dist/THEIA_Prototype.html
// Usage: npm run build
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

let html = read('index.html');
html = html.replace('<link rel="stylesheet" href="css/style.css">', () => `<style>\n${read('css/style.css')}\n</style>`);
html = html.replace('<script src="js/engine.js"></script>', () => `<script>\n${read('js/engine.js')}\n</script>`);
html = html.replace('<script src="js/app.js"></script>', () => `<script>\n${read('js/app.js')}\n</script>`);

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'THEIA_Prototype.html'), html);
console.log(`Built dist/THEIA_Prototype.html (${(html.length / 1024).toFixed(0)} KB)`);
