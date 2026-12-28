import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_WEB_DIR = path.join(REPO_ROOT, 'dist-web');
const DIST_APK_DIR = path.join(REPO_ROOT, 'dist-apk');

function readEnvMeta() {
    const envPath = path.join(REPO_ROOT, 'web', 'env.js');
    const text = fs.readFileSync(envPath, 'utf-8');
    const verMatch = text.match(/APP_VERSION\s*=\s*["']([^"']+)["']/);
    const buildMatch = text.match(/APP_BUILD\s*=\s*["']?(\d+)["']?/);
    const nativeMatch = text.match(/NATIVE_VERSION_CODE\s*=\s*(\d+)/);
    const repoMatch = text.match(/GITHUB_REPO\s*=\s*["']([^"']+)["']/);
    const rawTag = verMatch ? verMatch[1].trim() : 'v1.0.0-BETA';
    return {
        versionTag: rawTag,
        versionClean: rawTag.replace(/^[vV]/, '').replace(/\s+/g, '-'),
        build: buildMatch ? parseInt(buildMatch[1], 10) : 1,
        minNativeVersionCode: nativeMatch ? parseInt(nativeMatch[1], 10) : 1,
        githubRepo: repoMatch ? repoMatch[1] : 'piotrrgw/Stacja-Alert'
    };
}

function runCmd(cmd, args, opts = {}) {
    const res = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
    if (res.status !== 0) {
        throw new Error(`Polecenie zakończyło się błędem (${res.status}): ${cmd} ${args.join(' ')}`);
    }
}

function sha256File(filePath) {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex');
}

const buildType = (process.argv[2] || 'release').toLowerCase() === 'debug' ? 'debug' : 'release';
const meta = readEnvMeta();

// 1. Zbuduj APK (przy okazji generuje świeży dist-web/)
runCmd(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build-apk.mjs'), buildType], { cwd: REPO_ROOT });

if (!fs.existsSync(DIST_WEB_DIR)) {
    throw new Error(`Brak katalogu dist-web: ${DIST_WEB_DIR}`);
}
fs.mkdirSync(DIST_APK_DIR, { recursive: true });

// 2. Spakuj dist-web/ -> dist-apk/stacja-alert-web.zip (paczka OTA)
const otaZipPath = path.join(DIST_APK_DIR, 'stacja-alert-web.zip');
if (fs.existsSync(otaZipPath)) fs.rmSync(otaZipPath, { force: true });

runCmd('zip', ['-r', '-q', otaZipPath, '.'], { cwd: DIST_WEB_DIR });
const otaSha256 = sha256File(otaZipPath);
const otaSizeKb = (fs.statSync(otaZipPath).size / 1024).toFixed(1);

// 3. Wygeneruj stały alias StacjaAlert-latest.apk (zawsze ten sam link do pobrania) + dist-apk/update-manifest.json
const suffix = buildType === 'debug' ? '-debug' : '';
const apkFilename = `StacjaAlert-v${meta.versionClean}-b${meta.build}${suffix}.apk`;
const latestApkPath = path.join(DIST_APK_DIR, 'StacjaAlert-latest.apk');
fs.copyFileSync(path.join(DIST_APK_DIR, apkFilename), latestApkPath);
const releaseBaseUrl = `https://github.com/${meta.githubRepo}/releases/latest/download`;

const manifest = {
    app: 'Stacja Alert',
    packageId: 'pl.stacjaalert.app',
    version: meta.versionTag,
    build: meta.build,
    minNativeVersionCode: meta.minNativeVersionCode,
    publishedAt: new Date().toISOString(),
    webBundleUrl: `${releaseBaseUrl}/stacja-alert-web.zip`,
    webBundleSha256: otaSha256,
    apkUrl: `${releaseBaseUrl}/${apkFilename}`,
    notes: process.env.RELEASE_NOTES || `Wydanie Stacja Alert ${meta.versionTag} (build ${meta.build}).`
};

const manifestPath = path.join(DIST_APK_DIR, 'update-manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');

console.log('\n============================================================');
console.log('[build-release] GOTOWE ARTEFAKTY DO GITHUB RELEASES:');
console.log(`  1. APK:      ${path.join(DIST_APK_DIR, apkFilename)}`);
console.log(`  2. OTA ZIP:  ${otaZipPath} (${otaSizeKb} KB, SHA-256: ${otaSha256.slice(0, 16)}...)`);
console.log(`  3. Manifest: ${manifestPath}`);
console.log('============================================================');
