import { describe, expect, it, vi } from 'vitest';
import type { ApLoadBalanceOperations } from '../../src/omadaClient/apLoadBalance.js';
import { NetknifeOperations } from '../../src/omadaClient/netknife.js';
import type { ApRadioBand, ApRadioSettings } from '../../src/types/apRadio.js';
import { parseNetknifePlan } from '../../src/utils/netknife-plan.js';

const macs = ['02-00-00-00-00-01', '02-00-00-00-00-02', '02-00-00-00-00-03'];
const row = { radioEnable: true, channel: '17', freq: 5660, channelWidth: '5', txPowerLevel: 3, txPower: 20 };
const channels = [
    {
        radioId: 1,
        apChannelDetailList: [
            { channel: 36, index: 1, freq: 5180, availableChannelWidthList: [20, 40, 80, 160] },
            { channel: 132, index: 17, freq: 5660, availableChannelWidthList: [20, 40, 80] },
        ],
    },
];
const plan = (aps: unknown[]) => ({ format: 'netknife-omada/1', kind: 'plan', site: 'Planner label', aps });
const fixture = () => {
    const sites = {
        resolveSiteId: (site?: string) => site ?? 'site',
        listSites: vi.fn(async () => [{ name: 'Omada site', siteId: 'site', region: 'United States' }]),
    };
    const devices = {
        listDevices: vi.fn(async () =>
            macs
                .map((mac, index) => ({ type: 'ap', mac, name: `AP ${index + 1}` }))
                .concat([{ type: 'switch', mac: '02-00-00-00-00-04', name: 'Switch' }])
        ),
        getApAvailableChannels: vi.fn(async () => channels),
    };
    const configureRadio = vi.fn(async (_mac: string, band: ApRadioBand, settings: ApRadioSettings, _site?: string, dryRun = true) => ({
        dryRun,
        written: !dryRun,
        band,
        changes: Object.entries(settings).map(([field, after]) => ({ field, before: undefined, after })),
        verification: { ok: true, unexpectedChanges: [] },
    }));
    const radio = { getRadioConfig: vi.fn(async () => ({ radioSetting5g1: row })), setApRadio: configureRadio };
    const balance = {
        getApLoadBalance: vi.fn(async () => ({ '2g': {}, '5g': { rssiEnable: false, threshold: -95 }, '5g2': {}, '6g': {} })),
        setApLoadBalance: vi.fn(async (_mac, _band, settings, _site, dryRun = true) => ({
            dryRun,
            written: !dryRun,
            changes: Object.entries(settings),
            verification: { status: 'verified' },
        })),
    };
    const operations = new NetknifeOperations(
        sites,
        devices,
        radio as unknown as ConstructorParameters<typeof NetknifeOperations>[2],
        balance as unknown as ApLoadBalanceOperations
    );
    return { operations, configureRadio, balance, radio, devices };
};

