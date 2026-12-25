#!/usr/bin/env node
// Cut a Noir release: bump version, build signed installers, write latest.json for the updater.
// Usage: npm run release -- <patch|minor|major|x.y.z> [--notes "text" | --notes-file path] [--publish] [--skip-build]
// Order: preflight (signing key, clean tree for --publish) -> with --publish: push HEAD and start the macOS build on
// GitHub (it stamps the new version itself, so it runs while Windows builds here) -> bump -> build (bump is rolled
// back and the macOS run cancelled if the build fails) -> latest.json -> with --publish: commit bump, tag, push,
// `gh release create --verify-tag`, then wait for the macOS run and add it to the release.
// See docs/UPDATES.md.
import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "NikBandi/noir";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const p = (...x) => join(root, ...x);

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const valueOpts = ["--notes", "--notes-file", "--mac-only"];
const bump = args.find((a, i) => !a.startsWith("--") && !valueOpts.includes(args[i - 1]));
const USAGE = `Usage: npm run release -- <patch|minor|major|x.y.z> [--notes "..."] [--notes-file f] [--publish] [--skip-build] [--no-mac]
       npm run release -- --mac-only vX.Y.Z

  --notes / --notes-file  release notes shown in the in-app update banner
  --skip-build            reuse installers already in src-tauri/target/release/bundle
  --publish               requires a clean git tree; commits the version bump, tags it, pushes
                          branch + tag, then creates the GitHub release on that exact commit.
                          Then builds macOS on GitHub Actions and adds it to the release (skip with --no-mac)
  --mac-only <tag>        only the macOS part, for an existing release (retry after a failed mac build)`;
if (flag("--help") || flag("-h")) { console.log(USAGE); process.exit(0); }
const macOnlyTag = opt("--mac-only");
if (flag("--mac-only") && !/^v\d+\.\d+\.\d+$/.test(macOnlyTag ?? "")) { console.error(USAGE); process.exit(1); }
if (!bump && !macOnlyTag) { console.error(USAGE); process.exit(1); }

const sh = (cmd) => execSync(cmd, { cwd: root, encoding: "utf8" }).trim();
const fail = (msg) => { console.error(`\n${msg}`); process.exit(1); };
const keyPath = process.env.TAURI_SIGNING_PRIVATE_KEY_PATH || join(homedir(), ".tauri", "noir-updater.key");

// ---- macOS ---------------------------------------------------------------
// The universal app is built unsigned on GitHub Actions (.github/workflows/macos.yml); the updater
// tarball is signed here with the local key, which never leaves this machine.
const MAC_ARTIFACT = "noir-macos";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Adds both darwin targets, pointing at the one universal tarball, to an updater manifest. */
function withMac(manifest, signature, url) {
  const entry = { signature, url };
  return { ...manifest, platforms: { ...manifest.platforms, "darwin-aarch64": entry, "darwin-x86_64": { ...entry } } };
}

/** Start the macOS workflow with these inputs and return its run id (gh workflow run doesn't print it). */
async function dispatchMac(inputs) {
  const run = (c) => { console.log(`> ${c}`); execSync(c, { cwd: root, stdio: "inherit" }); };
  const since = Date.now() - 60_000;
  run(`gh workflow run macos.yml ${Object.entries(inputs).map(([k, v]) => `-f ${k}=${v}`).join(" ")} --repo ${REPO}`);
  let runId;
  for (let i = 0; i < 30 && !runId; i++) {
    await sleep(5000);
    const runs = JSON.parse(sh(`gh run list --workflow macos.yml --event workflow_dispatch --repo ${REPO} -L 10 --json databaseId,createdAt`));
    runId = runs.filter((r) => Date.parse(r.createdAt) >= since).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]?.databaseId;
  }
  if (!runId) throw new Error("Could not find the macOS workflow run that was just started.");
  console.log(`macOS build: https://github.com/${REPO}/actions/runs/${runId}`);
  return runId;
}

