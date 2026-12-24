import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const distDir = path.join(repoRoot, 'dist');
const distIndex = path.join(distDir, 'index.html');
const androidAssetsDir = path.join(repoRoot, 'android', 'app', 'src', 'main', 'assets');

if (!fs.existsSync(distIndex)) {
  console.error(`Error: ${distIndex} not found. Run "bun run build" before syncing Android assets.`);
  process.exit(1);
}

fs.rmSync(androidAssetsDir, { recursive: true, force: true });
fs.mkdirSync(androidAssetsDir, { recursive: true });
fs.cpSync(distDir, androidAssetsDir, { recursive: true, force: true });

console.log(`Synced web assets from ${path.relative(repoRoot, distDir)} to ${path.relative(repoRoot, androidAssetsDir)}`);
