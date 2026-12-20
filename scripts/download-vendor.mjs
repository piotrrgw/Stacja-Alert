import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const VENDOR_DIR = path.join(REPO_ROOT, 'vendor');

const VENDOR_FILES = [
    {
        dest: 'firebase/firebase-app.js',
        url: 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js'
    },
    {
        dest: 'firebase/firebase-firestore.js',
        url: 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js'
    },
    {
        dest: 'firebase/firebase-auth.js',
        url: 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js'
    },
    {
        dest: 'localforage.min.js',
        url: 'https://cdn.jsdelivr.net/npm/localforage@1.10.0/dist/localforage.min.js'
    },
    {
        dest: 'confetti.browser.min.js',
        url: 'https://cdn.jsdelivr.net/npm/canvas-confetti@1.6.0/dist/confetti.browser.min.js'
    },
    {
        dest: 'leaflet/leaflet.css',
        url: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'
    },
    {
        dest: 'leaflet/leaflet.js',
        url: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
    },
    {
        dest: 'leaflet/images/marker-icon.png',
        url: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png'
    },
    {
        dest: 'leaflet/images/marker-icon-2x.png',
        url: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png'
    },
    {
        dest: 'leaflet/images/marker-shadow.png',
        url: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
    }
];

export async function ensureVendorBundles() {
    let downloaded = 0;
    for (const item of VENDOR_FILES) {
        const outPath = path.join(VENDOR_DIR, item.dest);
        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
            continue;
        }
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        console.log(`[vendor] Pobieram ${item.dest}...`);
        const res = await fetch(item.url);
        if (!res.ok) {
            throw new Error(`Nie udało się pobrać ${item.url} (HTTP ${res.status})`);
        }
        const buf = Buffer.from(await res.arrayBuffer());
        fs.writeFileSync(outPath, buf);
        downloaded++;
    }
    if (downloaded > 0) {
        console.log(`[vendor] Pobrano ${downloaded} brakujących bibliotek offline.`);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    await ensureVendorBundles();
}
