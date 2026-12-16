// Kopiert die Web-App (Hauptordner) nach app/www und legt die Sprach-Bibliotheken dazu,
// damit die Vorlese-Stimmen in der Android-App auch ohne Internet funktionieren.
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, ".."), WWW = path.join(__dirname, "www");
fs.rmSync(WWW, { recursive: true, force: true });
fs.mkdirSync(WWW, { recursive: true });
const SKIP = new Set(["sw.js", "package.json", "package-lock.json"]);
for (const f of fs.readdirSync(ROOT)) {
  const src = path.join(ROOT, f);
  if (!fs.statSync(src).isFile() || SKIP.has(f)) continue;
  if (!/\.(html|js|css|json|mp3|png|svg|ico|webmanifest)$/i.test(f)) continue;
  fs.copyFileSync(src, path.join(WWW, f));
}
const lib = (from, to, files) => {
  fs.mkdirSync(path.join(WWW, to), { recursive: true });
  for (const f of files) fs.copyFileSync(path.join(__dirname, "node_modules", from, f), path.join(WWW, to, f));
};
lib("onnxruntime-web/dist", "lib/ort", ["ort.wasm.min.js", "ort-wasm-simd.wasm", "ort-wasm.wasm"]);
lib("@diffusionstudio/piper-wasm/build", "lib/piper", ["piper_phonemize.js", "piper_phonemize.wasm", "piper_phonemize.data"]);
console.log("www bereit:", fs.readdirSync(WWW).join(" "));
