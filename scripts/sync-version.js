#!/usr/bin/env node

/**
 * SplitYourTrip Version Synchronizer
 * 
 * Synchronizes the app version and build number across:
 * - app.json (Expo config)
 * - package.json (npm config)
 * - android/app/build.gradle (Android Gradle config)
 * - ios/SplitYourTrip/Info.plist (iOS main app bundle)
 * - ios/SplitYourTripWidgets/Info.plist (iOS widget extension)
 * - src/services/appUpdateService.ts (Runtime fallback constants)
 * - android/app/src/main/assets/app.config (Embedded Expo runtime config)
 * 
 * Usage:
 *   node scripts/sync-version.js [version] [buildCode]
 *   node scripts/sync-version.js --bump (auto-increments patch version and build code)
 *   node scripts/sync-version.js (syncs current app.json across all files)
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');

// Helper to bump semver patch (e.g. 1.0.80 -> 1.0.81)
function bumpPatchVersion(version) {
  const parts = version.replace(/^v/i, '').split('.').map(p => parseInt(p, 10) || 0);
  while (parts.length < 3) parts.push(0);
  parts[2] += 1;
  return parts.join('.');
}

// 1. Read current app.json
const appJsonPath = path.join(ROOT_DIR, 'app.json');
let appJson = {};
if (fs.existsSync(appJsonPath)) {
  try {
    appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  } catch (e) {
    console.error('[sync-version] Error parsing app.json:', e);
  }
}

let currentVersion = appJson.expo?.version || '1.0.80';
let currentBuildCode = appJson.expo?.android?.versionCode ||
  parseInt(appJson.expo?.ios?.buildNumber || '80', 10);

const isBumpFlag = process.argv.includes('--bump') || process.argv.includes('-b') || process.argv[2] === 'bump';

let targetVersion = isBumpFlag ? bumpPatchVersion(currentVersion) : process.argv[2];
let targetBuildCode = isBumpFlag ? (currentBuildCode + 1) : (process.argv[3] ? parseInt(process.argv[3], 10) : undefined);

if (!targetVersion || targetVersion === '--bump' || targetVersion === '-b') {
  targetVersion = currentVersion;
}

if (!targetBuildCode) {
  targetBuildCode = currentBuildCode;
}

// Ensure clean semver format (strip leading 'v' if present)
targetVersion = targetVersion.replace(/^v/i, '').trim();

console.log(`[sync-version] Synchronizing project to Version: v${targetVersion}, Build Code: ${targetBuildCode}...`);

// 2. Update app.json
if (appJson.expo) {
  appJson.expo.version = targetVersion;
  if (!appJson.expo.android) appJson.expo.android = {};
  appJson.expo.android.versionCode = targetBuildCode;

  if (!appJson.expo.ios) appJson.expo.ios = {};
  appJson.expo.ios.buildNumber = String(targetBuildCode);

  fs.writeFileSync(appJsonPath, JSON.stringify(appJson, null, 2) + '\n', 'utf8');
  console.log('  ✓ Updated app.json');
}

// 3. Update package.json
const pkgJsonPath = path.join(ROOT_DIR, 'package.json');
if (fs.existsSync(pkgJsonPath)) {
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    pkg.version = targetVersion;
    fs.writeFileSync(pkgJsonPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
    console.log('  ✓ Updated package.json');
  } catch (e) {
    console.warn('  ✗ Failed to update package.json:', e.message);
  }
}

// 4. Update android/app/build.gradle
const buildGradlePath = path.join(ROOT_DIR, 'android', 'app', 'build.gradle');
if (fs.existsSync(buildGradlePath)) {
  let gradleContent = fs.readFileSync(buildGradlePath, 'utf8');
  gradleContent = gradleContent.replace(
    /versionCode\s+[0-9]+/g,
    `versionCode ${targetBuildCode}`
  );
  gradleContent = gradleContent.replace(
    /versionName\s+["'][^"']+["']/g,
    `versionName "${targetVersion}"`
  );
  fs.writeFileSync(buildGradlePath, gradleContent, 'utf8');
  console.log('  ✓ Updated android/app/build.gradle');
}

// Helper to update Info.plist files
function updatePlist(plistPath, version, build) {
  if (!fs.existsSync(plistPath)) return;
  let content = fs.readFileSync(plistPath, 'utf8');

  // Replace CFBundleShortVersionString
  content = content.replace(
    /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/g,
    `$1${version}$2`
  );

  // Replace CFBundleVersion
  content = content.replace(
    /(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/g,
    `$1${build}$2`
  );

  fs.writeFileSync(plistPath, content, 'utf8');
  console.log(`  ✓ Updated ${path.relative(ROOT_DIR, plistPath)}`);
}

// 5. Update iOS Info.plists
updatePlist(path.join(ROOT_DIR, 'ios', 'SplitYourTrip', 'Info.plist'), targetVersion, targetBuildCode);
updatePlist(path.join(ROOT_DIR, 'ios', 'SplitYourTripWidgets', 'Info.plist'), targetVersion, targetBuildCode);

// 6. Update src/services/appUpdateService.ts default fallbacks
const appUpdateServicePath = path.join(ROOT_DIR, 'src', 'services', 'appUpdateService.ts');
if (fs.existsSync(appUpdateServicePath)) {
  let content = fs.readFileSync(appUpdateServicePath, 'utf8');
  content = content.replace(
    /Constants\.expoConfig\?\.version \|\|\s*'[^']+'/,
    `Constants.expoConfig?.version ||\n  '${targetVersion}'`
  );
  content = content.replace(
    /Constants\.expoConfig\?\.ios\?\.buildNumber \|\|\s*\d+/,
    `Constants.expoConfig?.ios?.buildNumber ||\n  ${targetBuildCode}`
  );
  fs.writeFileSync(appUpdateServicePath, content, 'utf8');
  console.log('  ✓ Updated src/services/appUpdateService.ts');
}

// 7. Clean and synchronize embedded app.config for Android builds
try {
  const staleIntermediateConfig = path.join(ROOT_DIR, 'android', 'app', 'build', 'intermediates', 'assets', 'release', 'app.config');
  if (fs.existsSync(staleIntermediateConfig)) {
    fs.unlinkSync(staleIntermediateConfig);
  }

  const generatedConstantsDir = path.join(ROOT_DIR, 'android', 'app', 'build', 'generated', 'assets', 'expo-constants');
  if (fs.existsSync(generatedConstantsDir)) {
    const generatedConfig = path.join(generatedConstantsDir, 'app.config');
    if (fs.existsSync(generatedConfig)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(generatedConfig, 'utf8'));
        parsed.version = targetVersion;
        if (parsed.android) parsed.android.versionCode = targetBuildCode;
        fs.writeFileSync(generatedConfig, JSON.stringify(parsed));
      } catch (err) {
        fs.unlinkSync(generatedConfig);
      }
    }
  }

  // Also ensure android/app/src/main/assets has the up-to-date app.config
  const mainAssetsDir = path.join(ROOT_DIR, 'android', 'app', 'src', 'main', 'assets');
  if (fs.existsSync(mainAssetsDir)) {
    const mainConfigPath = path.join(mainAssetsDir, 'app.config');
    if (appJson.expo) {
      fs.writeFileSync(mainConfigPath, JSON.stringify(appJson.expo));
      console.log('  ✓ Synchronized android/app/src/main/assets/app.config');
    }
  }
} catch (configErr) {
  console.warn('  ! Note on app.config cleanup:', configErr.message);
}

console.log(`[sync-version] All files successfully updated to v${targetVersion} (${targetBuildCode})!\n`);
