#!/usr/bin/env node
// Cut a Noir release: bump version, build signed installers, write latest.json for the updater.
// Usage: npm run release -- <patch|minor|major|x.y.z> [--notes "text" | --notes-file path] [--publish] [--skip-build]
// See docs/UPDATES.md.
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "NikBandi/noir";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const p = (...x) => join(root, ...x);

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const bump = args.find((a) => !a.startsWith("--") && a !== opt("--notes") && a !== opt("--notes-file"));
if (!bump) {
  console.error("Usage: npm run release -- <patch|minor|major|x.y.z> [--notes \"...\"] [--notes-file f] [--publish] [--skip-build]");
  process.exit(1);
}

// ---- version -------------------------------------------------------------
const confPath = p("src-tauri", "tauri.conf.json");
const cargoPath = p("src-tauri", "Cargo.toml");
const pkgPath = p("package.json");
const current = JSON.parse(readFileSync(pkgPath, "utf8")).version;

function next(cur, kind) {
  if (/^\d+\.\d+\.\d+$/.test(kind)) return kind;
  const [ma, mi, pa] = cur.split(".").map(Number);
  if (kind === "major") return `${ma + 1}.0.0`;
  if (kind === "minor") return `${ma}.${mi + 1}.0`;
  if (kind === "patch") return `${ma}.${mi}.${pa + 1}`;
  throw new Error(`Bad version argument: ${kind}`);
}
const version = next(current, bump);
const tag = `v${version}`;
console.log(`Releasing ${current} -> ${version}`);

function replaceFirst(file, re, replacement) {
  const src = readFileSync(file, "utf8");
  if (!re.test(src)) throw new Error(`version field not found in ${file}`);
  writeFileSync(file, src.replace(re, replacement));
}
if (version !== current) {
  replaceFirst(confPath, /"version":\s*"[^"]+"/, `"version": "${version}"`);
  // First `version = "..."` in Cargo.toml is the [package] one.
  replaceFirst(cargoPath, /^version\s*=\s*"[^"]+"/m, `version = "${version}"`);
  // npm updates package.json and package-lock.json together.
  execSync(`npm version ${version} --no-git-tag-version --allow-same-version`, { cwd: root, stdio: "inherit" });
}

// ---- build (signed) ------------------------------------------------------
const keyPath = process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || join(homedir(), ".tauri", "noir-updater.key");
if (!flag("--skip-build")) {
  if (!existsSync(keyPath)) {
    console.error(`Signing key not found at ${keyPath}. Set TAURI_SIGNING_PRIVATE_KEY_PATH.`);
    process.exit(1);
  }
  const env = {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath, "utf8").trim(),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
  };
  const r = spawnSync("npm", ["run", "tauri", "build"], { cwd: root, env, stdio: "inherit", shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// ---- latest.json ---------------------------------------------------------
const productName = JSON.parse(readFileSync(confPath, "utf8")).productName;
const bundleDir = p("src-tauri", "target", "release", "bundle");
const setupName = `${productName}_${version}_x64-setup.exe`;
const setup = join(bundleDir, "nsis", setupName);
const sig = `${setup}.sig`;
const msi = join(bundleDir, "msi", `${productName}_${version}_x64_en-US.msi`);
for (const f of [setup, sig]) if (!existsSync(f)) { console.error(`Missing build artifact: ${f}`); process.exit(1); }

const notesFile = opt("--notes-file");
const notes = notesFile ? readFileSync(notesFile, "utf8") : opt("--notes") ?? `Noir ${tag}`;
// GitHub replaces spaces in asset names with dots; product name has none, but be safe.
const assetName = setupName.replace(/ /g, ".");
const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature: readFileSync(sig, "utf8").trim(),
      url: `https://github.com/${REPO}/releases/download/${tag}/${assetName}`,
    },
  },
};
const outDir = p("release", tag);
mkdirSync(outDir, { recursive: true });
const latest = join(outDir, "latest.json");
writeFileSync(latest, JSON.stringify(manifest, null, 2) + "\n");
copyFileSync(setup, join(outDir, assetName));
copyFileSync(sig, join(outDir, `${assetName}.sig`));
const files = [join(outDir, assetName), join(outDir, `${assetName}.sig`), latest];
if (existsSync(msi)) { const m = join(outDir, `${productName}_${version}_x64_en-US.msi`); copyFileSync(msi, m); files.push(m); }

const notesPath = join(outDir, "NOTES.md");
writeFileSync(notesPath, notes);
const q = (s) => `"${s}"`;
const cmd = `gh release create ${tag} ${files.map(q).join(" ")} --repo ${REPO} --title ${q(`Noir ${tag}`)} --notes-file ${q(notesPath)}`;
console.log(`\nWrote ${latest}\nRelease files in ${outDir}\n`);

if (flag("--publish")) {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd: root, stdio: "inherit" });
} else {
  console.log("Next steps:\n  1. Commit the version bump and tag it:");
  console.log(`     git commit -am "Release ${tag}" && git tag ${tag} && git push && git push --tags`);
  console.log("  2. Publish (latest.json MUST be attached for the updater):");
  console.log(`     ${cmd}`);
}