/** Wait for (or start, for --mac-only) the macOS build, sign its updater tarball here and add it to the release. */
async function releaseMac(macTag, startedRunId) {
  const ver = macTag.slice(1);
  const run = (c) => { console.log(`> ${c}`); execSync(c, { cwd: root, stdio: "inherit" }); };
  const dir = p("release", macTag, "mac");
  mkdirSync(dir, { recursive: true });
  if (!existsSync(keyPath)) throw new Error(`Signing key not found at ${keyPath}`);
  sh(`gh release view ${macTag} --repo ${REPO} --json tagName`); // throws if the release doesn't exist

  // 1. The run started before the Windows build, or a new one from the tag.
  const runId = startedRunId ?? await dispatchMac({ tag: macTag });

  // 2. Wait, then download.
  run(`gh run watch ${runId} --exit-status --interval 30 --repo ${REPO}`);
  rmSync(dir, { recursive: true, force: true });
  run(`gh run download ${runId} -n ${MAC_ARTIFACT} -D "${dir}" --repo ${REPO}`);
  const names = readdirSync(dir);
  const tarName = names.find((n) => n.endsWith(".app.tar.gz"));
  const dmgName = names.find((n) => n.endsWith(".dmg"));
  if (!tarName || !dmgName) throw new Error(`Artifact is missing the .dmg or .app.tar.gz (got: ${names.join(", ")})`);
  const tar = join(dir, tarName);

  // 3. Sign the updater tarball locally (writes <tar>.sig).
  const env = {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath, "utf8").trim(),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
  };
  delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
  const s = spawnSync("npx", ["tauri", "signer", "sign", "--app-version", ver, `"${tar}"`], { cwd: root, env, stdio: "inherit", shell: true });
  if (s.status !== 0 || !existsSync(`${tar}.sig`)) throw new Error("Signing the macOS tarball failed.");

  // 4. latest.json: start from the one on the release so the Windows entry stays exactly as published.
  const dl = join(dir, "published");
  mkdirSync(dl, { recursive: true });
  run(`gh release download ${macTag} -p latest.json -D "${dl}" --clobber --repo ${REPO}`);
  const manifest = JSON.parse(readFileSync(join(dl, "latest.json"), "utf8"));
  if (manifest.version !== ver) throw new Error(`latest.json on ${macTag} is for ${manifest.version}, not ${ver}`);
  const url = `https://github.com/${REPO}/releases/download/${macTag}/${tarName.replace(/ /g, ".")}`;
  const latest = join(p("release", macTag), "latest.json");
  writeFileSync(latest, JSON.stringify(withMac(manifest, readFileSync(`${tar}.sig`, "utf8").trim(), url), null, 2) + "\n");

  // 5. Upload. The binaries first, latest.json last, so the updater never points at a missing file.
  run(`gh release upload ${macTag} "${join(dir, dmgName)}" "${tar}" "${tar}.sig" --clobber --repo ${REPO}`);
  run(`gh release upload ${macTag} "${latest}" --clobber --repo ${REPO}`);
  console.log(`\nmacOS added to ${macTag}.`);
}

async function releaseMacOrExplain(macTag, startedRunId) {
  try {
    await releaseMac(macTag, startedRunId);
  } catch (e) {
    fail(`macOS step failed: ${e.message}
The Windows release ${macTag} is complete and unaffected. Retry only the macOS part with:
  npm run release -- --mac-only ${macTag}`);
  }
}

