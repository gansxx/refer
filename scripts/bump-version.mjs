import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const packageJsonPath = path.join(repoRoot, 'package.json');
const gradleFilePath = path.join(repoRoot, 'android', 'app', 'build.gradle.kts');

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dryRun = !apply || args.includes('--dry-run');

let githubOutputPath = null;
const ghOutIdx = args.indexOf('--github-output');
if (ghOutIdx !== -1 && args[ghOutIdx + 1]) {
  githubOutputPath = args[ghOutIdx + 1];
}

function parseSemver(input) {
  const match = String(input || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

const candidates = [];

// 1. Read git tags
try {
  const tagOutput = execFileSync('git', ['tag', '-l'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  for (const line of tagOutput.split(/\r?\n/)) {
    const parsed = parseSemver(line);
    if (parsed) candidates.push(parsed);
  }
} catch {
  // Ignore if git tags cannot be queried
}

// 2. Read package.json version
const pkgRaw = fs.readFileSync(packageJsonPath, 'utf8');
const pkg = JSON.parse(pkgRaw);
const pkgSemver = parseSemver(pkg.version);
if (pkgSemver) candidates.push(pkgSemver);

// 3. Read android/app/build.gradle.kts versionName
const gradleRaw = fs.readFileSync(gradleFilePath, 'utf8');
const versionNameMatch = gradleRaw.match(/versionName\s*=\s*"([^"]+)"/);
const gradleSemver = versionNameMatch ? parseSemver(versionNameMatch[1]) : null;
if (gradleSemver) candidates.push(gradleSemver);

if (candidates.length === 0) {
  console.error('Error: No valid X.Y.Z version found in git tags, package.json, or android/app/build.gradle.kts');
  process.exit(1);
}

let max = candidates[0];
for (const c of candidates.slice(1)) {
  if (compareSemver(c, max) > 0) {
    max = c;
  }
}

const nextMajor = max.major;
const nextMinor = max.minor;
const nextPatch = max.patch + 1;
const nextVersion = `${nextMajor}.${nextMinor}.${nextPatch}`;
const nextTag = `v${nextVersion}`;
const nextVersionCode = nextMajor * 1000000 + nextMinor * 1000 + nextPatch;

if (apply && !args.includes('--dry-run')) {
  const updatedPkgRaw = pkgRaw.replace(
    /("version"\s*:\s*)"[^"]+"/,
    `$1"${nextVersion}"`,
  );
  if (updatedPkgRaw === pkgRaw && pkg.version !== nextVersion) {
    console.error('Error: Failed to update version in package.json');
    process.exit(1);
  }
  fs.writeFileSync(packageJsonPath, updatedPkgRaw, 'utf8');

  let updatedGradle = gradleRaw.replace(
    /versionCode\s*=\s*\d+/,
    `versionCode = ${nextVersionCode}`,
  );
  updatedGradle = updatedGradle.replace(
    /versionName\s*=\s*"[^"]+"/,
    `versionName = "${nextVersion}"`,
  );
  if (updatedGradle === gradleRaw) {
    console.error('Error: Failed to update versionCode/versionName in android/app/build.gradle.kts');
    process.exit(1);
  }
  fs.writeFileSync(gradleFilePath, updatedGradle, 'utf8');
}

const actuallyApplied = apply && !args.includes('--dry-run');

if (githubOutputPath) {
  const lines = [
    `version=${nextVersion}`,
    `tag=${nextTag}`,
    `version_code=${nextVersionCode}`,
    '',
  ].join('\n');
  fs.appendFileSync(githubOutputPath, lines, 'utf8');
}

console.log(
  JSON.stringify({
    version: nextVersion,
    tag: nextTag,
    versionCode: nextVersionCode,
    applied: actuallyApplied,
    dryRun: !actuallyApplied && dryRun,
  }),
);
