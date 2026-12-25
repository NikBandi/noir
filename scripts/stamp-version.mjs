#!/usr/bin/env node
// Write a version into tauri.conf.json, Cargo.toml and package.json (+ lock), the same three places
// scripts/release.mjs bumps. The macOS workflow uses it to build a release before its commit is tagged.
// Usage: node scripts/stamp-version.mjs 0.1.12
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2] ?? "";
if (!/^\d+\.\d+\.\d+$/.test(version)) { console.error(`Bad version: "${version}" (expected X.Y.Z)`); process.exit(1); }

function replaceFirst(file, re, replacement) {
  const path = join(root, file);
  const src = readFileSync(path, "utf8");
  if (!re.test(src)) throw new Error(`version field not found in ${file}`);
  writeFileSync(path, src.replace(re, replacement));
}
replaceFirst("src-tauri/tauri.conf.json", /"version":\s*"[^"]+"/, `"version": "${version}"`);
// The first `version = "..."` in Cargo.toml is the [package] one.
replaceFirst("src-tauri/Cargo.toml", /^version\s*=\s*"[^"]+"/m, `version = "${version}"`);
execSync(`npm version ${version} --no-git-tag-version --allow-same-version`, { cwd: root, stdio: "inherit" });
console.log(`Stamped ${version}`);
