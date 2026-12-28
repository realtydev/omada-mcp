import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OperationCatalog } from '../../src/discovery/catalog.js';
import { executeDiscoveredOperation } from '../../src/discovery/execute.js';
import { GenericOperations } from '../../src/omadaClient/generic.js';
import { NetworkOperations } from '../../src/omadaClient/network.js';
import { RequestHandler } from '../../src/omadaClient/request.js';
import { logger } from '../../src/utils/logger.js';
import { redactToolOutput } from '../../src/utils/toolSecrets.js';

const catalog = new OperationCatalog(JSON.parse(readFileSync(new URL('../../docs/openapi/00-all.json', import.meta.url), 'utf8')), 'bundled');
const ddns = {
    service: 0,
    status: false,
    interfacePortId: 'wan-a',
    username: 'user',
    password: 'submitted-ddns-password',
    domainName: 'device.example.com',
    interval: { updateInterval: 1 },
};
const nat = { name: 'Static rule', status: true, interfaceIds: ['wan-b', 'wan-a'], internalIp: '192.0.2.2', externalIp: '198.51.100.2', dmz: false };
const template = 'https://ddns.example.com/update?user=[USERNAME]&password=[PASSWORD]&host=[DOMAIN]';
const wanPort = (portId: string, protoType: number) => ({ portId, wanPortIpv4Setting: { protoType } });
const internet = { siteId: 'site', wanPortSettings: [wanPort('wan-a', 0), wanPort('wan-b', 0)] };
type Row = Record<string, unknown>;

function asDdnsRow(body: Row) {
    const { interval, ...config } = body;
    return { domainName: '', updateUrl: '', ...config, ...(interval as Row), password: 'controller-ddns-password' };
}

function fixture(options: { rows?: Row[]; internet?: unknown; lost?: boolean; rejection?: Error } = {}) {
    let rows = structuredClone(options.rows ?? []);
    const request = {
        request: vi.fn((config, _retry?: boolean) => {
            if (config.method === 'GET') {
                if (config.url.endsWith('/internet')) return { errorCode: 0, result: options.internet ?? internet };
                if (options.rejection) return { errorCode: -1, msg: options.rejection.message };
                return { errorCode: 0, result: { data: rows, totalRows: rows.length, currentPage: 1 } };
            }
            const data = config.url.includes('/ddns')
                ? asDdnsRow(config.data ?? {})
                : config.data
                  ? { ...config.data, interfaceIds: [...config.data.interfaceIds].sort() }
                  : {};
            if (config.method === 'POST') rows = [...rows, { ...data, id: 'new' }];
            else if (config.method === 'DELETE') rows = rows.filter((row) => !config.url.endsWith(`/${row.id}`));
            else rows = rows.map((row) => (config.url.endsWith(`/${row.id}`) ? { ...row, ...data } : row));
            if (options.lost) throw new Error('connection lost after applying');
            return { errorCode: 0, result: config.method === 'POST' && config.url.endsWith('/ddns') ? { id: 'new' } : undefined };
        }),
        ensureSuccess: vi.fn((response) => {
            if (options.rejection) throw options.rejection;
            return response.result;
        }),
    };
    const run = (operationId: string, body?: unknown, params = {}, dryRun?: boolean) =>
        executeDiscoveredOperation(
            catalog,
            request as unknown as RequestHandler,
            { operationId, body, params, dryRun },
            { omadacId: 'controller', siteId: 'site', readOnly: false }
        );
    const writes = () => request.request.mock.calls.filter(([config]) => config.method !== 'GET');
    return { request, run, writes };
}

describe('gateway ACL list guidance', () => {
    it.each([-1, -2])('handles controller code %s on discovery and the Open API fallback', async (errorCode) => {
        const rejection = Object.assign(new Error('Controller rejected the request'), { errorCode });
        const f = fixture({ rejection });
        const fetchPaginated = vi.fn().mockRejectedValue(rejection);
        const network = new NetworkOperations({ fetchPaginated } as never, { resolveSiteId: () => 'site' } as never, (path) => path);
        const message = errorCode === -1 ? /Controller rejected.*no state mode/ : /^Controller rejected the request$/;
        await expect(f.run('getOsgAclList')).rejects.toMatchObject({ message: expect.stringMatching(message), cause: rejection });
        const fallback = network.listFirewallAcls();
        if (errorCode === -1) await expect(fallback).rejects.toMatchObject({ message: expect.stringMatching(message), errorCode, cause: rejection });
        else await expect(fallback).rejects.toBe(rejection);
        expect(fetchPaginated).toHaveBeenCalledExactlyOnceWith('/sites/site/acls/osg-acls');
        expect(f.writes()).toHaveLength(0);
    });
});

