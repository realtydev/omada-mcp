import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it.each([
    [fileURLToPath(new URL('../examples/omada.env.example', import.meta.url)), 'Invalid environment configuration'],
    [join(tmpdir(), 'omada-startup-missing.env'), 'Cannot read OMADA_ENV_FILE'],
])('keeps startup diagnostics off MCP stdout for %s', (envFile, diagnostic) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OMADA_') && !key.startsWith('MCP_')));
    const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../src/index.ts', import.meta.url))], {
        cwd: tmpdir(),
        env: {
            ...env,
            OMADA_ENV_FILE: envFile,
            OMADA_BASE_URL: 'invalid',
            MCP_SERVER_LOG_LEVEL: 'info',
        },
        encoding: 'utf8',
        timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(diagnostic);
});
