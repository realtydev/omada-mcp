import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AxiosInstance } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COOLDOWN_MS } from '../../src/discovery/cache.js';
import { DiscoveryOperations } from '../../src/omadaClient/discovery.js';
import type { RequestHandler } from '../../src/omadaClient/request.js';
import { operationSearchOutput } from '../../src/tools/outputSchemas.js';

const document = { openapi: '3.0.1', paths: { '/openapi/v1/{omadacId}/sites': { get: { operationId: 'fixtureSites', responses: {} } } } };
const config = { baseUrl: 'https://private.invalid', omadacId: 'private-controller', strictSsl: true };
let root: string;
let directory: string;
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'omada-catalog-'));
    directory = join(root, 'omada-mcp');
    vi.stubEnv('XDG_CACHE_HOME', root);
});
afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
});

function fixture() {
    const info = vi.fn().mockResolvedValue({ data: { errorCode: 0, result: { controllerVer: '6.4.0.53', apiVer: '3' } } });
    const docs = vi.fn().mockResolvedValue({ data: document });
    const get = vi.fn((path: string) => (path === '/api/info' ? info() : docs(path)));
    const create = (apiSpec?: 'auto' | 'bundled' | 'live', overrides = {}) =>
        new DiscoveryOperations({} as RequestHandler, { get } as unknown as AxiosInstance, { ...config, apiSpec, ...overrides });
    return { info, docs, create, get };
}

