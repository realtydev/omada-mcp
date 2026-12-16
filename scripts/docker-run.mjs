// Keep the same dotenv precedence as a source checkout, including optional local overrides.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const files = ['.env', '.env.local'].filter((file) => existsSync(file));
if (!files.length) throw new Error('Create .env or .env.local before starting Docker.');
const mounts = files.flatMap((file) => ['--mount', `type=bind,src=${resolve(file)},dst=/app/${file},readonly`]);
const result = spawnSync('docker', ['run', '--rm', '-i', ...mounts, 'ghcr.io/realtydev/omada-mcp:latest'], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
