import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { parse } from 'dotenv';
import { afterEach, expect, it, vi } from 'vitest';
import { loadControllers } from '../../src/controllers.js';
import { demoController } from '../../src/runtime/demo.js';
import { collectCredentials, inspectSetup, serializeCredentials } from '../../src/runtime/onboarding.js';
import { createServer } from '../../src/server/common.js';
import { collectDashboard, dashboardHtml } from '../../src/tools/getNetworkDashboard.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((f) => f()));
});
async function directory() {
    const path = await mkdtemp(join(tmpdir(), 'omada-1-'));
    cleanup.push(() => rm(path, { recursive: true, force: true }));
    return path;
}
async function session(compact = false, options: Parameters<typeof createServer>[1] = {}, demo = demoController()) {
    const server = createServer(demo.client, { ...demo.options, ...options, catalogMode: compact ? 'compact' : 'standard' });
    const client = new Client({ name: 'fixture', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    cleanup.push(
        () => client.close(),
        () => server.close()
    );
    await Promise.all([client.connect(a), server.connect(b)]);
    const raw = (name: string, args = {}) =>
        client.callTool(compact ? { name: 'callTool', arguments: { name, arguments: args } } : { name, arguments: args });
    const call = async (name: string, args = {}) => {
        const result = await raw(name, args);
        expect(result.isError, JSON.stringify(result.content).slice(0, 500)).toBeFalsy();
        return JSON.parse((result.content as { text: string }[])[0].text);
    };
    return { client, raw, call };
}
const target = { siteId: 'studio', wlanId: 'main', ssidId: 'guest' };
const edit = { ...target, ssid: { name: 'Visitor' } };
it.each([false, true])('runs offline diagnostics and guided workflows in compact=%s', async (compact) => {
    const { client, call, raw } = await session(compact);
    expect((await client.listPrompts()).prompts).toHaveLength(7);
    expect((await raw('genericApiCall')).isError).toBe(true);
    expect((await raw('listChangeHistory')).isError).toBe(true);
    const dashboard = await raw('getNetworkDashboard');
    expect(dashboard.structuredContent).toMatchObject({
        siteId: 'studio',
        devices: [{ depth: 0 }, { depth: 1 }, { depth: 2 }, { depth: 2 }],
        findings: [{ code: 'weak-signal' }],
    });
    expect(JSON.parse((dashboard.content as { text: string }[])[0].text)).toEqual(dashboard.structuredContent);
    const resource = (await client.listResources()).resources[0];
    if (!compact)
        expect((await client.listTools()).tools.find((t) => t.name === 'getNetworkDashboard')?._meta).toMatchObject({
            ui: { resourceUri: resource.uri },
        });
    const view = await client.readResource({ uri: resource.uri });
    expect(view.contents[0].text).toContain('ui/initialize');
    expect(view.contents[0].text).not.toContain('Studio gateway');
    expect(view.contents[0].mimeType).toBe('text/html;profile=mcp-app');
    const traffic = await call('getTrafficHistory');
    expect((await call('getTrafficHistory', { baseline: traffic.snapshot })).comparison).toBeDefined();
    expect((await call('diagnoseNetwork', { include: ['wan'] })).data.sections.wan.data.gateways).toHaveLength(1);
    for (const [tool, args] of Object.entries({
        diagnoseWifi: {},
        diagnoseWan: { gatewayMac: '02-00-00-00-00-01' },
        getGatewayWanStatus: { gatewayMac: '02-00-00-00-00-01' },
        diagnoseClient: { clientMac: '02-00-00-00-00-11' },
        getWifiHistory: {},
        getSwitchPortOverview: {},
        getApRadios: { apMac: '02-00-00-00-00-03' },
        getSsidList: { wlanId: 'main' },
    }))
        expect(await call(tool, args)).toBeDefined();
});
it('explains absent health and RF data and keeps channel measurements including zeros', async () => {
    const { client } = demoController();
    const diagnosis = await client.diagnoseNetwork({});
    Object.assign(diagnosis.sections, {
        nativeHealth: { status: 'partial', data: { sections: { timeline: { data: { availableScores: 0 } } } } },
        wifi: { status: 'partial', data: { aps: [{ rf: { status: 'unavailable' } }, { rf: { status: 'ok' } }] } },
    });
    vi.spyOn(client, 'diagnoseNetwork').mockResolvedValue(diagnosis);
    const history = await client.getWifiHistory({});
    Object.assign(history.sections, {
        channels: { status: 'ok', data: { channels2g: [{ channel: 1 }, { channel: 6, clientNum: 0, channelUtilization: 0 }] } },
    });
    vi.spyOn(client, 'getWifiHistory').mockResolvedValue(history);
    expect(await collectDashboard(client)).toMatchObject({
        healthScoresUnavailable: true,
        unavailableRfScans: 1,
        channels: [{ band: '2g', channel: 6, clientNum: 0, channelUtilization: 0 }],
    });
});
it('keeps partial evidence visible and escapes embedded script terminators', async () => {
    const { client } = demoController();
    vi.spyOn(client, 'getWifiHistory').mockRejectedValue(new Error('private data'));
    vi.spyOn(client, 'getSiteTopology').mockRejectedValue(new Error('private data'));
    const report = await collectDashboard(client);
    expect(report.collectionComplete).toBe(false);
    expect(report.gaps).toContain('channels');
    expect(JSON.stringify(report)).not.toContain('private data');
    expect(await dashboardHtml({ x: '</script><script>oops()' })).not.toContain('<script>oops()');
});
it.each([true, false])('records verified edits, checks drift and restores only after confirmation in compact=%s', async (compact) => {
    const historyDirectory = await directory();
    const demo = demoController();
    const { raw, call } = await session(compact, { historyDirectory }, demo);
    expect(await call('updateSsid', edit)).toMatchObject({ written: false, dryRun: true });
    expect((await call('listChangeHistory')).total).toBe(0);
    const snapshot = { siteId: 'studio', wlanId: 'main', apMac: '02-00-00-00-00-03' };
    const prior = await call('captureConfiguration', snapshot);
    const update = await call('updateSsid', { ...edit, dryRun: false });
    expect(update.verification.status).toBe('verified');
    const after = await call('captureConfiguration', snapshot);
    const diff = await call('getChangeHistory', { id: after.id, compareTo: prior.id });
    expect(diff.differences).toEqual(['ssids.guest.name · "Studio Guest" → "Visitor"']);
    const { call: reopen } = await session(compact, { historyDirectory }, demo);
    const { entries } = await reopen('listChangeHistory', { tool: 'updateSsid' });
    expect(entries).toHaveLength(1);
    const { id } = entries[0];
    expect(entries[0].reversible).toBe(true);
    expect(await reopen('getChangeHistory', { id })).toMatchObject({ before: { name: 'Studio Guest' }, after: { name: 'Visitor' } });
    expect(await reopen('rollbackHistoryChange', { id })).toMatchObject({ dryRun: true, written: false });
    expect((await call('getSsidList', { wlanId: 'main' }))[0].name).toBe('Visitor');
    expect((await call('rollbackHistoryChange', { id, dryRun: false })).verification.status).toBe('verified');
    expect((await call('getSsidList', { wlanId: 'main' }))[0].name).toBe('Studio Guest');
    await call('updateSsid', { ...target, ssid: { name: 'Third' }, dryRun: false });
    expect(JSON.stringify(await raw('rollbackHistoryChange', { id, dryRun: false }))).toContain('changed after');
    expect((await call('getSsidList', { wlanId: 'main' }))[0].name).toBe('Third');
    expect((await raw('getChangeHistory', { id: '../bad' })).isError).toBe(true);
    const scoped = await session(false, { historyDirectory, toolCategories: 'clients:r' });
    expect((await scoped.call('listChangeHistory')).total).toBe(0);
    expect((await scoped.raw('getChangeHistory', { id })).isError).toBe(true);
    const other = await session(false, { historyDirectory, omadacId: 'other' });
    expect((await other.call('listChangeHistory')).total).toBe(0);
});
it('does not persist password payloads or replay a write after a storage failure', async () => {
    const historyDirectory = await directory(),
        demo = demoController();
    const apply = vi
        .spyOn(demo.client, 'updateSsid')
        .mockResolvedValue({ written: true, token: 'private', verification: { status: 'verified' }, rollbackReceipt: { password: 'private' } });
    vi.spyOn(demo.client, 'getSsidList').mockResolvedValue([{ name: 'Guest', pskSetting: { securityKey: 'private' } }]);
    const { raw, call } = await session(false, { historyDirectory }, demo);
    await call('updateSsid', { ...edit, dryRun: false });
    await call('captureConfiguration', { siteId: 'studio', wlanId: 'main' });
    const dir = join(historyDirectory, (await readdir(historyDirectory))[0]);
    for (const file of await readdir(dir)) {
        expect((await stat(join(dir, file))).mode & 0o777).toBe(0o600);
        expect(await readFile(join(dir, file), 'utf8')).not.toContain('private');
    }
    expect((await call('listChangeHistory')).entries.every((e: { reversible: boolean }) => !e.reversible)).toBe(true);
    await chmod(historyDirectory, 0o755);
    expect(JSON.stringify(await raw('updateSsid', { ...edit, dryRun: false }))).toContain('history unavailable');
    expect(apply).toHaveBeenCalledTimes(2);
});
it.each([true, false])('isolates controller policies and reports partial comparisons compact=%s', async (compact) => {
    const home = demoController(),
        office = demoController('outage'),
        lost = demoController(),
        restricted = demoController();
    vi.spyOn(lost.client, 'listDevices').mockRejectedValue(new Error('private'));
    const controllers = [
        { ...home, name: 'Home' },
        { ...office, name: 'Office', options: { ...office.options, toolProfile: 'read-only' as const } },
        { ...lost, name: 'Lab' },
        { ...restricted, name: 'Limited', options: { ...restricted.options, toolCategories: 'clients:r' } },
    ];
    const { raw, call } = await session(compact, { controllers });
    expect(await call('getServerInfo')).toMatchObject({ multiController: true });
    expect(await call('listControllers')).toHaveLength(4);
    expect((await raw('listDevices', {})).isError).toBe(true);
    expect((await raw('listDevices', { controller: 'Limited' })).isError).toBe(true);
    expect((await raw('updateSsid', { ...edit, controller: 'Office', dryRun: false })).isError).toBe(true);
    expect(await call('updateSsid', { ...edit, controller: 'Home' })).toMatchObject({ dryRun: true });
    await call('updateSsid', { ...edit, controller: 'Home', dryRun: false });
    expect((await call('getSsidList', { wlanId: 'main', controller: 'Office' }))[0].name).toBe('Studio Guest');
    const report = await call('compareControllers');
    expect(report.controllers[0]).toMatchObject({
        controller: 'Office',
        disconnected: 1,
        wan: [{ lossPercent: 100 }],
        outdated: ['02-00-00-00-00-03'],
    });
    expect(report.controllers).toContainEqual({ controller: 'Lab', status: 'unavailable' });
    expect(report.controllers).toContainEqual({ controller: 'Limited', status: 'restricted' });
    expect(JSON.stringify(report)).not.toContain('private');
    const strict = await session(compact, { controllers, toolProfile: 'read-only' });
    expect((await strict.raw('updateSsid', { ...edit, controller: 'Home' })).isError).toBe(true);
});
const credentials = {
    OMADA_CLIENT_ID: 'secretId',
    OMADA_CLIENT_SECRET: 'secretValue',
    OMADA_OMADAC_ID: 'secretController',
    OMADA_BASE_URL: 'https://secret.example',
};
it('loads member files independently without inheriting host credentials', async () => {
    const dir = await directory(),
        file = join(dir, 'controllers.json');
    const entries = ['Home', 'Office'].map((name) => ({ name, envFile: join(dir, name) }));
    await writeFile(file, JSON.stringify(entries));
    await writeFile(entries[0].envFile, serializeCredentials(credentials));
    await writeFile(entries[1].envFile, 'OMADA_OMADAC_ID=Office');
    await expect(loadControllers(file, credentials)).rejects.toThrow('Office');
    await writeFile(entries[1].envFile, serializeCredentials({ ...credentials, MCP_TOOL_PROFILE: 'full', OMADA_OMADAC_ID: 'office' }));
    const group = await loadControllers(file, { MCP_TOOL_PROFILE: 'read-only' });
    expect(group.config.controllers[0].options.toolProfile).toBe('read-only');
    expect(group.config.controllers[1].options.toolProfile).toBe('full');
    expect(group.config.toolProfile).toBe('read-only');
    expect(group.config.controllers[0].client).not.toBe(group.config.controllers[1].client);
    await writeFile(file, JSON.stringify([...entries, entries[0]]));
    await expect(loadControllers(file)).rejects.toThrow('unique');
});
it('checks credentials with read-only policy, hides input and uses only aggregate support data', async () => {
    const responses = ['', credentials.OMADA_BASE_URL, credentials.OMADA_OMADAC_ID, credentials.OMADA_CLIENT_ID, 'secret# $ with space', '', '', ''];
    const ask = vi.fn(() => Promise.resolve(responses.shift()!));
    const values = await collectCredentials(ask);
    expect(ask.mock.calls[4]).toEqual([expect.anything(), true]);
    expect(parse(serializeCredentials(values))).toEqual(values);
    expect(values.MCP_TOOL_PROFILE).toBe('read-only');
    const demo = demoController();
    const mock = vi.fn(() =>
        Object.assign(demo.client, {
            getControllerCapabilities: () =>
                Promise.resolve({
                    controller: { status: 'ok', mode: 'classic' },
                    catalog: { status: 'ok', source: 'bundled', operations: { total: 100 } },
                }),
        })
    );
    const report = await inspectSetup({ ...values, MCP_TOOL_PROFILE: 'full' }, true, mock);
    expect(mock).toHaveBeenCalledWith(expect.objectContaining({ toolProfile: 'read-only' }));
    expect(report).toMatchObject({ status: 'connected', devices: 4, findings: 1, documentedOperations: 100 });
    expect(JSON.stringify(report)).not.toMatch(/secret|studio|laptop/i);
    expect((await inspectSetup({ ...values, OMADA_STRICT_SSL: 'false' }, true, mock)).status).toContain('TLS');
    expect((await inspectSetup({ ...values, OMADA_CA_FILE: '/not/a/ca' }, true, mock)).status).toContain('TLS');
    expect(
        (
            await inspectSetup(values, false, () => {
                throw new Error('secret');
            })
        ).status
    ).toContain('Connection failed');
    expect(mock).toHaveBeenCalledTimes(1);
});
it('returns explicit incomplete reports under a fixed response ceiling', async () => {
    const { raw } = await session(false, { responseMaxBytes: 512 });
    const result = await raw('getNetworkDashboard');
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(512);
    expect(JSON.parse((result.content as { text: string }[])[0].text)).toMatchObject({ collectionComplete: false, truncated: true });
});
it('recognizes the AP radio verification format and rechecks resource permissions', async () => {
    const historyDirectory = await directory(),
        demo = demoController();
    const radio = {
        radioEnable: true,
        channelRange: [],
        channelWidth: '5',
        channel: '1',
        freq: 5180,
        txPower: 19,
        txPowerLevel: 3,
        wirelessMode: -2,
    };
    const apMac = '02-00-00-00-00-03';
    const rollbackReceipt = {
        version: 1,
        resource: 'ap-radio',
        controllerId: 'demo',
        siteId: 'studio',
        apMac,
        band: '5g',
        before: { radioSetting5g: radio },
        applied: { radioSetting5g: { ...radio, txPower: 20 } },
    };
    Object.assign(demo.client, { setApRadio: () => Promise.resolve({ written: true, verification: { ok: true }, rollbackReceipt }) });
    demo.options.availableTools.add('setApRadio');
    const { call } = await session(false, { historyDirectory }, demo);
    await call('setApRadio', { apMac, band: '5g', txPower: 20, dryRun: false });
    const { entries } = await call('listChangeHistory');
    expect(entries[0]).toMatchObject({ resource: 'ap-radio', reversible: true, status: 'verified' });
    const limited = await session(true, { historyDirectory, toolCategories: 'network:rw,wireless:r' }, demo);
    expect((await limited.call('listChangeHistory')).entries[0].reversible).toBe(false);
    expect((await limited.raw('rollbackHistoryChange', { id: entries[0].id, dryRun: false })).isError).toBe(true);
});
it('resolves customer scope before serving a saved snapshot', async () => {
    const historyDirectory = await directory(),
        demo = demoController();
    const scope = {
        resolveCustomerId: (id: string) => Promise.resolve(id === 'Home' ? 'a' : id),
        run: vi.fn((_id: string, fn: () => Promise<unknown>) => fn()),
    };
    Object.assign(demo.client, { mspCustomerScope: () => scope });
    const { call, raw } = await session(true, { historyDirectory }, demo);
    const { id } = await call('captureConfiguration', { siteId: 'studio', wlanId: 'main', customerId: 'Home' });
    expect(scope.run).toHaveBeenCalledWith('a', expect.any(Function), false);
    expect((await call('listChangeHistory', { customerId: 'a' })).total).toBe(1);
    expect((await raw('getChangeHistory', { id, customerId: 'b' })).isError).toBe(true);
    expect((await raw('getChangeHistory', { id })).isError).toBe(true);
});
