// Passt das von Capacitor erzeugte Android-Projekt an (läuft im Build nach "npx cap add android"):
// eigener Server-Baustein, App-Symbol, Startbild, Berechtigungen, Versionsnummer, Signatur.
const fs = require("fs"), path = require("path");
const A = path.join(__dirname, "android"), APP = path.join(A, "app");
const rd = (f) => fs.readFileSync(f, "utf8"), wr = (f, s) => fs.writeFileSync(f, s);
function edit(f, from, to) {
  const s = rd(f);
  if (!s.includes(from)) throw new Error("Nicht gefunden in " + f + ": " + from);
  wr(f, s.replace(from, to));
}
// 1) Java-Dateien
const JAVA = path.join(APP, "src/main/java/de/quizparty/app");
for (const f of ["MainActivity.java", "LocalServerPlugin.java"]) fs.copyFileSync(path.join(__dirname, f), path.join(JAVA, f));
// 2) Symbol und Startbild (altes Capacitor-Startbild entfernen)
const RES = path.join(APP, "src/main/res");
for (const d of fs.readdirSync(RES)) { const f = path.join(RES, d, "splash.png"); if (fs.existsSync(f)) fs.unlinkSync(f); }
const put = (rel, txt) => { const f = path.join(RES, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); wr(f, txt); };
for (const f of ["qp_icon.png", "qp_splash.png"]) { fs.mkdirSync(path.join(RES, "drawable-nodpi"), { recursive: true }); fs.copyFileSync(path.join(__dirname, f), path.join(RES, "drawable-nodpi", f)); }
const ICON = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/qp_icon"/>
    <foreground android:drawable="@android:color/transparent"/>
</adaptive-icon>
`;
put("mipmap-anydpi-v26/ic_launcher.xml", ICON);
put("mipmap-anydpi-v26/ic_launcher_round.xml", ICON);
put("drawable/splash.xml", `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="@color/qp_bg"/>
    <item android:width="144dp" android:height="144dp" android:gravity="center" android:drawable="@drawable/qp_splash"/>
</layer-list>
`);
put("values/qp_colors.xml", `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="qp_bg">#1D2027</color>
</resources>
`);
// 3) Gradle: Ziel-Android, Server-Bibliothek, Version, Signatur
edit(path.join(A, "variables.gradle"), /targetSdkVersion = \d+/.exec(rd(path.join(A, "variables.gradle")))[0], "targetSdkVersion = 36");
const run = Number(process.env.GITHUB_RUN_NUMBER || 1);
const G = path.join(APP, "build.gradle");
edit(G, "        minSdkVersion rootProject.ext.minSdkVersion\n", "        minSdkVersion rootProject.ext.minSdkVersion\n        targetSdkVersion rootProject.ext.targetSdkVersion\n");
edit(G, /versionCode \d+/.exec(rd(G))[0], "versionCode " + run);
edit(G, /versionName "[^"]*"/.exec(rd(G))[0], `versionName "1.0.${run}"`);
edit(G, "    implementation project(':capacitor-android')\n", `    implementation project(':capacitor-android')
    implementation "org.nanohttpd:nanohttpd:2.3.1"
    implementation "org.nanohttpd:nanohttpd-websocket:2.3.1"
`);
edit(G, "minifyEnabled true", "minifyEnabled false");
wr(G, rd(G) + `
// Feste Signatur (aus GitHub-Secrets), damit sich die App später einfach aktualisieren lässt
if (System.getenv("QP_KEYSTORE")) {
    android.signingConfigs {
        qp {
            storeFile file(System.getenv("QP_KEYSTORE"))
            storePassword System.getenv("QP_KEYSTORE_PASS")
            keyAlias System.getenv("QP_KEY_ALIAS") ?: "quizparty"
            keyPassword System.getenv("QP_KEYSTORE_PASS")
        }
    }
    android.buildTypes.release.signingConfig = android.signingConfigs.qp
}
`);
// 4) Berechtigungen
edit(path.join(APP, "src/main/AndroidManifest.xml"), '<uses-permission android:name="android.permission.INTERNET" />', `<uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />`);
// 5) Startbild-Hintergrund auch für Android 12+
const ST = path.join(RES, "values/styles.xml");
edit(ST, '<item name="android:background">@drawable/splash</item>', '<item name="android:background">@drawable/splash</item>\n        <item name="windowSplashScreenBackground">@color/qp_bg</item>');
// 6) Helles App-Design für Android-eigene Fenster (z. B. Auswahllisten): sonst kann helle Schrift auf hellem Grund landen
{ const st = rd(ST); if (st.includes("Theme.AppCompat.DayNight.NoActionBar")) wr(ST, st.split("Theme.AppCompat.DayNight.NoActionBar").join("Theme.AppCompat.Light.NoActionBar")); }
console.log("Android-Projekt angepasst, Version 1.0." + run);
