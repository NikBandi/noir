# Updates and releases

Noir uses the official Tauri 2 updater (`tauri-plugin-updater` and `tauri-plugin-process`).
Installed copies fetch

    https://github.com/NikBandi/noir/releases/latest/download/latest.json

about 10 seconds after launch and then every 6 hours, as long as Settings → Updates → "Automatically check for updates" is on.
If a newer version is listed, a small toast offers **Update & restart** or **Later**. The update installs in
passive mode (progress window only, no prompts) and Noir relaunches. Users can also check by hand in Settings → Updates.

## Signing key

Every update must be signed. The installed app checks the signature against the public key in
`src-tauri/tauri.conf.json` (`plugins.updater.pubkey`).

- Private key: `C:\Users\Sri Nikhil\.tauri\noir-updater.key` (no password). **Never commit it.** `.gitignore` excludes `*.key`.
- Public key: `C:\Users\Sri Nikhil\.tauri\noir-updater.key.pub`. It is also embedded in `tauri.conf.json`.

**Back up the private key** to a password manager or an offline drive. If you lose it, installed copies
cannot verify any new update. You would have to ship a new key and ask every user to reinstall by hand.
If the key leaks, anyone who can serve `latest.json` could push a signed build. Rotate the key the same way.

To use a key stored somewhere else, set `TAURI_SIGNING_PRIVATE_KEY_PATH`. If you regenerate the key with a
password, set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as well.

## Cutting a release

1. Make sure the working tree is clean and on the branch you ship from.
2. Run `npm run release -- patch`. You can pass `minor`, `major` or an exact `x.y.z` instead of `patch`.
   Add `--notes "What changed"` or `--notes-file notes.md` for the release notes shown in the app.
   The script:
   - updates the version in `package.json` (and the lock file), `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`
   - runs `npm run tauri build` with the signing key, which produces the NSIS setup, its `.sig` file and the MSI
   - writes `release/vX.Y.Z/latest.json` and copies the installers into `release/vX.Y.Z/` (this folder is git-ignored)
   - prints the `git` and `gh release create` commands to run next
3. Commit the version bump, tag it and push: `git commit -am "Release vX.Y.Z" && git tag vX.Y.Z && git push --tags`.
4. Publish by running the printed `gh release create ...` command. Or run the script with `--publish` to do it in step 2.
   The release must **not** be a draft or a pre-release, because `/releases/latest/` only resolves to the newest
   full release. `latest.json` must be attached to it.

Add `--skip-build` to regenerate `latest.json` from an existing build.

## macOS build (beta)

There is no Mac in the release loop, so macOS is built on GitHub Actions by `.github/workflows/macos.yml`.
With `--publish` (and unless you pass `--no-mac`), the script:

1. before building Windows, pushes `HEAD` and starts the workflow with
   `gh workflow run macos.yml -f ref=<sha> -f version=X.Y.Z`, so the Mac build runs while Windows builds locally.
   The workflow stamps the version itself (`scripts/stamp-version.mjs`, the same edits the release commit makes).
   If the Windows build fails, the run is cancelled. Once the Windows release is live, the script waits for the
   run with `gh run watch`.
   The workflow compiles each architecture on its own runner in parallel (`tauri build --no-bundle --target …`,
   which builds the app and the blocker helper together), then one job joins them with `lipo` and runs
   `tauri bundle --target universal-apple-darwin --bundles app,dmg` with `createUpdaterArtifacts` off and an
   ad-hoc code signature (`signingIdentity: "-"`). It then tars `Noir.app` itself into
   `Noir_X.Y.Z_universal.app.tar.gz`, the same format the updater expects. **The private key is never sent to
   GitHub**; no secret is configured there.
2. downloads the `noir-macos` artifact into `release/vX.Y.Z/mac/` with `gh run download`.
3. signs the tarball locally with the same key as Windows (`tauri signer sign --app-version X.Y.Z`).
4. downloads the published `latest.json`, adds `darwin-aarch64` and `darwin-x86_64` (both pointing at the one
   universal tarball, with its signature) and keeps `windows-x86_64` untouched.
5. uploads the `.dmg`, the `.app.tar.gz` and its `.sig`, then re-uploads `latest.json` with `--clobber`.

If any of that fails, the Windows release is already complete and Windows users update normally. Retry only the
mac part with:

    npm run release -- --mac-only vX.Y.Z

which starts a new run from the tag (`gh workflow run macos.yml -f tag=vX.Y.Z`).

The app is not notarized (no paid Apple developer account), so users approve it once in
System Settings → Privacy & Security; see the README. Updates installed by the updater replace the app in place
and are not blocked again. The workflow also runs as a compile check on pushes to `main` that touch `src-tauri/`,
except `Release vX.Y.Z` commits, which the release already builds.

## Requirements and alternatives

- The endpoint only works while `NikBandi/noir` is a **public** repository. Release assets from private repos
  need authentication, which the updater does not send.
- Alternatives: host `latest.json` and the installers on any static HTTPS host (GitHub Pages, S3/R2, your own
  server) and change `plugins.updater.endpoints`. Old installs keep checking the old URL, so keep it working,
  or keep shipping one last `latest.json` there that points to the new location.
- On Windows only the NSIS installer (`windows-x86_64`) is listed in `latest.json`. People who installed from the MSI are
  updated by the NSIS package too. NSIS is a per-user install, so mixing the two can leave two copies. Ship the
  setup `.exe` as the main download.
