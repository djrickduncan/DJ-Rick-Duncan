// Builds www/ from the website's bpm.html, so the site and the app share one
// copy of the code. Only the website header, footer and nav are left out.
const fs = require("fs");
const path = require("path");
const app = path.join(__dirname, "..");
const site = path.join(app, "..");
const out = path.join(app, "www");

const files = ["css/style.css", "css/bpm.css", "js/bpm-engine.js", "js/bpm-worklet.js", "js/bpm.js"];
fs.rmSync(out, { recursive: true, force: true });
for (const file of files) {
  fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
  fs.copyFileSync(path.join(site, file), path.join(out, file));
}
fs.copyFileSync(path.join(app, "node_modules/@capacitor/core/dist/capacitor.js"), path.join(out, "capacitor.js"));

const page = fs.readFileSync(path.join(site, "bpm.html"), "utf8");
const main = page.match(/<main id="main"[\s\S]*?<\/main>/);
if (!main) throw new Error("bpm.html has no <main> to copy");
fs.writeFileSync(path.join(out, "index.html"), `<!DOCTYPE html>
<html lang="en-GB">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>Vinyl BPM</title>
  <meta name="theme-color" content="#0a0a0b" />
  <link rel="stylesheet" href="css/style.css" />
  <link rel="stylesheet" href="css/bpm.css" />
</head>
<body class="is-app">
  ${main[0]}
  <script src="capacitor.js"></script>
  <script src="js/bpm-engine.js"></script>
  <script src="js/bpm.js"></script>
</body>
</html>
`);
console.log("Built www/ from ../bpm.html");