if (macOnlyTag) {
  await releaseMacOrExplain(macOnlyTag);
  process.exit(0);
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

// ---- preflight (before touching any file, so a failed run can simply be re-run) ----
if (!flag("--skip-build") && !existsSync(keyPath)) {
  fail(`Signing key not found at ${keyPath}. Set TAURI_SIGNING_PRIVATE_KEY_PATH. Nothing was changed.`);
}
if (flag("--publish")) {
  if (sh("git status --porcelain")) fail("--publish needs a clean git tree (commit or stash your changes first). Nothing was changed.");
  if (sh(`git tag --list ${tag}`)) fail(`Tag ${tag} already exists. Nothing was changed.`);
}
console.log(`Releasing ${current} -> ${version}`);

// ---- macOS, started early ----------------------------------------------------
// The macOS build takes longer than Windows, so start it now from the current commit: the workflow stamps
// the new version itself, which gives the same app as building the release commit (that commit only bumps
// the version). HEAD must be on GitHub for the runner to check it out; --publish pushes it later anyway.
let macRunId;
const cancelMac = () => { if (macRunId) try { execSync(`gh run cancel ${macRunId} --repo ${REPO}`, { cwd: root, stdio: "ignore" }); } catch { /* already done */ } };
if (flag("--publish") && !flag("--no-mac")) {
  try {
    execSync("git push origin HEAD", { cwd: root, stdio: "inherit" });
    const head = sh("git rev-parse HEAD");
    macRunId = await dispatchMac({ ref: head, version });
    // That push also starts the compile-check build for the same commit; the release run already covers it.
    try {
      const dupes = JSON.parse(sh(`gh run list --workflow macos.yml --event push --commit ${head} --repo ${REPO} --json databaseId,status`));
      for (const d of dupes) if (d.status !== "completed") execSync(`gh run cancel ${d.databaseId} --repo ${REPO}`, { cwd: root, stdio: "ignore" });
    } catch { /* only saves runner time */ }
  } catch (e) {
    console.warn(`\nCould not start the macOS build early (${e.message}); it will start after the Windows release instead.`);
    macRunId = undefined;
  }
}

function replaceFirst(file, re, replacement) {
  const src = readFileSync(file, "utf8");
  if (!re.test(src)) throw new Error(`version field not found in ${file}`);
  writeFileSync(file, src.replace(re, replacement));
}
const lockPath = p("package-lock.json");
// The build rewrites the crate version in Cargo.lock; include it so the release commit leaves a clean tree.
const cargoLockPath = p("src-tauri", "Cargo.lock");
const versionFiles = [confPath, cargoPath, pkgPath, lockPath, cargoLockPath].filter((f) => existsSync(f));
const originals = new Map(versionFiles.map((f) => [f, readFileSync(f, "utf8")]));
const rollback = (why) => {
  for (const [f, src] of originals) writeFileSync(f, src);
  cancelMac();
  fail(`${why}\nVersion bump rolled back (still ${current}); fix the problem and re-run the same command.`);
};
if (version !== current) try {
  replaceFirst(confPath, /"version":\s*"[^"]+"/, `"version": "${version}"`);
  // First `version = "..."` in Cargo.toml is the [package] one.
  replaceFirst(cargoPath, /^version\s*=\s*"[^"]+"/m, `version = "${version}"`);
  // npm updates package.json and package-lock.json together.
  execSync(`npm version ${version} --no-git-tag-version --allow-same-version`, { cwd: root, stdio: "inherit" });
} catch (e) {
  rollback(`Version bump failed: ${e.message}`);
}

// ---- build (signed) ------------------------------------------------------
if (!flag("--skip-build")) {
  const env = {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath, "utf8").trim(),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
  };
  const r = spawnSync("npm", ["run", "tauri", "build"], { cwd: root, env, stdio: "inherit", shell: true });
  if (r.status !== 0) rollback(`Build failed (exit ${r.status ?? r.error?.message ?? "?"}).`);
}

// ---- latest.json ---------------------------------------------------------
const productName = JSON.parse(readFileSync(confPath, "utf8")).productName;
const bundleDir = p("src-tauri", "target", "release", "bundle");
const setupName = `${productName}_${version}_x64-setup.exe`;
const setup = join(bundleDir, "nsis", setupName);
const sig = `${setup}.sig`;
const msi = join(bundleDir, "msi", `${productName}_${version}_x64_en-US.msi`);
for (const f of [setup, sig]) if (!existsSync(f)) rollback(`Missing build artifact: ${f}`);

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
const ghCmd = (extra) => `gh release create ${tag} ${files.map(q).join(" ")} --repo ${REPO}${extra} --title ${q(`Noir ${tag}`)} --notes-file ${q(notesPath)}`;
console.log(`\nWrote ${latest}\nRelease files in ${outDir}\n`);

const relFiles = versionFiles.map((f) => q(f.slice(root.length + 1).replace(/\\/g, "/"))).join(" ");
if (flag("--publish")) {
  // The GitHub release must point at the commit that contains this version, so commit + tag + push first.
  const run = (c) => { console.log(`> ${c}`); execSync(c, { cwd: root, stdio: "inherit" }); };
  let step = "commit";
  try {
    run(`git add -- ${relFiles}`);
    run(`git commit -m "Release ${tag}" -- ${relFiles}`);
    const sha = sh("git rev-parse HEAD");
    step = "tag"; run(`git tag ${tag} ${sha}`);
    step = "push"; run("git push origin HEAD"); run(`git push origin ${tag}`);
    step = "release"; run(ghCmd(` --verify-tag --target ${sha}`));
  } catch (e) {
    fail(`Publishing stopped at the "${step}" step: ${e.message}
Installers are built in ${outDir}. Finish by hand from where it stopped:
  git commit -m "Release ${tag}" -- ${relFiles}
  git tag ${tag} && git push origin HEAD && git push origin ${tag}
  ${ghCmd(" --verify-tag")}
Then add macOS with: npm run release -- --mac-only ${tag}`);
  }
  if (!flag("--no-mac")) await releaseMacOrExplain(tag, macRunId);
} else {
  console.log("Next steps:\n  1. Commit the version bump, tag that commit and push both (the release must point at it):");
  console.log(`     git commit -m "Release ${tag}" -- ${relFiles}`);
  console.log(`     git tag ${tag} && git push origin HEAD && git push origin ${tag}`);
  console.log("  2. Publish (latest.json MUST be attached for the updater):");
  console.log(`     ${ghCmd(" --verify-tag")}`);
}
