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

1. Move the `Unreleased` notes under a dated version heading in `CHANGELOG.md` and update the comparison links. Bump `package.json`, the install examples in both READMEs, `examples/mcp.docker.json` and `docs/1.0.md`. Regenerate the reference and verify both tool counts.
2. Run the checks above and `yarn check:release vX.Y.Z` with the planned tag. The tagged check requires an empty `Unreleased` section and prints the notes that GitHub will publish.
3. Merge to `main` and confirm CI passed on the merge commit. Tag that commit with `git tag vX.Y.Z <merge-sha>` and push the tag with `git push origin vX.Y.Z`.
4. The Release workflow checks the tag and installation examples before publishing the signed container image. It then creates the GitHub release with the archive and `SHA256SUMS`. Verify the workflow, release notes, checksum and image digest.
