#!/usr/bin/env node
// Copy built plugin artifacts (no symlinks — Syncthing-safe) into an Obsidian vault
// and verify SHA-256 of every copied file.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['main.js', 'manifest.json', 'styles.css'];

function sha256(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

const manifestPath = path.join(ROOT, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (!manifest.id || typeof manifest.id !== 'string') {
    console.error('manifest.json missing valid id');
    process.exit(1);
}

const vaultDir = process.env.OBSIDIAN_VAULT || path.join(os.homedir(), 'astorage');
const destDir = path.join(vaultDir, '.obsidian', 'plugins', manifest.id);

for (const file of FILES) {
    const src = path.join(ROOT, file);
    if (!fs.existsSync(src)) {
        console.error(`Missing artifact: ${src}. Run "npm run build" first.`);
        process.exit(1);
    }
}

fs.mkdirSync(destDir, { recursive: true });

for (const file of FILES) {
    const src = path.join(ROOT, file);
    const dst = path.join(destDir, file);
    // Remove symlink if any existed previously so copyFileSync writes a real file.
    try {
        if (fs.lstatSync(dst).isSymbolicLink()) fs.unlinkSync(dst);
    } catch { /* absent */ }
    fs.copyFileSync(src, dst);
    const srcHash = sha256(src);
    const dstHash = sha256(dst);
    if (srcHash !== dstHash) {
        console.error(`SHA-256 mismatch for ${file}: ${srcHash} != ${dstHash}`);
        process.exit(1);
    }
    const bytes = fs.statSync(dst).size;
    console.log(`OK  ${file.padEnd(14)} ${String(bytes).padStart(8)} B  sha256:${dstHash.slice(0, 16)}`);
}

console.log(`Deployed ${manifest.name} (${manifest.id} v${manifest.version}) -> ${destDir}`);
