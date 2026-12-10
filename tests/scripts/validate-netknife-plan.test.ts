import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const directories: string[] = [];
const command = 'scripts/validate-netknife-plan.ts';
const valid = { format: 'netknife-omada/1', kind: 'plan', aps: [{ name: 'Downstairs', radios: { '5g': { channel: 36 } } }] };

function runPlan(data: unknown) {
    const folder = mkdtempSync(join(tmpdir(), 'omada-netknife-'));
    directories.push(folder);
    const input = join(folder, 'plan.json');
    writeFileSync(input, JSON.stringify(data));
    return spawnSync(process.execPath, ['--import', 'tsx', command, input], { encoding: 'utf8' });
}

afterEach(() => {
    for (const folder of directories.splice(0)) rmSync(folder, { recursive: true });
});

describe('NetKnife offline validator', () => {
    it('accepts a valid file and prints compiler warnings without needing a controller', () => {
        const result = runPlan({ ...valid, warnings: [{ text: 'Review co-channel occupancy' }] });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('Valid netknife-omada/1 plan for 1 APs.');
        expect(result.stdout).toContain('Review co-channel occupancy');
    });

    it('rejects an invalid RSSI request and reports usage on missing input', () => {
        const invalid = runPlan({ ...valid, aps: [{ name: 'Downstairs', loadBalance: { '5g': { rssiEnable: true, threshold: '-70' } } }] });
        expect(invalid.status).toBe(1);
        expect(invalid.stderr).toContain('threshold');
        const noFile = spawnSync(process.execPath, ['--import', 'tsx', command], { encoding: 'utf8' });
        expect(noFile.status).toBe(2);
    });
});
