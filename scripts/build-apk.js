#!/usr/bin/env node

/**
 * SplitYourTrip Automated Android APK Builder
 * 
 * 1. Automatically updates and synchronizes version across all configs before building.
 * 2. Patches Expo SDK 36 nullability in PermissionsService.
 * 3. Cleans stale serialized app.config caches so the latest version is embedded.
 * 4. Resolves JDK 17 & Android SDK paths automatically.
 * 5. Runs Gradle assembleRelease.
 * 6. Copies release APKs to ~/Desktop/apks/splitYourTrip/ (per Rule 8).
 * 
 * Usage:
 *   node scripts/build-apk.js             # Builds with version from app.json
 *   node scripts/build-apk.js --bump      # Auto-increments patch version (e.g. 1.0.80 -> 1.0.81) and builds
 *   node scripts/build-apk.js 1.0.81 81   # Updates to explicit version & build number and builds
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const os = require('os');

const ROOT_DIR = path.resolve(__dirname, '..');
const APK_DEST_DIR = path.join(os.homedir(), 'Desktop', 'apks', 'splitYourTrip');

console.log('='.repeat(65));
console.log(' SplitYourTrip — Production APK Build Pipeline ');
console.log('='.repeat(65));

// --- 1. Update and Synchronize Version ---
console.log('\n[1/5] Updating and synchronizing app version...');
const syncArgs = [path.join(ROOT_DIR, 'scripts', 'sync-version.js'), ...process.argv.slice(2)];
const syncRes = spawnSync(process.execPath, syncArgs, { stdio: 'inherit', cwd: ROOT_DIR });

if (syncRes.status !== 0) {
  console.error('\n[-] Version synchronization failed. Aborting build.');
  process.exit(1);
}

// Read the updated version from app.json
const appJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'app.json'), 'utf8'));
const finalVersion = appJson.expo?.version || '1.0.80';
const finalBuildCode = appJson.expo?.android?.versionCode || 80;
console.log(`[+] Version confirmed for this build: v${finalVersion} (code ${finalBuildCode})`);

// --- 2. Patch Expo SDK 36 ---
console.log('\n[2/5] Verifying Expo SDK 36 patches...');
const patchScript = path.join(ROOT_DIR, 'scripts', 'patch-expo-sdk36.js');
if (fs.existsSync(patchScript)) {
  const patchRes = spawnSync(process.execPath, [patchScript], { stdio: 'inherit', cwd: ROOT_DIR });
  if (patchRes.status !== 0) {
    console.warn('[!] Warning: patch-expo-sdk36 returned non-zero code, continuing...');
  }
}

// --- 3. Clean Stale Asset Caches ---
console.log('\n[3/5] Cleaning stale intermediate asset caches...');
const staleDirs = [
  path.join(ROOT_DIR, 'android', 'app', 'build', 'intermediates', 'assets', 'release'),
  path.join(ROOT_DIR, 'android', 'app', 'build', 'generated', 'assets', 'createBundleReleaseJsAndAssets'),
];
for (const dir of staleDirs) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`  ✓ Cleaned: ${path.relative(ROOT_DIR, dir)}`);
  }
}

// --- 4. Prepare Environment & Run Gradle ---
console.log('\n[4/5] Compiling and packaging release APK with Gradle...');

// Resolve JAVA_HOME
const candidateJdks = [
  '/usr/local/Cellar/openjdk@17/17.0.20/libexec/openjdk.jdk/Contents/Home',
  '/usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home',
  path.join(os.homedir(), 'openjdk-17', 'Contents', 'Home'),
  process.env.JAVA_HOME
].filter(p => p && fs.existsSync(p));

const javaHome = candidateJdks[0] || process.env.JAVA_HOME;

// Resolve ANDROID_HOME
const candidateAndroidSdk = [
  path.join(os.homedir(), 'android-sdk'),
  path.join(os.homedir(), 'Library', 'Android', 'sdk'),
  process.env.ANDROID_HOME
].filter(p => p && fs.existsSync(p));

const androidHome = candidateAndroidSdk[0] || process.env.ANDROID_HOME;

const customEnv = {
  ...process.env,
  JAVA_HOME: javaHome,
  ANDROID_HOME: androidHome,
  PATH: `${javaHome ? path.join(javaHome, 'bin') + ':' : ''}${process.env.PATH || ''}`
};

console.log(`  - JAVA_HOME: ${javaHome || 'default'}`);
console.log(`  - ANDROID_HOME: ${androidHome || 'default'}`);

const gradlewPath = path.join(ROOT_DIR, 'android', 'gradlew');
const gradleRes = spawnSync('./gradlew', ['assembleRelease', '--no-daemon'], {
  cwd: path.join(ROOT_DIR, 'android'),
  stdio: 'inherit',
  env: customEnv
});

if (gradleRes.status !== 0) {
  console.error('\n[-] Gradle build failed. Check output above for details.');
  process.exit(2);
}

// --- 5. Copy Artifacts (Rule 8) ---
console.log('\n[5/5] Deploying build artifacts to Desktop (Rule 8)...');
const sourceApk = path.join(ROOT_DIR, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');

if (!fs.existsSync(sourceApk)) {
  console.error(`[-] Built APK not found at: ${sourceApk}`);
  process.exit(3);
}

fs.mkdirSync(APK_DEST_DIR, { recursive: true });

const versionedApkName = `SplitYourTrip-v${finalVersion}.apk`;
const destVersionedApk = path.join(APK_DEST_DIR, versionedApkName);
const destStandardApk = path.join(APK_DEST_DIR, 'app-release.apk');

fs.copyFileSync(sourceApk, destVersionedApk);
fs.copyFileSync(sourceApk, destStandardApk);

const stats = fs.statSync(destVersionedApk);
const sizeMb = (stats.size / (1024 * 1024)).toFixed(1);

console.log('='.repeat(65));
console.log(`[+] SUCCESS! Release APK v${finalVersion} (code ${finalBuildCode}) built!`);
console.log(`    - Versioned: ${destVersionedApk} (${sizeMb} MB)`);
console.log(`    - Standard:  ${destStandardApk}`);
console.log('='.repeat(65));
console.log('To deploy directly to your Poco device, run:');
console.log('  python3 scripts/deploy-poco.py\n');