describe('managed dynamic DNS', () => {
    it('previews without I/O, rejects masked credentials and hides passwords returned by the controller', async () => {
        const f = fixture({ rows: [{ ...asDdnsRow(ddns), id: 'existing' }] });
        const preview = await f.run('createDdns', ddns);
        expect(preview).toMatchObject({ dryRun: true, written: false, request: { body: { password: '[redacted]' } } });
        expect(JSON.stringify(preview)).not.toContain(ddns.password);
        for (const password of ['*****', '[redacted]']) {
            await expect(f.run('createDdns', { ...ddns, password }, {}, false)).rejects.toThrow('unmasked DDNS password');
        }
        expect(f.request.request).not.toHaveBeenCalled();
        const grid = await f.run('getDdnsGrid');
        expect(grid.result).toMatchObject({ data: [{ password: '[redacted]' }] });
        expect(JSON.stringify(grid)).not.toContain('controller-ddns-password');
        const generic = new GenericOperations(f.request as never, (path) => `/openapi/v1/controller${path}`);
        const raw = await generic.genericApiCall('GET', '/sites/site/setting/service/ddns', 'v1', undefined, { page: 1, pageSize: 10 });
        expect(raw).toMatchObject({ result: { data: [{ password: '[redacted]' }] } });
    });

    it('hides secrets embedded in custom update URLs from reads and previews', async () => {
        const updateUrl = `${template}&token=embedded-ddns-token`;
        const custom = { ...ddns, service: 4, updateUrl };
        const f = fixture({ rows: [{ ...asDdnsRow(custom), id: 'existing' }] });
        const generic = new GenericOperations(f.request as never, (path) => `/openapi/v1/controller${path}`);
        const outputs = [
            await f.run('createDdns', custom),
            await f.run('getDdnsGrid'),
            await generic.genericApiCall('GET', '/sites/site/setting/service/ddns', 'v1'),
            redactToolOutput(await f.run('getDdnsGridTemplate', undefined, { siteTemplateId: 'template', page: 1, pageSize: 10 })),
        ];
        for (const output of outputs) {
            expect(JSON.stringify(output)).toContain('"updateUrl":"[redacted]"');
            expect(JSON.stringify(output)).not.toContain('embedded-ddns-token');
        }
    });

    it('creates, updates and deletes with readback while keeping the submitted password unverified', async () => {
        const f = fixture();
        const unidentified = {
            written: true,
            verified: false,
            notVerifiedFields: ['password'],
            verification: { status: 'unknown', resourceId: 'new', attempts: 1 },
        };
        await expect(f.run('createDdns', ddns, {}, false)).resolves.toMatchObject(unidentified);
        await expect(f.run('createDdns', { ...ddns, domainName: ddns.domainName.toUpperCase() }, {}, false)).rejects.toThrow('matching DDNS entry');
        const { domainName, ...update } = ddns;
        await expect(f.run('modifyDdns', { ...update, status: true }, { ddnsId: 'new' }, false)).resolves.toMatchObject(unidentified);
        expect(f.writes()[1][0].data).toMatchObject({ domainName, password: ddns.password, status: true });
        await expect(f.run('deleteDdns', undefined, { ddnsId: 'new' }, false)).resolves.toMatchObject({ written: true, verified: true });
        await expect(f.run('deleteDdns', undefined, { ddnsId: 'new' }, false)).resolves.toMatchObject({ written: false, verified: true });
        expect(f.writes().map(([config, retry]) => [config.method, retry])).toEqual([
            ['POST', false],
            ['PATCH', false],
            ['DELETE', false],
        ]);
    });

    it('will not change the shared custom update URL while a sibling depends on it', async () => {
        const saved = { ...ddns, service: 4, updateUrl: template, interval: { customInterval: 30 } };
        const f = fixture({ rows: [{ ...asDdnsRow(saved), id: 'existing' }] });
        const additional = { ...saved, domainName: 'other.example.com' };
        await expect(f.run('createDdns', { ...additional, updateUrl: 'https://ddns.example.com/update' }, {}, false)).rejects.toThrow('placeholders');
        await expect(f.run('createDdns', { ...additional, updateUrl: template.replace('ddns.', 'other.') }, {}, false)).rejects.toThrow('shared');
        expect(f.writes()).toHaveLength(0);
        await expect(f.run('createDdns', additional, {}, false)).resolves.toMatchObject({
            written: true,
            verification: { resourceId: 'new', attempts: 1 },
        });
        expect(f.writes()).toHaveLength(1);
    });

    it('preserves an omitted custom update URL without exposing it', async () => {
        const updateUrl = `${template}&token=embedded-ddns-token`;
        const saved = { ...ddns, service: 4, updateUrl };
        const f = fixture({ rows: [{ ...asDdnsRow(saved), id: 'existing' }] });
        const { updateUrl: _omitted, ...update } = saved;
        const result = await f.run('modifyDdns', { ...update, status: true }, { ddnsId: 'existing' }, false);
        expect(result).toMatchObject({ written: true, verification: { resourceId: 'existing' } });
        expect(f.writes()[0][0].data).toMatchObject({ updateUrl, status: true });
        expect(JSON.stringify(result)).not.toContain('embedded-ddns-token');
    });

    it('reads back a lost acknowledgement without replaying the mutation', async () => {
        const f = fixture({ lost: true });
        await expect(f.run('createDdns', ddns, {}, false)).resolves.toMatchObject({
            written: 'unknown',
            verified: false,
            verification: { resourceId: 'new', attempts: 1 },
        });
        expect(f.writes()).toHaveLength(1);
    });
});

