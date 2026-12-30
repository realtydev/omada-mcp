import { describe, expect, it, vi } from 'vitest';
import { compatibleRead, controllerHint } from '../../src/omadaClient/compatibility.js';
import { DeviceOperations } from '../../src/omadaClient/device.js';
import { findIdentity } from '../../src/omadaClient/lookup.js';
import { ReportOperations } from '../../src/omadaClient/reports.js';
import { SiteOperations } from '../../src/omadaClient/site.js';

const mac = 'AA-BB-CC-DD-EE-FF';
const day = 86400000;
const end = 1700000000000;
const missing = Object.assign(new Error('missing'), { status: 404 });
function setup() {
    const request = vi.fn();
    const ops = new ReportOperations(
        { request, ensureSuccess: (r: { result: unknown }) => r.result } as never,
        { resolveSiteId: () => 'site' } as never,
        (p, v) => '/openapi/' + v + '/c' + p
    );
    return { ops, request };
}

describe('monitoring contracts', () => {
    it('resolves a sole site or exact name without guessing between duplicates', async () => {
        const fetchPaginated = vi.fn().mockResolvedValue([
            { siteId: 'a', name: 'Home' },
            { siteId: 'b', name: 'Office' },
        ]);
        const site = new SiteOperations({ fetchPaginated } as never, (p) => p);
        expect(await site.readSite('office')).toBe('b');
        await expect(site.readSite()).rejects.toThrow('Select one');
        fetchPaginated.mockResolvedValueOnce([{ siteId: 'a', name: 'Home' }]);
        expect(await site.readSite()).toBe('a');
        expect(() => site.resolveSiteId()).toThrow();
        const rows = [
            { mac, name: 'Work', ip: '192.0.2.10' },
            { mac: 'AA-BB-CC-DD-EE-01', name: 'work' },
        ];
        const lookup = (q: string) => findIdentity(rows, q, (r) => r.mac);
        expect(lookup('aa:bb:cc:dd:ee:ff')).toEqual(rows[0]);
        expect(lookup('192.0.2.10')).toEqual(rows[0]);
        expect(() => lookup('work')).toThrow('Multiple');
    });
    it('preserves permission errors and adds documented permission names', async () => {
        const second = vi.fn();
        await expect(compatibleRead(() => Promise.reject(Object.assign(new Error('Permission denied'), { status: 404 })), second)).rejects.toThrow(
            'Permission'
        );
        expect(second).not.toHaveBeenCalled();
        expect(controllerHint('POST', '/openapi/v1/c/sites/s/report/cards', -1505, '')).toContain('Site Network Report Manager View Only');
        expect(controllerHint('POST', '/openapi/v1/c/sites/s/gateways/g/speed-test', 0, '', 403)).toContain('6.5');
        expect(controllerHint('GET', '/openapi/v1/c/sites', -44112, '', 200, true)).toContain('6.4');
        expect(controllerHint('GET', '/openapi/v1/c/sites', -44112, '', 200, false)).toBe('');
    });
    it('splits a seven-day timeline, merges shared boundaries, and preserves unknown and zero scores', async () => {
        const { request, ops } = setup();
        request.mockImplementation(async ({ params }) => ({
            result: {
                scores: [
                    { time: params.start, score: 0 },
                    { time: params.end, score: -1 },
                ],
            },
        }));
        const result = await ops.getHealthHistory({ view: 'wifi', hours: 168, end });
        expect(request).toHaveBeenCalledTimes(7);
        expect(request.mock.calls[0][0]).toMatchObject({
            method: 'GET',
            url: '/openapi/v1/c/sites/site/wifi/health/timeline',
            params: { start: end - 7 * day, end: end - 6 * day },
        });
        expect(result.scores).toHaveLength(8);
        expect(result.scores[0]).toEqual({ time: end - 7 * day, score: 0 });
        expect(result.scores.at(-1)).toEqual({ time: end });
        expect(result.collectionComplete).toBe(false);
        await expect(ops.getHealthHistory({ hours: 169 })).rejects.toThrow();
    });
    it('explains timelines that contain only timestamps or missing score markers', async () => {
        const { request, ops } = setup();
        request.mockResolvedValueOnce({ result: { scores: [{ time: end, score: -1 }] } });
        expect(await ops.getHealthHistory({ view: 'wifi', end })).toMatchObject({
            availableScores: 0,
            collectionComplete: false,
            warnings: [expect.stringContaining('without usable health scores')],
        });
    });
    it('retains partial evidence, limits detail to one day and uses a fixed v2 fallback', async () => {
        const { request, ops } = setup();
        request
            .mockRejectedValueOnce(new Error('private failure'))
            .mockResolvedValueOnce({ result: { scores: [{ time: end, score: 1 }] } })
            .mockRejectedValueOnce(missing)
            .mockResolvedValueOnce({ result: { score: 3 } });
        const result = await ops.getHealthHistory({ view: 'client', mac, hours: 48, end });
        expect(request.mock.calls[2][0]).toMatchObject({ headers: { 'api-version': 'v2' }, params: { start: end - day, end } });
        expect(request.mock.calls[3][0].url).toBe('/openapi/v2/c/sites/site/clients/' + mac + '/health/detail');
        expect(result.latestDetail).toEqual({ score: 3 });
        expect(JSON.stringify(result)).not.toContain('private failure');
        expect(result.collectionComplete).toBe(false);
    });
    it('reads incident summaries, rankings and targeted details without change calls', async () => {
        const { request, ops } = setup();
        request
            .mockResolvedValueOnce({ result: { totalRows: 1, data: [{ anomalyCode: '11', titleParams: { private: 'hidden' } }] } })
            .mockResolvedValue({ result: {} });
        const r = await ops.listIncidents({ end, category: 2, anomalyCode: '01001001' });
        expect(r).toMatchObject({ incidents: [{ anomalyCode: '11' }] });
        expect(JSON.stringify(r)).not.toContain('hidden');
        expect(request.mock.calls[0][0].params['filters.anomalyCode']).toBe('01001001');
        expect(request.mock.calls[0][0].params['filters.category']).toBe(2);
        expect(request.mock.calls[3][0]).toMatchObject({
            method: 'POST',
            url: '/openapi/v1/c/sites/site/anomaly/overview/ranking-cards',
            data: { anomalyCode: 1001001, startTime: end - day, endTime: end },
        });
        request.mockResolvedValueOnce({ result: { incidentId: 'a', status: 0, contentParams: {} } });
        expect(await ops.listIncidents({ incidentId: 'a' })).toEqual({ incident: { incidentId: 'a', status: 0 } });
        request.mockResolvedValueOnce({ result: { data: [] } }).mockResolvedValueOnce({ result: [{ status: 1 }] });
        expect(await ops.listIncidents({ mac })).toMatchObject({ health: [{ status: 1 }] });
        expect(request.mock.calls.at(-1)?.[0].url).toContain('/health/incident/' + mac);
    });
    it('reads the software controller 6.4 tab envelope without a second request', async () => {
        const { request, ops } = setup();
        request.mockResolvedValueOnce({
            result: { tabsLimited: false, reportTabVOs: [{ tabId: 'abc', name: 'Lab', cardGroupList: [{ cardList: ['overviewSummary'] }] }] },
        });
        expect(await ops.getNetworkReport({})).toEqual({ tabs: [{ tabId: 'abc', name: 'Lab', cards: ['overviewSummary'] }] });
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('uses seconds and fixed card payloads when the newer tab path returns null', async () => {
        const { request, ops } = setup();
        request
            .mockResolvedValueOnce({ result: null })
            .mockResolvedValueOnce({
                result: [{ name: 'Home', tabId: 'abc', cards: ['internet'], cardGroupList: [{ cardList: ['internet', 'network'] }] }],
            })
            .mockResolvedValueOnce({ result: { internet: {} } });
        await ops.getNetworkReport({ tab: 'Home', end });
        expect(request.mock.calls.map(([r]) => r.url.split('/').pop())).toEqual(['all-tabs', 'allTabs', 'cards']);
        expect(request.mock.calls[2][0]).toMatchObject({
            method: 'POST',
            data: {
                start: (end - day) / 1000,
                end: end / 1000,
                cards: [
                    { type: 'internet', topK: 5 },
                    { type: 'network', topK: 5 },
                ],
            },
        });
        request.mockRejectedValueOnce(Object.assign(new Error('denied'), { status: 403 }));
        await expect(ops.getNetworkReport({})).rejects.toThrow('denied');
        expect(request).toHaveBeenCalledTimes(4);
    });
    it('counts fleet devices within a page and keeps unavailable sites distinct', async () => {
        const fetchPaginated = vi
            .fn()
            .mockResolvedValueOnce([{ type: 'ap' }, { type: 'ap' }, { type: 'switch' }])
            .mockRejectedValueOnce(new Error('denied'));
        const listSites = async () => [{ siteId: 'skip' }, { siteId: 'a' }, { siteId: 'b' }];
        const ops = new DeviceOperations({ fetchPaginated } as never, { listSites, resolveSiteId: (id: string) => id } as never, (p) => p);
        expect(await ops.getFleetSummary(1)).toMatchObject({
            totalSites: 3,
            inventory: [
                { siteId: 'a', devices: 3, byType: { ap: 2, switch: 1 } },
                { siteId: 'b', status: 'unavailable' },
            ],
        });
        expect(fetchPaginated).toHaveBeenCalledWith('/sites/a/devices', {}, undefined, { maxRecords: 1000 });
    });
    it('reads alternate firmware routes and projects only audit metadata', async () => {
        const { request, ops } = setup();
        request.mockRejectedValueOnce(missing).mockResolvedValue({ result: { data: [] } });
        expect(await ops.getFirmwareOverview()).toMatchObject({ inventory: { data: [] }, warnings: [] });
        expect(request.mock.calls[1][0]).toMatchObject({
            url: '/openapi/v1/c/upgrade/overview/firmwares',
            params: { channel: 0, page: 1, pageSize: 50 },
        });
        request.mockResolvedValueOnce({ result: { totalRows: 1, data: [{ time: end, oldValue: 'secret', newValue: 'secret' }] } });
        expect(await ops.listControllerAudit({})).toEqual({ page: 1, totalRows: 1, events: [{ time: end }] });
    });
});
