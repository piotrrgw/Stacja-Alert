import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const ANDROID_DIR = path.join(REPO_ROOT, 'android');
const DIST_APK_DIR = path.join(REPO_ROOT, 'dist-apk');

function readEnvMeta() {
    const envPath = path.join(REPO_ROOT, 'web', 'env.js');
    const text = fs.readFileSync(envPath, 'utf-8');
    const verMatch = text.match(/APP_VERSION\s*=\s*["']([^"']+)["']/);
    const buildMatch = text.match(/APP_BUILD\s*=\s*["']?(\d+)["']?/);
    const rawVer = verMatch ? verMatch[1].trim().replace(/^[vV]/, '') : '1.0.0-BETA';
    return {
        version: rawVer.replace(/\s+/g, '-'),
        build: buildMatch ? buildMatch[1] : '1'
    };
}

function resolveJavaHome() {
    const candidates = [
        process.env.JAVA_HOME,
        '/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home',
        '/usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home'
    ].filter(Boolean);

    for (const c of candidates) {
        const javaBin = path.join(c, 'bin', 'java');
        if (fs.existsSync(javaBin)) {
            const verRes = spawnSync(javaBin, ['-version'], { encoding: 'utf-8' });
            const out = `${verRes.stdout || ''}\n${verRes.stderr || ''}`;
            if (/version "(21|22|23|24|25)/.test(out)) return c;
        }
    }

    try {
        const jh = execFileSync('/usr/libexec/java_home', ['-v', '21'], { encoding: 'utf-8' }).trim();
        if (jh && fs.existsSync(path.join(jh, 'bin', 'java'))) return jh;
    } catch (e) {}

    throw new Error('Nie znaleziono JDK 21 (wymagane przez Capacitor 8 / AGP 8.13). Zainstaluj openjdk@21 lub ustaw JAVA_HOME.');
}

function resolveAndroidHome() {
    const candidates = [
        process.env.ANDROID_HOME,
        process.env.ANDROID_SDK_ROOT,
        path.join(os.homedir(), 'Library', 'Android', 'sdk'),
        path.join(os.homedir(), 'Android', 'Sdk')
    ].filter(Boolean);

    for (const c of candidates) {
        if (fs.existsSync(path.join(c, 'platforms'))) return c;
    }
    throw new Error('Nie znaleziono Android SDK. Ustaw ANDROID_HOME lub zainstaluj SDK w ~/Library/Android/sdk.');
}

function runCmd(cmd, args, opts = {}) {
    const res = spawnSync(cmd, args, {
        stdio: 'inherit',
        ...opts
    });
    if (res.status !== 0) {
        throw new Error(`Polecenie zakończyło się błędem (${res.status}): ${cmd} ${args.join(' ')}`);
    }
}

function cleanConflictDuplicates(dirPath) {
    if (!fs.existsSync(dirPath)) return 0;
    let removed = 0;
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const full = path.join(dirPath, entry.name);
        if (/\s[2-9](\.[^.]+)?$/.test(entry.name)) {
            fs.rmSync(full, { recursive: true, force: true });
            removed++;
            continue;
        }
        if (entry.isDirectory()) {
            removed += cleanConflictDuplicates(full);
        }
    }
    return removed;
}

const buildType = (process.argv[2] || 'release').toLowerCase() === 'debug' ? 'debug' : 'release';
const gradleTask = buildType === 'debug' ? 'assembleDebug' : 'assembleRelease';

const meta = readEnvMeta();
const javaHome = resolveJavaHome();
const androidHome = resolveAndroidHome();

const env = {
    ...process.env,
    JAVA_HOME: javaHome,
    ANDROID_HOME: androidHome,
    ANDROID_SDK_ROOT: androidHome,
    PATH: `${path.join(javaHome, 'bin')}:${path.join(androidHome, 'platform-tools')}:${process.env.PATH || ''}`
};

// Upewnij się, że android/local.properties istnieje
const localPropsPath = path.join(ANDROID_DIR, 'local.properties');
if (!fs.existsSync(localPropsPath)) {
    fs.writeFileSync(localPropsPath, `sdk.dir=${androidHome.replace(/\\/g, '\\\\')}\n`, 'utf-8');
}

console.log(`[build-apk] Stacja Alert v${meta.version} (build ${meta.build}) | Typ: ${buildType}`);
console.log(`[build-apk] JAVA_HOME=${javaHome}`);
console.log(`[build-apk] ANDROID_HOME=${androidHome}`);

// 1. Przygotuj paczkę web offline (dist-web/)
runCmd(process.execPath, [path.join(REPO_ROOT, 'scripts', 'prepare-web.mjs')], { cwd: REPO_ROOT, env });

// 2. Zsynchronizuj zasoby web i pluginy Capacitora do android/app/src/main/assets/public
runCmd(process.execPath, [path.join(REPO_ROOT, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor'), 'sync', 'android'], { cwd: REPO_ROOT, env });

// 3. Usuń ewentualne duplikaty iCloud Drive ("* 2.png", "config 2.xml" itp.) przed uruchomieniem Gradle
const cleanedConflicts = cleanConflictDuplicates(ANDROID_DIR)
    + cleanConflictDuplicates(path.join(REPO_ROOT, 'node_modules', '@capacitor'));
if (cleanedConflicts > 0) {
    console.log(`[build-apk] Usunięto ${cleanedConflicts} duplikatów iCloud z katalogu build/.`);
}

// 4. Zbuduj podpisane APK przez Gradle
const gradlewPath = path.join(ANDROID_DIR, 'gradlew');
try { fs.chmodSync(gradlewPath, 0o755); } catch (e) {}
runCmd(gradlewPath, [gradleTask], { cwd: ANDROID_DIR, env });

// 5. Skopiuj gotowy plik APK do dist-apk/ z czytelną nazwą wersji
fs.mkdirSync(DIST_APK_DIR, { recursive: true });
const srcApk = path.join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', buildType, `app-${buildType}.apk`);
if (!fs.existsSync(srcApk)) {
    throw new Error(`Nie znaleziono wygenerowanego APK: ${srcApk}`);
}
const suffix = buildType === 'debug' ? '-debug' : '';
const destApk = path.join(DIST_APK_DIR, `StacjaAlert-v${meta.version}-b${meta.build}${suffix}.apk`);
fs.copyFileSync(srcApk, destApk);
const sizeMb = (fs.statSync(destApk).size / (1024 * 1024)).toFixed(2);

console.log('\n============================================================');
console.log('[build-apk] SUKCES — wygenerowano aplikację Stacja Alert APK:');
console.log(`  - ${destApk} (${sizeMb} MB)`);
console.log('============================================================');
