import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApLoadBalanceOperations } from '../../src/omadaClient/apLoadBalance.js';
import type { RequestHandler } from '../../src/omadaClient/request.js';
import type { SiteOperations } from '../../src/omadaClient/site.js';

const mac = 'aa:bb:cc:dd:ee:ff';
const path = '/openapi/v1/controller/sites/site/aps/AA-BB-CC-DD-EE-FF/load-balance';
const initial = { rssiEnable2g: false, threshold2g: -95, rssiEnable5g: false, threshold5g: -95, maxClientsEnable5g: false, maxClients5g: 1 };
const ok = (result: unknown) => ({ errorCode: 0, result });
const changes = { rssiEnable: true, threshold: -72, maxClientsEnable: true, maxClients: 40 };

describe('AP load balancing', () => {
    let data: Record<string, unknown>;
    const read = vi.fn(async () => ok(data));
    const write = vi.fn(({ data: body }: { data: Record<string, unknown> }, _retry: boolean) => {
        data = body;
        return Promise.resolve(ok(null));
    });
    const handler = { get: read, request: write, ensureSuccess: ({ result }: ReturnType<typeof ok>) => result } as unknown as RequestHandler;
    const sites = { resolveSiteId: (id?: string) => id ?? 'site' } as SiteOperations;
    const operations = new ApLoadBalanceOperations(handler, sites, (value) => `/openapi/v1/controller${value}`);

    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        data = { ...initial };
    });
    afterEach(() => vi.useRealTimers());

    it('previews flags and values separately and preserves fields outside the target band', async () => {
        data.unknownControllerField = 'do not echo';
        data.enable = true;
        const preview = await operations.setApLoadBalance(mac, '5g', changes);
        expect(preview).toMatchObject({
            dryRun: true,
            written: false,
            changes: expect.arrayContaining([
                { field: 'rssiEnable', before: false, after: true },
                { field: 'threshold', before: -95, after: -72 },
            ]),
        });
        expect('requestBody' in preview && preview.requestBody).toEqual({
            ...initial,
            enable: true,
            rssiEnable5g: true,
            threshold5g: -72,
            maxClientsEnable5g: true,
            maxClients5g: 40,
        });
        expect(read).toHaveBeenCalledWith(path);
        expect(write).not.toHaveBeenCalled();
    });

    it('writes once without replay, verifies the full configuration, and skips an identical request', async () => {
        const applied = await operations.setApLoadBalance(mac, '5g', changes, undefined, false);
        expect(write).toHaveBeenCalledExactlyOnceWith({ method: 'PATCH', url: path, data }, false);
        expect(applied).toMatchObject({ written: true, verification: { status: 'verified', attempts: 1 } });
        expect(await operations.setApLoadBalance(mac, '5g', changes, undefined, false)).toMatchObject({ written: false, changes: [] });
        expect(write).toHaveBeenCalledTimes(1);
    });

    it('reports a silently ignored toggle and a sibling-band change independently', async () => {
        write.mockImplementationOnce(({ data: body }) => {
            data = { ...body, rssiEnable5g: false, threshold2g: -80 };
            return Promise.resolve(ok(null));
        });
        const result = operations.setApLoadBalance(mac, '5g', changes, undefined, false);
        await vi.runAllTimersAsync();
        await expect(result).resolves.toMatchObject({
            verification: { status: 'mismatch', mismatchedFields: ['rssiEnable5g'], unexpectedChanges: ['threshold2g'] },
        });
        expect(write).toHaveBeenCalledTimes(1);
    });

    it('reconciles a lost acknowledgement without replaying the PATCH', async () => {
        write.mockImplementationOnce(({ data: body }) => {
            data = body;
            return Promise.reject(new Error('Connection closed'));
        });
        expect(await operations.setApLoadBalance(mac, '5g', changes, undefined, false)).toMatchObject({
            written: 'unknown',
            verification: { status: 'verified' },
        });
        expect(write).toHaveBeenCalledTimes(1);
    });

    it('refuses preflight drift, unsupported fields, and setting a threshold while RSSI filtering is off', async () => {
        await expect(operations.setApLoadBalance(mac, '6g', { rssiEnable: true })).rejects.toThrow('does not report');
        await expect(operations.setApLoadBalance(mac, '5g', { threshold: -75 })).rejects.toThrow('Enable the RSSI threshold');
        read.mockResolvedValueOnce(ok(initial)).mockResolvedValueOnce(ok({ ...initial, threshold2g: -90 }));
        await expect(operations.setApLoadBalance(mac, '5g', changes, undefined, false)).rejects.toThrow('changed during preflight');
        expect(write).not.toHaveBeenCalled();
    });

    it('maps the first 5 GHz band to alternative controller field names when advertised', async () => {
        data = { rssiEnable5g1: false, threshold5g1: -90 };
        expect((await operations.getApLoadBalance(mac))['5g']).toEqual({ rssiEnable: false, threshold: -90 });
        expect(await operations.setApLoadBalance(mac, '5g', { rssiEnable: true, threshold: -75 })).toMatchObject({
            requestBody: { rssiEnable5g1: true, threshold5g1: -75 },
        });
    });
});