describe('controller documentation cache', () => {
    it('starts offline, warns before live refresh, then reuses a checked snapshot across sessions', async () => {
        const { create, get, docs } = fixture();
        const first = create();
        expect(await first.searchApiOperations()).toMatchObject({
            source: 'bundled',
            discoveryDiagnostics: { mode: 'auto', cache: 'miss', attempts: [] },
        });
        expect(await first.refreshApiCatalog()).toMatchObject({ status: 'confirmation_required', warning: expect.stringMatching(/memory/) });
        expect(get).not.toHaveBeenCalled();
        const [a, b] = await Promise.all([first.refreshApiCatalog(true), first.refreshApiCatalog(true)]);
        expect(a).toEqual(b);
        expect(a).toMatchObject({
            status: 'refreshed',
            current: { source: 'live' },
            discoveryDiagnostics: { cache: 'stored', controllerVersion: '6.4.0.53' },
        });
        const second = create('auto');
        const result = await second.searchApiOperations();
        expect(operationSearchOutput.parse(result)).toMatchObject({
            source: 'cached',
            operations: [{ operationId: 'fixtureSites' }],
            discoveryDiagnostics: { cache: 'hit', savedAt: expect.any(Number), attempts: [] },
        });
        expect(await second.describeApiOperation('fixtureSites')).toMatchObject({ source: 'cached' });
        expect(docs).toHaveBeenCalledExactlyOnceWith('/v3/api-docs/00%20All');
        expect(get).toHaveBeenCalledWith('/api/info', { maxRedirects: 0, timeout: 5000, maxContentLength: 262144 });
        const files = await readdir(directory);
        expect(files).toHaveLength(1);
        const path = join(directory, files[0]);
        expect(await readFile(path, 'utf8')).not.toMatch(/private-controller|private.invalid/);
        if (process.platform !== 'win32') {
            expect((await stat(path)).mode & 0o777).toBe(0o600);
            expect((await stat(directory)).mode & 0o777).toBe(0o700);
        }
    });

    it('keeps bundled offline and isolates other controller identities and TLS policies', async () => {
        const { create, get } = fixture();
        await create('live').getCatalog();
        get.mockClear();
        const local = create('bundled');
        expect((await local.getCatalog()).source).toBe('bundled');
        expect(await local.refreshApiCatalog(true)).toMatchObject({ status: 'refreshed', current: { source: 'bundled' } });
        for (const other of [{ omadacId: 'another' }, { baseUrl: 'https://other.invalid' }, { strictSsl: false }, { mspId: 'another' }]) {
            expect((await create('auto', other).getCatalog()).source).toBe('bundled');
        }
        expect(get).not.toHaveBeenCalled();
    });

    it.each([
        [{ controllerVersion: '6.5.0.1' }, 'version_changed'],
        [{ apiVer: '3' }, 'version_unavailable'],
        [{ errorCode: 1, result: { version: '6.4.0.53' } }, 'version_unavailable'],
        [{ controllerVer: 'secret/path' }, 'version_unavailable'],
    ])('rejects stale schemas on disk and in memory for metadata %j', async (data, cache) => {
        const { create, info, docs } = fixture();
        await create('live').getCatalog();
        const running = create();
        expect((await running.getCatalog()).source).toBe('cached');
        info.mockResolvedValue({ data });
        for (const client of [running, create()]) {
            expect(await client.searchApiOperations()).toMatchObject({ source: 'bundled', discoveryDiagnostics: { cache } });
        }
        expect(docs).toHaveBeenCalledOnce();
    });

    it('persists a failed scan cooldown for both modes and allows a confirmed retry after expiry', async () => {
        const { create, docs } = fixture();
        const start = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(start);
        docs.mockRejectedValueOnce({ code: 'ETIMEDOUT', message: 'private-error' });
        const client = create();
        const retryAt = start + COOLDOWN_MS;
        expect(await client.refreshApiCatalog(true)).toMatchObject({ status: 'failed', discoveryDiagnostics: { retryAt, cooldownPersisted: true } });
        const next = create();
        expect(await next.searchApiOperations()).toMatchObject({ source: 'bundled', discoveryDiagnostics: { retryAt } });
        expect(await next.refreshApiCatalog(true)).toMatchObject({ status: 'failed', discoveryDiagnostics: { retryAt, attempts: [] } });
        await expect(create('live').getCatalog()).rejects.toMatchObject({ diagnostics: { retryAt, attempts: [] } });
        expect(docs).toHaveBeenCalledOnce();
        vi.spyOn(Date, 'now').mockReturnValue(retryAt);
        expect(await next.refreshApiCatalog(true)).toMatchObject({ status: 'refreshed' });
        expect(docs).toHaveBeenCalledTimes(2);
    });

    it('retains a good catalog after a failed refresh and lifts the cooldown on verified firmware change', async () => {
        const { create, info, docs } = fixture();
        await create('live').getCatalog();
        const client = create();
        const good = await client.getCatalog();
        docs.mockRejectedValueOnce({ response: { status: 503, data: 'secret' } });
        const result = await client.refreshApiCatalog(true);
        expect(result).toMatchObject({ status: 'failed', cacheRetained: true, current: { source: 'cached' } });
        expect(JSON.stringify(result)).not.toContain('secret');
        expect(await client.getCatalog()).toBe(good);
        expect(await client.searchApiOperations()).toMatchObject({ discoveryDiagnostics: { retryAt: expect.any(Number) } });
        expect((await create().getCatalog()).source).toBe('cached');
        info.mockResolvedValue({ data: { version: '6.5.0' } });
        expect(await create().refreshApiCatalog(true)).toMatchObject({ status: 'refreshed' });
        expect(docs).toHaveBeenCalledTimes(3);
    });

    it.each(['tamper', 'truncated', 'oversized', 'symlink', 'permissions'])('falls back without probing after %s', async (kind) => {
        if (process.platform === 'win32' && ['symlink', 'permissions'].includes(kind)) return;
        const { create, get } = fixture();
        await create('live').getCatalog();
        get.mockClear();
        const file = join(directory, (await readdir(directory))[0]);
        const original = await readFile(file, 'utf8');
        if (kind === 'tamper') await writeFile(file, original.replace('fixtureSites', 'otherSites'));
        if (kind === 'truncated') await writeFile(file, '{');
        if (kind === 'oversized') await writeFile(file, Buffer.alloc(17 * 1024 * 1024));
        if (kind === 'permissions') await chmod(file, 0o644);
        if (kind === 'symlink') {
            await rm(file);
            await writeFile(join(root, 'target'), original, { mode: 0o600 });
            await symlink(join(root, 'target'), file);
        }
        expect(await create().searchApiOperations()).toMatchObject({ source: 'bundled', discoveryDiagnostics: { cache: 'invalid' } });
        expect(get).not.toHaveBeenCalled();
    });

    it('keeps cooldown in memory if the directory cannot be written', async () => {
        const { create, docs } = fixture();
        await writeFile(directory, 'not a directory');
        docs.mockRejectedValueOnce({ code: 'ECONNABORTED' });
        const client = create('live');
        await expect(client.getCatalog()).rejects.toMatchObject({ diagnostics: { cooldownPersisted: false } });
        expect(await client.refreshApiCatalog(true)).toMatchObject({ status: 'failed', discoveryDiagnostics: { attempts: [] } });
        expect(docs).toHaveBeenCalledOnce();
    });

    it('prevents a live scan if the controller is already timing out or its build cannot be checked', async () => {
        const { create, info, docs } = fixture();
        info.mockRejectedValueOnce({ code: 'ETIMEDOUT' });
        expect(await create('live').refreshApiCatalog(true)).toMatchObject({
            status: 'failed',
            discoveryDiagnostics: { attempts: [{ stage: 'metadata', status: 'failed', reason: 'timeout' }] },
        });
        info.mockResolvedValue({ data: { apiVer: '3' } });
        expect(await create().refreshApiCatalog(true)).toMatchObject({
            status: 'failed',
            discoveryDiagnostics: { cache: 'version_unavailable' },
        });
        expect(docs).not.toHaveBeenCalled();
    });

    it('preserves a saved snapshot when a failed refresh is the first call after restart', async () => {
        const { create, docs } = fixture();
        await create('live').getCatalog();
        docs.mockRejectedValueOnce({ response: { status: 500 } });
        const next = create();
        expect(await next.refreshApiCatalog(true)).toMatchObject({
            status: 'failed',
            cacheRetained: true,
            current: { source: 'cached' },
        });
        expect((await next.getCatalog()).source).toBe('cached');
        expect(docs).toHaveBeenCalledTimes(2);
    });

    it('does not mistake a concurrent firmware check for a confirmed refresh', async () => {
        const { create, docs } = fixture();
        await create('live').getCatalog();
        const current = create();
        expect((await current.getCatalog()).source).toBe('cached');
        const [lookup, first, second] = await Promise.all([current.getCatalog(), current.refreshApiCatalog(true), current.refreshApiCatalog(true)]);
        expect(lookup.source).toBe('cached');
        expect(first).toMatchObject({ status: 'refreshed', current: { source: 'live' } });
        expect(second).toEqual(first);
        expect(docs).toHaveBeenCalledTimes(2);
    });
});