describe('site-template update URL', () => {
    const secretUrl = `${template}&token=embedded-ddns-token`;
    const body = { errorCode: -1, msg: `Rejected ${secretUrl}`, result: secretUrl };
    const levels = ['debug', 'info', 'warn', 'error'] as const;

    /** Uses the real request handler and Axios instance; only the HTTP adapter and authentication are mocked. */
    function client(...responses: { status: number; data: unknown }[]) {
        const adapter = vi.fn((config: InternalAxiosRequestConfig) => {
            const { status, data } = responses[Math.min(adapter.mock.calls.length, responses.length) - 1];
            const response = { status, statusText: '', headers: { 'content-type': 'application/json' }, config, data: structuredClone(data) };
            return status < 400
                ? Promise.resolve(response)
                : Promise.reject(new AxiosError(`Request failed with status code ${status}`, undefined, config, undefined, response));
        });
        const auth = { mode: 'oauth', getAuthHeaders: vi.fn().mockResolvedValue({}), clearToken: vi.fn() };
        const request = new RequestHandler(axios.create({ adapter }), auth as never);
        const reads = {
            discovery: async () =>
                (
                    await executeDiscoveredOperation(
                        catalog,
                        request,
                        { operationId: 'getGlobalDdnsUpdateUrlTemplate', params: { siteTemplateId: 'template' } },
                        { omadacId: 'controller', siteId: 'site', readOnly: false }
                    )
                ).result,
            generic: () =>
                new GenericOperations(request, (path) => `/openapi/v1/controller${path}`).genericApiCall(
                    'GET',
                    '/sitetemplates/template/setting/service/ddns/update-url',
                    'v1'
                ),
        };
        return { adapter, reads };
    }

    function captureLogs() {
        const spies = levels.map((level) => vi.spyOn(logger, level).mockImplementation(() => undefined));
        return () =>
            inspect(
                spies.flatMap((spy) => spy.mock.calls),
                { depth: null }
            );
    }

    function expectNoSecret(value: unknown) {
        const text = typeof value === 'string' ? value : inspect(value, { depth: null, showHidden: true });
        expect(text).not.toContain('ddns.example.com');
        expect(text).not.toContain('embedded-ddns-token');
    }

    afterEach(() => vi.restoreAllMocks());

    it.each(['discovery', 'generic'] as const)('is masked in %s results and logs', async (route) => {
        const logs = captureLogs();
        const { reads } = client({ status: 200, data: { errorCode: 0, msg: 'Success.', result: secretUrl } });

        const result = await reads[route]();

        expect(result).toEqual(route === 'discovery' ? '[redacted]' : { errorCode: 0, msg: 'Success.', result: '[redacted]' });
        expect(logs()).toContain('Omada response payload');
        expect(logs()).toContain('[redacted]');
        expectNoSecret(logs());
    });

    it.each(
        (['discovery', 'generic'] as const).flatMap((route) => [
            { route, name: 'an HTTP error', status: 500, data: body },
            { route, name: 'an HTTP error without a message', status: 500, data: { errorCode: -1, result: secretUrl } },
            { route, name: 'a plain-text HTTP error', status: 500, data: `Failed for ${secretUrl}` },
        ])
    )('is masked in the $route error and logs for $name', async ({ route, status, data }) => {
        const logs = captureLogs();
        const { reads } = client({ status, data });

        const error = await reads[route]().catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toContain('HTTP 500');
        expect(logs()).toContain('Omada error response payload');
        expectNoSecret(error);
        expectNoSecret(logs());
    });

    it('is masked when the controller reports an error with HTTP 200', async () => {
        const logs = captureLogs();
        const { reads } = client({ status: 200, data: body });

        const error = await reads.discovery().catch((reason: unknown) => reason);

        expect(error).toBeInstanceOf(Error);
        expectNoSecret(error);
        expectNoSecret(await reads.generic());
        expectNoSecret(logs());
    });

    it('is masked when an expired session is renewed and the read is retried', async () => {
        const logs = captureLogs();
        const { adapter, reads } = client({ status: 401, data: body }, { status: 200, data: { errorCode: 0, result: secretUrl } });

        await expect(reads.discovery()).resolves.toBe('[redacted]');
        expect(adapter).toHaveBeenCalledTimes(2);
        expectNoSecret(logs());
    });
});

