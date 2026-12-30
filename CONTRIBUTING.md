# Contributing

Thanks for helping make Omada MCP better. Bug reports, endpoint fixes, and new tools are all welcome.

## Setup

Requires Node 24 (`nvm use`) and Yarn 4 via Corepack.

```bash
corepack enable
yarn install
cp .env.example .env   # fill in your controller details
yarn dev               # run from source with tsx
```

## Before you open a PR

```bash
yarn lint:fix   # Biome format + lint
yarn check      # lint + tsc --noEmit
yarn test       # vitest
yarn test:catalog      # compare the generated reference and both catalogs
yarn test:conformance  # run the local Streamable HTTP and SSE protocol checks
yarn build && yarn test:package  # install and exercise the archive over stdio
yarn audit      # direct and transitive dependency advisories
yarn benchmark  # measure the built catalogs and offline responses
yarn check:release  # verify versions and install instructions
```

CI runs the same checks and enforces coverage thresholds. Keep Node types on the Node 24 runtime line. Review runtime major upgrades alongside `.nvmrc`, `engines`, Docker, and CI rather than merging a type-only major bump.

## Adding a tool

1. Add the client method in `src/omadaClient/<area>.ts` and expose it on `OmadaClient` in `src/omadaClient/index.ts`.
2. Add `src/tools/<toolName>.ts` with a Zod input schema. Write tools use `.strict()` and set `annotations: { destructiveHint: true }`.
3. Declare the domain and access in `src/tools/definitions.ts`, then bind the registrar in `src/tools/index.ts`. Keep multi-category and resource checks in `ToolAccessPolicy`. Add the name to the independent inventory in `tests/tools/index.test.ts`. For stable object outputs, declare a Zod output schema and use `structuredResult` to preserve JSON text.
4. Add tests for the client method (the exact path and payload) and for the tool.
5. Run `yarn tools:generate` and include `docs/tool-reference.md`. Update tool counts and usage notes in both READMEs.

Endpoint paths and payloads should match the bundled Open API spec in `docs/openapi/`. For internal web UI endpoints, note in the PR how you verified the path, for example from a network capture of the controller UI.

## Commits and PRs

- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `chore:` …).
- Keep PRs focused on one behavior, with tests and docs in the same PR.
- If you tested against a live controller, say which model and firmware.
- Never include real MAC addresses, public IPs, credentials, or controller IDs in tests or docs. Use `AA-BB-CC-DD-EE-FF` and the `192.0.2.0/24` / `203.0.113.0/24` documentation ranges.

## Releasing (maintainers)

1. Run `yarn check:advisories vX.Y.Z` before preparing the release. Review [private reports and their linked patches](https://github.com/realtydev/omada-mcp/security/advisories) alongside public issues and PRs. Keep unpublished details out of public discussions, logs and commits.
2. Move the `Unreleased` notes under a dated version heading in `CHANGELOG.md` and update the comparison links. Bump `package.json`, the install examples in both READMEs, `examples/mcp.docker.json` and `docs/1.0.md`. Regenerate the reference and verify both tool counts.
3. Run the checks above and `yarn check:release vX.Y.Z`. The tagged check requires an empty `Unreleased` section, checks private advisories and prints the release notes. The untagged metadata check stays offline.
4. Merge to `main` and confirm CI passed on the merge commit. From a clean checkout of that commit, run `yarn release:authorize vX.Y.Z` to repeat the checks immediately before tagging. Only on success, run `git tag vX.Y.Z HEAD` and `git push origin vX.Y.Z`.
5. Verify the Release workflow, release notes, archive checksum and signed image digest. Coordinate advisory publication with the patch release.

### Private advisory review

Use GitHub CLI signed in to github.com as a repository admin with the `repo` OAuth scope. The check stops if it cannot verify access to unpublished reports. Do not copy your login token into Actions.

Resolve every report in triage before releasing. A draft blocks publication unless **every affected package** lists the exact planned version in its patched versions field (for example, `2.3.4` for `v2.3.4`). Confirm the fix is in the release commit before setting that field. This lets a security patch ship while the draft remains private.

Authorization writes only the commit, target and timestamp to the `RELEASE_PREFLIGHT` repository Actions variable. It expires after 30 minutes and replaces the previous authorization. Recheck if a report changes, the commit changes or the approval expires. For a manual branch image build, run `yarn release:authorize image` on the selected commit before dispatch. Branch builds require all reports to be resolved.

## Disposable controller test

With Docker running and TCP port 18043 free, run `yarn test:integration`. On shared Macs use the local workload guard, for example `agent-workload server --service omada-integration --port 18043 -- yarn test:integration`. The command starts a pinned software controller on loopback in a dedicated Docker network (192.0.2.0/28). It creates a site and SSID with disposable credentials in memory, disables controller cloud access, and runs MCP checks including a change preview. It removes its own container, anonymous volumes and network on completion. It never uses the project's controller environment file. Keep hardware checks separate for radio, PoE, gateway and Fusion behavior.