describe('NetKnife exchange', () => {
    it('previews a standalone radio change using channel numbers and checks channel-specific widths', async () => {
        const { operations, configureRadio, balance } = fixture();
        await operations.setApRadioConfig(macs[0], '5g1', { channel: 36, width: 160 });
        expect(configureRadio).toHaveBeenCalledExactlyOnceWith(macs[0], '5g', { channel: 1, channelWidth: 7 }, 'site', true, row);
        await expect(operations.setApRadioConfig(macs[0], '5g', { channel: 132, width: 160 })).rejects.toThrow('does not support 160 MHz');
        expect(balance.getApLoadBalance).not.toHaveBeenCalled();
    });

    it('exports channel numbers, widths, and optional load-balancing settings with read failures scoped to one AP', async () => {
        const { operations, balance } = fixture();
        balance.getApLoadBalance.mockRejectedValueOnce(new Error('Feature unsupported'));
        const state = await operations.getNetknifeState();
        expect(state).toMatchObject({ format: 'netknife-omada/1', kind: 'state', site: 'Omada site', country: 'US' });
        expect(state.aps).toHaveLength(3);
        expect(state.aps[0]).toMatchObject({
            radios: { '5g': { channel: 132, width: 80, channels: [36, 132], widths: [20, 40, 80, 160] } },
            loadBalanceError: expect.stringContaining('Feature unsupported'),
        });
        expect(state.aps[1].loadBalance).toEqual({ '5g': { rssiEnable: false, threshold: -95 } });
    });

    it('normalizes legacy current values while enforcing write types and unique aliases', () => {
        const input = plan([{ mac: macs[0], radios: { '5g1': { channel: 36 } }, current: { '5g1': { channel: '132', width: '80', txPower: '' } } }]);
        const parsed = parseNetknifePlan(JSON.stringify(input));
        expect(parsed.plan.aps[0].current?.['5g1']).toEqual({ channel: 132, width: 80, txPower: null });
        expect(parsed.warnings).toHaveLength(1);
        expect(() => parseNetknifePlan(plan([{ mac: macs[0], radios: { '5g': { channel: '36' } } }]))).toThrow();
        expect(() => parseNetknifePlan(plan([{ mac: macs[0], radios: { '5g': {}, '5g1': {} } }]))).toThrow('Use either 5g or 5g1');
        expect(() => parseNetknifePlan(plan([{ mac: macs[0], loadBalance: { '5g': { rssiEnable: true } } }]))).toThrow('threshold is required');
    });

    it('previews mapped channel indices and warns about three enabled APs sharing a channel', async () => {
        const { operations, configureRadio, balance } = fixture();
        const input = {
            ...plan(
                macs.map((mac) => ({
                    mac,
                    radios: { '5g1': { channel: 36, width: 80 } },
                    loadBalance: { '5g': { rssiEnable: true, threshold: -72 } },
                }))
            ),
            unmanaged: [{ name: 'External AP', reason: 'Outside controller' }],
        };
        const result = await operations.applyNetknifePlan(input);
        expect(result.results.map(({ status }) => status)).toEqual(['dry-run', 'dry-run', 'dry-run']);
        expect(result.warnings).toContainEqual(expect.stringContaining('3 enabled APs to 5 GHz channel 36'));
        expect(result.unmanaged).toEqual(input.unmanaged);
        expect(configureRadio).toHaveBeenCalledWith(macs[0], '5g', { channel: 1, channelWidth: 5 }, 'site', true, row);
        expect(balance.setApLoadBalance.mock.calls.every((args) => args[4] === true)).toBe(true);
    });

    it('refuses drift and out-of-inventory MACs, and blocks all writes when another target fails preflight', async () => {
        const { operations, configureRadio } = fixture();
        const result = await operations.applyNetknifePlan(
            plan([
                { mac: macs[0], radios: { '5g': { channel: 36 } }, current: { '5g': { channel: 100 } } },
                { mac: macs[1], radios: { '5g': { channel: 36 } } },
                { mac: macs[2], radios: { '5g': { channel: 140 } } },
                { mac: '02-00-00-00-00-09', name: 'AP 1', radios: { '5g': { channel: 36 } } },
            ]),
            { dryRun: false }
        );
        expect(result.results).toMatchObject([
            { status: 'skipped', mismatches: ['5g.channel'] },
            { status: 'skipped' },
            { status: 'error', reason: expect.stringContaining('unavailable') },
            { status: 'skipped', reason: expect.stringContaining('outside') },
        ]);
        expect(configureRadio.mock.calls.every((args) => args[4] === true)).toBe(true);
    });

    it('rejects duplicate identities even when one entry uses the AP name', async () => {
        const { operations } = fixture();
        await expect(operations.applyNetknifePlan(plan([{ mac: macs[0] }, { name: 'AP 1' }]), { dryRun: false })).rejects.toThrow('more than once');
    });

    it('reports an offline AP without reading its load-balancing configuration', async () => {
        const { operations, balance, radio } = fixture();
        radio.getRadioConfig.mockRejectedValueOnce(new Error('AP offline'));
        const result = await operations.getNetknifeState();
        expect(result.aps[0].error).toContain('AP offline');
        expect(balance.getApLoadBalance.mock.calls).toHaveLength(2);
    });

    it('stops after an unverified write and reports which subsequent AP was skipped', async () => {
        const { operations, configureRadio, balance } = fixture();
        configureRadio.mockImplementation((mac, band, settings, _site, dryRun = true) =>
            Promise.resolve({
                dryRun,
                written: !dryRun,
                band,
                changes: Object.entries(settings).map(([field, after]) => ({ field, before: undefined, after })),
                verification: { ok: dryRun || mac !== macs[0], unexpectedChanges: dryRun ? [] : ['channel'] },
            })
        );
        const result = await operations.applyNetknifePlan(plan(macs.slice(0, 2).map((mac) => ({ mac, radios: { '5g': { channel: 36 } } }))), {
            dryRun: false,
        });
        expect(result.results).toMatchObject([{ status: 'error', reason: expect.stringContaining('could not be verified') }, { status: 'skipped' }]);
        expect(configureRadio.mock.calls.filter((args) => args[4] === false)).toHaveLength(1);
        expect(balance.setApLoadBalance).not.toHaveBeenCalled();
    });

    it('force accepts a stale plan baseline, then applies radio and RSSI through their guarded operations', async () => {
        const { operations, configureRadio, balance } = fixture();
        const result = await operations.applyNetknifePlan(
            plan([
                {
                    name: 'AP 1',
                    radios: { '5g': { channel: 36 } },
                    loadBalance: { '5g': { rssiEnable: true, threshold: -70 } },
                    current: { '5g': { channel: 100 } },
                },
            ]),
            { dryRun: false, force: true }
        );
        expect(result.results).toMatchObject([
            { status: 'applied', mismatches: ['5g.channel'], steps: [{ kind: 'radio' }, { kind: 'loadBalance' }] },
        ]);
        expect(configureRadio).toHaveBeenLastCalledWith(macs[0], '5g', { channel: 1 }, 'site', false, row);
        expect(balance.setApLoadBalance).toHaveBeenLastCalledWith(macs[0], '5g', { rssiEnable: true, threshold: -70 }, 'site', false, {
            rssiEnable: false,
            threshold: -95,
        });
    });
});
