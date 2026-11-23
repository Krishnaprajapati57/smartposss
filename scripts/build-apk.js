// scripts/build-apk.js — sync the web app into the native project, then build
// the debug APK with the Gradle wrapper that ships with the Android project.
//
// On Windows it reuses the JDK bundled with Android Studio ("jbr") and writes
// android/local.properties automatically, so no manual env setup is needed
// once the Android SDK has been installed by Android Studio.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const androidDir = path.join(root, 'android');
const isWindows = process.platform === 'win32';

function firstExisting(paths) {
  return paths.find(p => p && fs.existsSync(p)) || null;
}

function detectJavaHome() {
  if (process.env.JAVA_HOME && fs.existsSync(process.env.JAVA_HOME)) return process.env.JAVA_HOME;
  if (!isWindows) return null;
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  // Gradle 8.14 cannot run on Android Studio's newer JBR (Java 25), so prefer
  // the Java 21 installed in the user profile.
  return firstExisting([
    path.join(os.homedir(), 'jdk-21'),
    path.join(programFiles, 'Android', 'Android Studio', 'jbr'),
    path.join(programFiles, 'Android', 'Android Studio', 'jbr', 'bin', 'java.exe'),
    path.join(programFiles, 'Android', 'Android Studio', 'jbr', 'bin', 'java')
  ]);
}

function detectAndroidSdk() {
  const local = process.env.LOCALAPPDATA;
  return firstExisting([
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    path.join(os.homedir(), 'Android', 'Sdk'),
    local && path.join(local, 'Android', 'Sdk'),
    local && path.join(local, 'Android', 'android-sdk'),
    'C:\\Android\\Sdk'
  ]);
}

const javaHome = detectJavaHome();
const sdkDir = detectAndroidSdk();
const env = { ...process.env };
if (javaHome) env.JAVA_HOME = fs.statSync(javaHome).isFile() ? path.dirname(path.dirname(javaHome)) : javaHome;
if (sdkDir) {
  env.ANDROID_HOME = sdkDir;
  env.ANDROID_SDK_ROOT = sdkDir;
  const localProperties = path.join(androidDir, 'local.properties');
  if (!fs.existsSync(localProperties)) {
    fs.writeFileSync(localProperties, `sdk.dir=${sdkDir.replace(/\\/g, '/')}\n`);
    console.log(`Wrote ${localProperties}`);
  }
}

function run(command, args, cwd, options = {}) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: isWindows, env, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

console.log(`Java: ${env.JAVA_HOME || 'not found (using PATH)'}`);
console.log(`Android SDK: ${sdkDir || 'not found (using existing local.properties)'}`);

run(isWindows ? 'npm.cmd' : 'npm', ['run', 'cap:sync'], root, { env: process.env });
run(isWindows ? 'gradlew.bat' : './gradlew', ['assembleDebug'], androidDir);

console.log('\nAPK ready: android/app/build/outputs/apk/debug/app-debug.apk');
