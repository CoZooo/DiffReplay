# Releasing DiffReplay

[简体中文](RELEASING.md) · **English**

[release.yml](workflows/release.yml) runs when a stable GitHub Release is published. It uses the tagged commit without changing Git history. Paseo uses Git. The npm package `diffreplay-cli` ships the CLI and Web UI with the executable `diffreplay`.

## One-time setup

1. Push the workflow and scripts to the default branch. **Actions → Release DiffReplay → Run workflow** defaults to a rehearsal. Download all seven packages from the run. Pull requests only build and test.
2. Bootstrap the npm package once with an authorized account. The root project stays private. Check the name, version and file list before publishing the generated tarball:

   ```sh
   npm whoami
   npm run package
   npm publish ./dist/diffreplay-cli.tgz --dry-run --access public
   npm publish ./dist/diffreplay-cli.tgz --access public
   npm view diffreplay-cli version
   ```

3. In **diffreplay-cli → Settings → Trusted Publisher → GitHub Actions** on npm, enter owner `CoZooo`, repository `DiffReplay`, workflow filename `release.yml` (without its directory), leave Environment empty and allow direct `npm publish`. [OIDC](https://docs.npmjs.com/trusted-publishers/) requires no stored npm token.
4. For automatic Paseo Git updates, set `PASEO_TOKEN` in [Actions secrets](https://github.com/CoZooo/DiffReplay/settings/secrets/actions). Use a credential for CoZooo that can open public issues in `getpaseo/plugins`, such as an expiring classic PAT with only `public_repo`. The repository’s automatic token cannot post there. Only the submission step receives this secret. Without it, the summary links to the manual form.
5. Keep the `orca-plugin` topic. Orca indexes the public repository’s root manifest and version tags. [Check listing status](https://orca.dev/plugins/CoZooo/DiffReplay).

## Publish an update

Use Node.js 26.14.0, Git and Python 3.10+ in a clean checkout. Local full tests use Orca CLI. Install dependencies once:

```sh
npm ci --ignore-scripts
npm ci --prefix plugins/paseo --ignore-scripts
```

For example, to prepare 1.0.1:

```sh
npm run release:prepare -- 1.0.1
npm test
git status --short
```

Review, commit and push the manifests, locks and generated runtime files. Under **Releases → Draft a new release**, create `v1.0.1` on this commit, write release notes and publish it as the **latest** stable release. Alternatively, push that tag and run:

```sh
gh release create v1.0.1 --verify-tag --title "DiffReplay 1.0.1" --generate-notes --latest
```

A branch or tag push alone does not publish. Drafts, prereleases and release edits do not publish packages. Always use a new version.

## Results and retries

- **build** checks versions, committed runtime files, both Orca entry points and tests. It runs an npm dry run and isolated install and stores artifacts for 14 days.
- **assets** checks release identity and Orca eligibility, then uploads missing ZIPs and the CLI tarball. Existing SHA-256 digests must match. Conflicting files are never overwritten.
- **npm** and **paseo** run independently after asset verification. The npm job skips identical published versions. Paseo checks the registry and pending submissions before requesting an update for the tagged subfolder and commit with Git, Workspaces and Utils. Submission is not approval. If a previous review is open, rerun the latest release after it closes.
- Prefer **Re-run failed jobs**. To retry the current stable release with a workflow present on its tag, run `gh workflow run release.yml --ref v1.0.1 -f publish=true`. Branches cannot publish. Adding this workflow does not republish an older release.