describe('managed one-to-one NAT', () => {
    it('qualifies static WAN ports, accepts order-independent readback and removes an existing rule', async () => {
        const f = fixture();
        await expect(f.run('createOtoNat', nat)).resolves.toMatchObject({ dryRun: true, written: false });
        expect(f.request.request).not.toHaveBeenCalled();
        await expect(f.run('createOtoNat', nat, {}, false)).resolves.toMatchObject({
            written: true,
            verified: true,
            verification: { resourceId: 'new' },
        });
        await expect(f.run('modifyOtoNat', nat, { otonatId: 'new' }, false)).resolves.toMatchObject({ written: false, verified: true });
        await expect(f.run('modifyOtoNat', { ...nat, dmz: true }, { otonatId: 'new' }, false)).resolves.toMatchObject({
            written: true,
            verified: true,
        });
        await expect(f.run('deleteOtoNat', undefined, { otonatId: 'new' }, false)).resolves.toMatchObject({ written: true, verified: true });
        expect(f.request.request.mock.calls.filter(([config]) => config.url.endsWith('/internet'))).toHaveLength(2);
        expect(f.writes().map(([config, retry]) => [config.method, retry])).toEqual([
            ['POST', false],
            ['PUT', false],
            ['DELETE', false],
        ]);
    });

    it.each([
        [{ ...internet, siteId: 'other' }, 'selected site'],
        [{ ...internet, wanPortSettings: [wanPort('wan-a', 0)] }, 'static IPv4'],
        [{ ...internet, wanPortSettings: [wanPort('wan-a', 0), wanPort('wan-b', 1)] }, 'static IPv4'],
        [{ ...internet, wanPortSettings: [wanPort('wan-a', 0), wanPort('wan-a', 0)] }, 'ambiguous'],
    ])('rejects missing, dynamic, ambiguous or wrong-site WAN settings', async (settings, reason) => {
        const f = fixture({ internet: settings });
        await expect(f.run('createOtoNat', nat, {}, false)).rejects.toThrow(reason);
        expect(f.writes()).toHaveLength(0);
    });

    it('blocks malformed inputs and unguarded writes without HTTP', async () => {
        const f = fixture();
        await expect(f.run('createOtoNat', { ...nat, interfaceIds: ['wan-a', 'wan-a'] }, {}, false)).rejects.toThrow('unique WAN port IDs');
        const generic = new GenericOperations(f.request as never, (path) => `/openapi/v1/controller${path}`);
        await expect(generic.genericApiCall('POST', '/sites/site/nat/one-to-one-nat', 'v1', nat)).rejects.toThrow('executeApiOperation');
        await expect(generic.genericApiCall('PATCH', '/sites/site/setting/service/ddns/existing', 'v1', ddns)).rejects.toThrow('executeApiOperation');
        expect(f.request.request).not.toHaveBeenCalled();
    });
});
