# Contributing to ai-delivery

Work in an isolated worktree under [repository policy](AGENTS.md) and existing host permissions. Installing tools or hooks and activating hosts need separate authorization.

The controller needs Node **24.21.0** and npm **11.19.0**; public-library consumers also need Node **26.2.0**. With both installed:

```sh
nvm use 26.2.0
export AI_DELIVERY_NODE26_EXECUTABLE="$(node -p 'process.execPath')"
nvm use 24.21.0
node --version
npm --version
"$AI_DELIVERY_NODE26_EXECUTABLE" --version
# Explicit dependency setup, when missing or incompatible:
npm ci --ignore-scripts --no-audit --no-fund
```

Checks stop on missing or incompatible prerequisites and never install dependencies.

Fast checks take an explicit selection for the changed contracts and fresh owned results outside the checkout:

```sh
npm run checks:fast -- --test-file dist/contributorChecks.test.js --test-file dist/stagedChecks.test.js --results-dir /owned/new/local-results
```

Add `--build-plugin` only when a selected contract needs the bundle. Real-install/archive cases belong to qualification; never run the full local suite per change. See [runner options](scripts/checks.mjs) and the [optional staged hook](scripts/pre-commit.mjs).

Merge needs current independent review and green required `checks`/`secrets` from [GitHub CI](.github/workflows/ci.yml) on the candidate and current base; local results can't replace them. Before retrying an uncertain operation, inspect retained results and prove owned quiescence.

Fast/focused success never qualifies a package. [Qualification](scripts/current-qualification.mjs) and [publication](.github/workflows/release.yml) are separate, explicitly authorized stages; publication consumes the independently accepted source/version/archive and its original successful artifact, never a later rerun or silently swapped archive. Keep the confidentiality, archive, cleanup and host-policy gates. Any packaged-file edit, this guide included, needs fresh independent qualification before release.

Before every publish, run `npm run build && node scripts/release-smoke.mjs` as your publishing GitHub login (with your usual `--identity <name>`). [It](scripts/release-smoke.mjs) round-trips a throwaway `--draft` issue through the packed CLI and prints `PASS` or `FAIL`. Never publish on a `FAIL`; close any issue it names by hand. CI can't: its Actions token can't read the organization Project every command loads.
