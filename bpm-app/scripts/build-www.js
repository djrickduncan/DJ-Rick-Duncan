// Builds www/ from the website's bpm.html, so the site and the app share one
// copy of the code. The app only adds the Capacitor script.
const fs = require("fs");
const path = require("path");
const app = path.join(__dirname, "..");
const site = path.join(app, "..");
const out = path.join(app, "www");

const files = ["css/bpm.css", "js/bpm-engine.js", "js/bpm-worklet.js", "js/bpm.js", "favicon.svg", "images/justdj-logo-white.png"]
  .concat(fs.readdirSync(path.join(site, "fonts")).map((name) => "fonts/" + name));
fs.rmSync(out, { recursive: true, force: true });
for (const file of files) {
  fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
  fs.copyFileSync(path.join(site, file), path.join(out, file));
}
fs.copyFileSync(path.join(app, "node_modules/@capacitor/core/dist/capacitor.js"), path.join(out, "capacitor.js"));

const marker = '<script src="js/bpm-engine.js" defer></script>';
const page = fs.readFileSync(path.join(site, "bpm.html"), "utf8");
if (!page.includes(marker)) throw new Error("bpm.html no longer has the script tag this looks for");
fs.writeFileSync(path.join(out, "index.html"), page.replace(marker, '<script src="capacitor.js"></script>\n  ' + marker));
console.log("Built www/ from ../bpm.html");
