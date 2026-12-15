// Tweaks the Android project that `npx cap add android` generated:
//   * version number and version code
//   * Health Connect: Android 8.0+, optional read-only activity data
//   * the vibrate permission (the rest timer buzzes)
//   * updates from inside the app: the permission to hand a downloaded update to Android's installer
//   * TickFit's launcher icon (normal, round and adaptive) and a dark launch screen
//   * the six home screen widgets: their Java code and resources from android-app/native (plus their Bento
//     look, made by bento.mjs), the manifest
//     entries, and the TickFitWidget plugin that lets the app send them fresh numbers
//
//   VERSION_NAME=1.0.0 VERSION_CODE=1 node scripts/customize.mjs
//
// Every edit checks that the text it wants to change is really there, so if a newer Capacitor changes its template
// the build fails loudly instead of quietly shipping an unconfigured app.

import { readFileSync, writeFileSync, rmSync, mkdirSync, readdirSync, statSync, cpSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { bentoFiles } from './bento.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const res = resolve(here, '..', 'android', 'app', 'src', 'main', 'res');
const gradle = resolve(here, '..', 'android', 'app', 'build.gradle');
const manifest = resolve(here, '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');

const versionName = process.env.VERSION_NAME || '1.0.0';
const versionCode = parseInt(process.env.VERSION_CODE || '1', 10);
if (!/^[0-9A-Za-z.+-]{1,40}$/.test(versionName) || !(versionCode >= 1 && versionCode < 2100000000)) throw new Error('Odd VERSION_NAME or VERSION_CODE');

/** Replace text in a file and insist that the thing we are looking for was really there. */
function edit(file, from, to, label) {
  const text = readFileSync(file, 'utf8');
  const found = typeof from === 'string' ? text.includes(from) : from.test(text);
  if (!found) throw new Error(`Could not ${label} in ${file} (the Capacitor template may have changed)`);
  writeFileSync(file, text.replace(from, to));
}

// ----- version
edit(gradle, /versionCode\s+\d+/, `versionCode ${versionCode}`, 'set versionCode');
edit(gradle, /versionName\s+"[^"]*"/, `versionName "${versionName}"`, 'set versionName');

// ----- permissions
edit(manifest, '<uses-permission android:name="android.permission.INTERNET" />', '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.VIBRATE" />\n    <!-- the daily automatic backup into Documents/TickFit: only Android 10 and older need these -->\n    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="29" />\n    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="29" />\n    <!-- the rest timer alert has to fire on the second, also with the screen off (granted by itself on Android 13+) -->\n    <uses-permission android:name="android.permission.USE_EXACT_ALARM" />\n    <!-- the progress photo camera inside the app (only used while you take a photo) -->\n    <uses-permission android:name="android.permission.CAMERA" />\n    <!-- updating from inside the app: Android still shows its own install screen and asks once to allow it -->\n    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n    <uses-feature android:name="android.hardware.camera" android:required="false" />', 'add the vibrate permission');

// ----- read-only Health Connect (the Health plugin, see js/steps.js)
// Health Connect needs Android 8.0 or newer, so the app does too.
edit(resolve(here, '..', 'android', 'variables.gradle'), /minSdkVersion\s*=\s*\d+/, 'minSdkVersion = 26', 'set minSdkVersion 26 for Health Connect');
// Explicit allowlist. Strip all other plugin permissions, including all writes.
const healthReads = 'STEPS EXERCISE ACTIVE_CALORIES_BURNED TOTAL_CALORIES_BURNED HEART_RATE DISTANCE SLEEP WEIGHT BODY_FAT HEALTH_DATA_IN_BACKGROUND'.split(' ').map(name => 'android.permission.health.READ_' + name);
edit(resolve(here, '..', 'android', 'build.gradle'), '    dependencies {', `    dependencies {
        classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.21'`, 'add Kotlin');
edit(gradle, "apply plugin: 'com.android.application'", `apply plugin: 'com.android.application'
apply plugin: 'org.jetbrains.kotlin.android'
android { kotlinOptions { jvmTarget = '21' } }
dependencies {
    implementation 'androidx.health.connect:connect-client:1.1.0'
    implementation 'androidx.work:work-runtime-ktx:2.10.2'
    implementation 'org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0'
}`, 'enable Health Connect worker');
const healthManifest = resolve(here, '..', 'node_modules', '@capgo', 'capacitor-health', 'android', 'src', 'main', 'AndroidManifest.xml');
if (!existsSync(healthManifest)) throw new Error('The Health plugin is missing (npm ci?)');
const unwanted = [...readFileSync(healthManifest, 'utf8').matchAll(/android\.permission\.health\.[A-Z0-9_]+/g)].map((m) => m[0]).filter((p, i, all) => !healthReads.includes(p) && all.indexOf(p) === i);
if (unwanted.length < 10) throw new Error('Unexpected Health plugin manifest');
edit(manifest, '<manifest xmlns:android="http://schemas.android.com/apk/res/android"', '<manifest xmlns:android="http://schemas.android.com/apk/res/android"\n    xmlns:tools="http://schemas.android.com/tools"', 'add the tools namespace');
edit(manifest, '<uses-permission android:name="android.permission.INTERNET" />', `<uses-permission android:name="android.permission.INTERNET" />\n${healthReads.map(p => `    <uses-permission android:name="${p}" />`).join('\n')}\n${unwanted.map((p) => `    <uses-permission android:name="${p}" tools:node="remove" />`).join('\n')}`, 'keep selected read permissions');
// Health Connect's "Privacy policy" link in its permission screen
edit(join(res, 'values', 'strings.xml'), '</resources>', '    <string name="health_connect_privacy_policy_url">https://github.com/PredatorWoah/TickFit/blob/main/PRIVACY.md</string>\n</resources>', 'add the privacy policy link for Health Connect');

// ----- the web view: no stretchy overscroll (it drags the tab bar around) and no scroll bars
const mainActivity = resolve(here, '..', 'android', 'app', 'src', 'main', 'java', 'io', 'github', 'predatorwoah', 'tickfit', 'MainActivity.java');
edit(
  mainActivity,
  'public class MainActivity extends BridgeActivity {}',
  `public class MainActivity extends BridgeActivity {
    private String pendingStrideJson = null;

    @Override
    protected void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(ActivitySync.class);
        registerPlugin(TickFitWidgetPlugin.class); // the home screen widgets' bridge (android-app/native)
        registerPlugin(TickFitUpdatePlugin.class); // updates from inside the app (android-app/native)
        registerPlugin(TickFitScreenPlugin.class); // keeps the screen on during the rest timer (android-app/native)
        super.onCreate(savedInstanceState);
        captureStrideIntent(getIntent());
    }

    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureStrideIntent(intent);
        deliverPendingStride();
    }

    private void captureStrideIntent(android.content.Intent intent) {
        if (intent == null) return;
        String payload = intent.getStringExtra("stride_json");
        if (payload != null && !payload.isEmpty()) {
            pendingStrideJson = payload;
            intent.removeExtra("stride_json");
        }
    }

    private void deliverPendingStride() {
        if (pendingStrideJson == null || getBridge() == null || getBridge().getWebView() == null) return;
        final String payload = pendingStrideJson;
        pendingStrideJson = null;
        final String quoted = org.json.JSONObject.quote(payload);
        final android.webkit.WebView web = getBridge().getWebView();
        web.post(() -> web.evaluateJavascript(
            "if(window.receiveStrideExport){window.receiveStrideExport(" + quoted + ");}else{window.__pendingStride=" + quoted + ";}",
            null
        ));
    }

    @Override
    public void onStart() {
        super.onStart();
        if (getBridge() != null && getBridge().getWebView() != null) {
            android.webkit.WebView web = getBridge().getWebView();
            web.setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);
            web.setVerticalScrollBarEnabled(false);
            web.setHorizontalScrollBarEnabled(false);
            deliverPendingStride();
        }
    }
}`,
  'turn off overscroll and scroll bars'
);

// ----- home screen widgets: copy the native code and resources in, then list each widget in the manifest
const native = resolve(here, '..', 'native');
const javaDir = dirname(mainActivity);
for (const f of readdirSync(join(native, 'java'))) {
  const target = join(javaDir, f);
  if (existsSync(target)) throw new Error(`${f} already exists in the generated project`);
  cpSync(join(native, 'java', f), target);
}
for (const folder of readdirSync(join(native, 'res'))) {
  for (const f of readdirSync(join(native, 'res', folder))) {
    const target = join(res, folder, f);
    if (existsSync(target)) throw new Error(`res/${folder}/${f} already exists in the generated project`);
    mkdirSync(join(res, folder), { recursive: true });
    cpSync(join(native, 'res', folder, f), target);
  }
}
// the Bento look's twin of every widget layout and drawable (see bento.mjs)
for (const { path, text } of bentoFiles(join(native, 'res'))) {
  const target = join(res, path);
  if (existsSync(target)) throw new Error(`res/${path} already exists in the generated project`);
  writeFileSync(target, text);
}
const WIDGETS = [
  ['Ring', 'ring'],
  ['Today', 'today'],
  ['NextUp', 'nextup'],
  ['Water', 'water'],
  ['Week', 'week'],
  ['Lifted', 'lifted'],
  // each again in the Bento look (their resources come from bento.mjs)
  ['RingBento', 'ring_bento'],
  ['TodayBento', 'today_bento'],
  ['NextUpBento', 'nextup_bento'],
  ['WaterBento', 'water_bento'],
  ['WeekBento', 'week_bento'],
  ['LiftedBento', 'lifted_bento'],
];
const receivers = WIDGETS.map(
  ([cls, key]) => `
        <receiver
            android:name=".TickFitWidgets$${cls}"
            android:exported="false"
            android:label="@string/tf_w_${key}">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/widget_${key}_info" />
        </receiver>`
).join('');
edit(manifest, /\n(\s*)<\/application>/, `${receivers}\n$1</application>`, 'add the home screen widgets to the manifest');

// ----- launcher icons: sizes in pixels for mdpi, hdpi, xhdpi, xxhdpi, xxxhdpi
const BG = '#0a0d12';
const DENSITIES = { mdpi: [48, 108], hdpi: [72, 162], xhdpi: [96, 216], xxhdpi: [144, 324], xxxhdpi: [192, 432] };
const iconSvg = readFileSync(join(repo, 'icons', 'icon.svg'));
const maskableSvg = readFileSync(join(repo, 'icons', 'icon-maskable.svg'));
const circle = (size) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`);

for (const [density, [legacy, adaptive]] of Object.entries(DENSITIES)) {
  const dir = join(res, `mipmap-${density}`);
  const square = await sharp(iconSvg, { density: 300 }).resize(legacy, legacy).png().toBuffer();
  writeFileSync(join(dir, 'ic_launcher.png'), square);
  writeFileSync(join(dir, 'ic_launcher_round.png'), await sharp(square).composite([{ input: circle(legacy), blend: 'dest-in' }]).png().toBuffer());
  // The adaptive foreground is the artwork that already leaves room for Android's mask (the maskable icon).
  writeFileSync(join(dir, 'ic_launcher_foreground.png'), await sharp(maskableSvg, { density: 300 }).resize(adaptive, adaptive).png().toBuffer());
}
edit(join(res, 'values', 'ic_launcher_background.xml'), /#[0-9A-Fa-f]{6}/, BG, 'set the icon background colour');

// ----- launch screen: plain dark instead of Capacitor's white default image
function removeSplashPngs(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) removeSplashPngs(p);
    else if (name === 'splash.png') rmSync(p);
  }
}
removeSplashPngs(res);
mkdirSync(join(res, 'drawable'), { recursive: true });
writeFileSync(join(res, 'drawable', 'splash.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">\n    <solid android:color="${BG}" />\n</shape>\n`);

console.log(`Customized the Android project: TickFit ${versionName} (code ${versionCode})`);
