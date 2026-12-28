import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = mkdtempSync(join(tmpdir(), 'omada-release-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const image = 'ghcr.io/realtydev/omada-mcp:1.2.3';
const archive = 'realtydev-omada-mcp-1.2.3.tgz';
const changelog = '## [Unreleased]\n\n## [1.2.3] - 2026-12-10\n\nNew features\n\n## [1.2.2] - 2026-12-01\n\nOld fixes';
function run(files: Record<string, string> = {}, tag?: string) {
    for (const dir of ['docs', 'examples']) mkdirSync(join(root, dir), { recursive: true });
    for (const [name, value] of Object.entries({
        'package.json': JSON.stringify({ version: '1.2.3' }),
        'CHANGELOG.md': changelog,
        'README.md': `npm install -g --ignore-scripts https://github.com/realtydev/omada-mcp/releases/download/v1.2.3/${archive}`,
        'docs/1.0.md': archive,
        'examples/mcp.docker.json': JSON.stringify({ mcpServers: { omada: { args: ['run', image] } } }),
        'README.Docker.md': image,
        ...files,
    }))
        writeFileSync(join(root, name), value);
    return spawnSync(process.execPath, [resolve('scripts/check-release.mjs'), ...(tag ? [tag] : [])], { cwd: root, encoding: 'utf8' });
}

describe('release metadata', () => {
    it('emits only the newest section and rejects a tag for another version', () => {
        expect(run({}, 'v1.2.3').stdout.trim()).toBe('New features');
        expect(run({}, 'v1.2.4').status).toBe(1);
    });

    it('allows pending notes during development but blocks publishing them', () => {
        const files = { 'CHANGELOG.md': changelog.replace('[Unreleased]', '[Unreleased]\nPending') };
        expect(run(files).status).toBe(0);
        expect(run(files, 'v1.2.3').status).toBe(1);
    });

    it.each([
        ['CHANGELOG.md', changelog.replace('1.2.3', '1.2.30')],
        ['CHANGELOG.md', changelog.replace('New features', '')],
        ['README.md', 'old instructions'],
        ['docs/1.0.md', 'old archive'],
        ['README.Docker.md', `${image}\n${image}0`],
        ['examples/mcp.docker.json', JSON.stringify({ mcpServers: { omada: { args: ['run', 'old'] } } })],
    ])('rejects a stale or incomplete %s', (name, value) => {
        expect(run({ [name]: value }).status).toBe(1);
    });
});
