// Validates the Discord component-embed JSON block inside index.html.
const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf8');
const m = html.match(/<script id="discord:component-embed" type="application\/json">([\s\S]*?)<\/script>/);
if (!m) { console.error('component-embed script block not found'); process.exit(1); }
let j;
try { j = JSON.parse(m[1]); } catch (e) { console.error('embed JSON is invalid: ' + e.message); process.exit(1); }
const size = Buffer.byteLength(m[1]);
if (size > 3000) { console.error('embed JSON is ' + size + ' bytes (max 3000)'); process.exit(1); }
if (!j.component || j.component.type !== 17) { console.error('embed must have a single Container (type 17) under "component"'); process.exit(1); }
console.log('embed OK (' + size + ' bytes)');

// JSON-LD and web manifest must parse
const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
if (!ld) { console.error('JSON-LD block not found'); process.exit(1); }
try { JSON.parse(ld[1]); } catch (e) { console.error('JSON-LD is invalid: ' + e.message); process.exit(1); }
try { JSON.parse(fs.readFileSync('site.webmanifest', 'utf8')); } catch (e) { console.error('site.webmanifest is invalid: ' + e.message); process.exit(1); }
for (const re of [/<link rel="canonical"/, /<meta name="description"/, /<h1>/]) if (!re.test(html)) { console.error('index.html is missing ' + re); process.exit(1); }
console.log('SEO metadata OK');
