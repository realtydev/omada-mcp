// Run from the repo root. With a tag, emit only that release's notes for GitHub.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');
const { version } = JSON.parse(read('package.json'));
const tag = process.argv[2];
assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
if (tag !== undefined) assert.equal(tag, `v${version}`, 'Release tag must match package.json');

const [, unreleased, latest] = read('CHANGELOG.md').split(/^## \[/m);
assert.match(unreleased, /^Unreleased\]$/m);
if (tag !== undefined) assert.equal(unreleased.trim(), 'Unreleased]', 'Move outstanding notes into the release section before tagging');
const [heading, ...body] = latest.trim().split('\n');
assert.equal(heading.split(']')[0], version, 'Latest changelog release must match package.json');
assert.match(heading, /\] - \d{4}-\d{2}-\d{2}$/);
const notes = body.join('\n').trim();
assert.ok(notes, 'Release notes cannot be empty');

const archive = `realtydev-omada-mcp-${version}.tgz`;
const url = `https://github.com/realtydev/omada-mcp/releases/download/v${version}/${archive}`;
assert.ok(read('README.md').includes(`npm install -g --ignore-scripts ${url}`), 'Update the quick-start download URL in README.md');
assert.ok(read('docs/1.0.md').includes(archive), 'Update the archive example in docs/1.0.md');

const image = `ghcr.io/realtydev/omada-mcp:${version}`;
const { args } = JSON.parse(read('examples/mcp.docker.json')).mcpServers.omada;
assert.equal(args.at(-1), image, 'Update examples/mcp.docker.json');
const pinned = read('README.Docker.md').match(/ghcr\.io\/realtydev\/omada-mcp:\d[\w.-]*/g);
assert.ok(
    pinned?.every((value) => value === image),
    'Update all versioned image examples in README.Docker.md'
);

console.log(tag === undefined ? `Release metadata agrees with v${version}.` : notes);
