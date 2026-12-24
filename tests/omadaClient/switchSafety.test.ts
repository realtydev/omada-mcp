import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkOperations } from '../../src/omadaClient/network.js';
import type { RequestHandler } from '../../src/omadaClient/request.js';
import type { SiteOperations } from '../../src/omadaClient/site.js';
import { SwitchOperations } from '../../src/omadaClient/switch.js';

const MAC = 'AA-BB-CC-DD-EE-FF';
const initial = () =>
    [1, 2, 3].map((port) => ({
        port,
        name: `Port ${port}`,
        status: 1,
        lagPort: false,
        profileId: 'profile-old',
        profileOverrideEnable: true,
        poeMode: 0,
    }));

function setup() {
    const state = initial();
    const telemetry: Record<string, unknown>[] = state.map(({ port }) => ({
        switchMac: MAC,
        port,
        supportPoe: true,
        configStack: false,
        configMlagPeerLink: false,
        configMlagDad: false,
    }));
    const get = vi.fn(async () => ({ errorCode: 0, result: { mac: MAC, portList: structuredClone(state) } }));
    const request = vi.fn(async (_config?: { method: string; data: Record<string, unknown> }) => ({ errorCode: 0, result: {} }));
    const fetchPaginated = vi.fn(async (_path?: string) => structuredClone(telemetry));
    const api = new SwitchOperations(
        { get, request, fetchPaginated, ensureSuccess: (response: { result: unknown }) => response.result } as unknown as RequestHandler,
        { resolveSiteId: (siteId?: string) => siteId ?? 'site-1' } as SiteOperations,
        (path, version = 'v1') => `/openapi/${version}/controller${path}`
    );
    return { api, state, telemetry, get, request, fetchPaginated };
}

describe('switch port safety', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    const finish = async <T>(operation: Promise<T>): Promise<T> => {
        const result = operation.then(
            (value) => ({ value }),
            (error: unknown) => ({ error })
        );
        await vi.runAllTimersAsync();
        const settled = await result;
        if ('error' in settled) throw settled.error;
        return settled.value;
    };

    it.each([[1, 1], [1, 99], [], Array.from({ length: 33 }, (_, i) => i + 1), [0], [1.5]])(
        'invalid batch %j cannot write any ports',
        async (ports) => {
            const { api, request } = setup();
            await expect(api.batchSetSwitchPortStatus(MAC, ports, 0)).rejects.toThrow();
            expect(request).not.toHaveBeenCalled();
        }
    );

    it('previews every target with explicit unknown topology and no mutation', async () => {
        const { api, request } = setup();
        const result = await api.batchSetSwitchPortName(
            MAC,
            [
                { port: 1, name: 'A' },
                { port: 2, name: 'B' },
            ],
            undefined,
            { dryRun: true }
        );
        expect(result).toMatchObject({
            dryRun: true,
            written: false,
            canApply: true,
            ports: [{ port: 1, risk: { uplink: 'unknown' } }, { port: 2 }],
        });
        expect(result.ports[0].changes).toEqual([{ field: 'name', before: 'Port 1', after: 'A' }]);
        expect(request).not.toHaveBeenCalled();
    });

    it('skips a no-op using configured administrative status, regardless of link state', async () => {
        const { api, state, request } = setup();
        Object.assign(state[0], { portStatus: { linkStatus: 0 } });
        const result = await api.setSwitchPortStatus(MAC, 1, 1);
        expect(result).toMatchObject({ written: false, ports: [{ verification: { status: 'verified', attempts: 0 } }] });
        expect(request).not.toHaveBeenCalled();
    });

    it('does not infer administrative state from telemetry when config status is missing', async () => {
        const { api, state, request } = setup();
        Reflect.deleteProperty(state[0], 'status');
        Object.assign(state[0], { portStatus: { linkStatus: 1 } });
        const result = await finish(api.setSwitchPortStatus(MAC, 1, 1));
        expect(request).toHaveBeenCalledTimes(1);
        expect(result.ports[0].verification.status).toBe('unknown');
    });

    it('requires caller intent for observed LAG disruption but allows harmless renaming', async () => {
        const { api, state, request } = setup();
        state[0].lagPort = true;
        const preview = await api.setSwitchPortProfile(MAC, 1, 'profile-new', undefined, { dryRun: true });
        expect(preview.canApply).toBe(false);
        await expect(api.setSwitchPortProfile(MAC, 1, 'profile-new')).rejects.toThrow('allowDisruption');
        expect(request).not.toHaveBeenCalled();
        request.mockImplementationOnce(() => {
            state[0].name = 'New';
            return Promise.resolve({ errorCode: 0, result: {} });
        });
        expect((await api.setSwitchPortName(MAC, 1, 'New')).ports[0].verification.status).toBe('verified');
    });

    it('uses explicit stack and MLAG metadata, never names or operation labels', async () => {
        const { api, state, telemetry, request } = setup();
        state[0].name = 'Core uplink';
        telemetry[0].operation = 'AGGREGATING';
        expect((await api.setSwitchPortProfile(MAC, 1, 'new', undefined, { dryRun: true })).canApply).toBe(true);
        telemetry[0].configStack = true;
        await expect(api.setSwitchPortProfile(MAC, 1, 'new')).rejects.toThrow('allowDisruption');
        telemetry[0].configStack = false;
        telemetry[0].configMlagPeerLink = true;
        await expect(api.setSwitchPortProfile(MAC, 1, 'new')).rejects.toThrow('allowDisruption');
        expect(request).not.toHaveBeenCalled();
    });

    it('supports an explicit disruption intent without replaying or toggling other settings', async () => {
        const { api, state, request } = setup();
        state[0].lagPort = true;
        request.mockImplementationOnce(() => {
            state[0].profileId = 'new';
            return Promise.resolve({ errorCode: 0, result: {} });
        });
        const result = await api.setSwitchPortProfile(MAC, 1, 'new', undefined, { allowDisruption: true });
        expect(result.ports[0].verification.status).toBe('verified');
        expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ data: { profileId: 'new' } }), false);
    });

    it('reports refreshed topology flags when caller intent permits a newly observed risk', async () => {
        const { api, state, telemetry, fetchPaginated, request } = setup();
        fetchPaginated.mockResolvedValueOnce(structuredClone(telemetry));
        telemetry[0].configStack = true;
        request.mockImplementationOnce(() => {
            state[0].profileId = 'new';
            return Promise.resolve({ errorCode: 0, result: {} });
        });
        const result = await api.setSwitchPortProfile(MAC, 1, 'new', undefined, { allowDisruption: true });
        expect(result.ports[0].risk.stack).toBe(true);
    });

    it.each([false, undefined])('PoE support=%s blocks the whole batch even when poeMode looks enabled', async (support) => {
        const { api, state, telemetry, request } = setup();
        state[1].poeMode = 1;
        telemetry[1].supportPoe = support;
        await expect(api.batchSetSwitchPortPoe(MAC, [1, 2], 1)).rejects.toThrow('PoE');
        expect(request).not.toHaveBeenCalled();
    });

    it('does not treat telemetry omission as proof of missing ports or PoE support', async () => {
        const { api, telemetry, request } = setup();
        telemetry.length = 0;
        expect((await api.setSwitchPortName(MAC, 1, 'New', undefined, { dryRun: true })).canApply).toBe(true);
        await expect(api.setSwitchPortPoe(MAC, 1, 1)).rejects.toThrow('could not be established');
        expect(request).not.toHaveBeenCalled();
    });

    it('requires an already verified profile override and never enables it automatically', async () => {
        const { api, state, request } = setup();
        state[0].profileOverrideEnable = false;
        await expect(api.setSwitchPortPoe(MAC, 1, 1)).rejects.toThrow('profileOverrideEnable=true');
        expect(request).not.toHaveBeenCalled();
    });

    it.each([false, undefined])('a matching PoE mode with support=%s cannot claim verified support', async (support) => {
        const { api, state, telemetry, request } = setup();
        state[0].poeMode = 1;
        telemetry[0].supportPoe = support;
        const preview = await api.setSwitchPortPoe(MAC, 1, 1, undefined, { dryRun: true });
        expect(preview).toMatchObject({ canApply: false, written: false, ports: [{ verification: { status: 'not-run' } }] });
        await expect(api.setSwitchPortPoe(MAC, 1, 1)).rejects.toThrow('PoE');
        expect(request).not.toHaveBeenCalled();
    });

    it('requires override for PoE intent even when the stored mode already matches', async () => {
        const { api, state, request } = setup();
        state[0].poeMode = 1;
        state[0].profileOverrideEnable = false;
        const preview = await api.setSwitchPortPoe(MAC, 1, 1, undefined, { dryRun: true });
        expect(preview).toMatchObject({ canApply: false, ports: [{ verification: { status: 'not-run' } }] });
        await expect(api.setSwitchPortPoe(MAC, 1, 1)).rejects.toThrow('profileOverrideEnable=true');
        expect(request).not.toHaveBeenCalled();
    });

    it('refuses detected drift before the single batch mutation', async () => {
        const { api, get, state, request } = setup();
        get.mockResolvedValueOnce({ errorCode: 0, result: { mac: MAC, portList: structuredClone(state) } });
        state[1].profileId = 'changed-externally';
        await expect(
            api.batchSetSwitchPortName(MAC, [
                { port: 1, name: 'A' },
                { port: 2, name: 'B' },
            ])
        ).rejects.toThrow('changed during preflight');
        expect(request).not.toHaveBeenCalled();
    });

    it('returns per-port partial application evidence after one batch acknowledgement', async () => {
        const { api, state, request } = setup();
        request.mockImplementationOnce(() => {
            state[0].name = 'A';
            return Promise.resolve({ errorCode: 0, result: {} });
        });
        const result = await finish(
            api.batchSetSwitchPortName(MAC, [
                { port: 1, name: 'A' },
                { port: 2, name: 'B' },
            ])
        );
        expect(result).toMatchObject({ written: true, ports: [{ verification: { status: 'verified' } }, { verification: { status: 'mismatch' } }] });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('reconciles a lost acknowledgement without replaying the batch', async () => {
        const { api, state, request } = setup();
        request.mockImplementationOnce(() => {
            state[0].name = 'A';
            return Promise.reject(new Error('lost response'));
        });
        const result = await api.batchSetSwitchPortName(MAC, [{ port: 1, name: 'A' }]);
        expect(result).toMatchObject({ written: 'unknown', acknowledged: false, ports: [{ verification: { status: 'verified' } }] });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('reports unavailable verification after mutation without claiming success', async () => {
        const { api, get, state, request } = setup();
        const response = { errorCode: 0, result: { mac: MAC, portList: structuredClone(state) } };
        get.mockResolvedValueOnce(response).mockResolvedValueOnce(response).mockRejectedValue(new Error('read failed'));
        const result = await finish(api.setSwitchPortName(MAC, 1, 'A'));
        expect(result.ports[0].verification.status).toBe('unknown');
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('counts failed reads in per-port verification attempts', async () => {
        const { api, get, state, request } = setup();
        const response = { errorCode: 0, result: { mac: MAC, portList: structuredClone(state) } };
        get.mockResolvedValueOnce(response).mockResolvedValueOnce(response).mockRejectedValueOnce(new Error('temporary read failure'));
        request.mockImplementationOnce(() => {
            state[0].name = 'A';
            return Promise.resolve({ errorCode: 0, result: {} });
        });
        const result = await finish(api.setSwitchPortName(MAC, 1, 'A'));
        expect(result.ports[0].verification).toMatchObject({ status: 'verified', attempts: 2 });
    });

    it('detects collateral settings changes while verifying a narrow write', async () => {
        const { api, state, request } = setup();
        request.mockImplementationOnce(() => {
            state[0].name = 'A';
            state[0].status = 0;
            return Promise.resolve({ errorCode: 0, result: {} });
        });
        const result = await finish(api.setSwitchPortName(MAC, 1, 'A'));
        expect(result.ports[0].verification).toMatchObject({ status: 'mismatch', unexpectedChanges: ['status'] });
    });

    it('uses normalized MAC and port identities and rejects duplicate readback identities', async () => {
        const { api, state } = setup();
        Object.assign(state[0], { port: '1' });
        expect((await api.setSwitchPortName('aa:bb:cc:dd:ee:ff', 1, 'A', undefined, { dryRun: true })).ports[0].port).toBe(1);
        Object.assign(state[1], { port: '1' });
        await expect(api.setSwitchPortName(MAC, 1, 'A')).rejects.toThrow('duplicate port');
    });

    it('rejects unsupported generic fields or combined updates before reading or writing', async () => {
        const { api, get, request } = setup();
        await expect(api.updateSwitchPort(MAC, '1', { linkSpeed: 1000 })).rejects.toThrow('no verified Open API contract');
        await expect(api.updateSwitchPort(MAC, '1', { profileId: 'new', poe: true })).rejects.toThrow('one profileId or poe');
        expect(get).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
    });

    it('keeps the legacy network entry point from sending an undocumented generic PATCH', async () => {
        const request = vi.fn();
        const network = new NetworkOperations(
            { request } as unknown as RequestHandler,
            { resolveSiteId: () => 'site' } as SiteOperations,
            (path) => path
        );
        await expect(network.updateSwitchPort(MAC, '1', { linkSpeed: 1000 })).rejects.toThrow('not a verified Open API operation');
        expect(request).not.toHaveBeenCalled();
    });

    it('delegates a supported generic setting to its narrow guarded endpoint', async () => {
        const { api, state, request } = setup();
        request.mockImplementationOnce(() => {
            state[0].profileId = 'new';
            return Promise.resolve({ errorCode: 0, result: {} });
        });
        expect((await api.updateSwitchPort(MAC, '1', { profileId: 'new' })).ports[0].verification.status).toBe('verified');
        expect(request).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ method: 'PUT', url: expect.stringContaining('/ports/1/profile'), data: { profileId: 'new' } }),
            false
        );
    });

    describe('controllers that reject the narrow setting endpoints', () => {
        const NETWORKS = [
            { id: 'n1', name: 'Default', vlan: 1 },
            { id: 'n10', name: 'Trusted', vlan: 10 },
            { id: 'n30', name: 'Guest', vlan: 30 },
        ];
        const GUEST = { id: 'new', name: 'Guest', vlanConfigEnable: true, networkTagsSetting: 1, nativeNetworkId: 'n30' };
        const OLD = { id: 'profile-old', name: 'All', vlanConfigEnable: true, networkTagsSetting: 0, nativeNetworkId: 'n1' };
        const TRUNK = { native: 1, tagged: [10, 30], untagged: [1] };
        const ACCESS = { native: 30, tagged: [], untagged: [30] };
        interface Membership {
            native: number;
            tagged: number[];
            untagged: number[];
        }

        function rejecting(code = -39855, profile: Record<string, unknown> = GUEST) {
            const context = setup();
            const { state, telemetry, request, fetchPaginated } = context;
            const vlans: Membership[] = state.map(() => structuredClone(TRUNK));
            const control: { moveVlans: boolean; networks: boolean } = { moveVlans: true, networks: true };
            const ports = (match: (membership: Membership) => boolean) => vlans.flatMap((row, index) => (match(row) ? [index + 1] : []));
            fetchPaginated.mockImplementation((path?: string): Promise<Record<string, unknown>[]> => {
                if (path?.includes('/lan-profiles')) return Promise.resolve(structuredClone([OLD, profile]));
                if (!path?.includes('/networks-detail')) return Promise.resolve(structuredClone(telemetry));
                if (control.networks === false) return Promise.reject(new Error('networks unavailable'));
                const rows = NETWORKS.map((network) => ({
                    ...network,
                    portLagNetworkInfo: {
                        nativePorts: ports((row) => row.native === network.vlan),
                        tagPorts: ports((row) => row.tagged.includes(network.vlan)),
                        untagPorts: ports((row) => row.untagged.includes(network.vlan)),
                    },
                }));
                return Promise.resolve(rows);
            });
            request.mockImplementation((config?: { method: string; data: Record<string, unknown> }) => {
                if (config?.method !== 'PATCH') return Promise.resolve({ errorCode: code, result: {} });
                const { portList, poe, ...data } = config.data as { portList: number[]; poe?: number };
                for (const port of portList) {
                    // The controller resets an omitted override flag when a profile is assigned, and ignores PoE without it.
                    Object.assign(state[port - 1], { profileOverrideEnable: false }, data);
                    if (poe !== undefined && state[port - 1].profileOverrideEnable) state[port - 1].poeMode = poe;
                    if ('profileVlanOverrideEnable' in data && data.profileVlanOverrideEnable === false && control.moveVlans)
                        vlans[port - 1] = structuredClone(ACCESS);
                }
                return Promise.resolve({ errorCode: 0, result: {} });
            });
            return { ...context, control };
        }
        const config = (data: Record<string, unknown>) => ({ method: 'PATCH', url: expect.stringMatching(/\/multi-ports\/config$/), data });

        it.each([-39855, -33854])('assigns the profile once through the config endpoint after %s, preserving override', async (code) => {
            const { api, state, request, fetchPaginated } = rejecting(code);
            const result = await finish(api.setSwitchPortProfile(MAC, 1, 'new'));
            expect(request).toHaveBeenCalledTimes(2);
            expect(request).toHaveBeenLastCalledWith(
                config({ portList: [1], profileId: 'new', profileOverrideEnable: true, profileVlanOverrideEnable: false }),
                false
            );
            expect(fetchPaginated).toHaveBeenCalledWith('/openapi/v2/controller/sites/site-1/lan-profiles');
            expect(result).toMatchObject({ written: true, acknowledged: true, ports: [{ verification: { status: 'verified' } }] });
            expect(state[0]).toMatchObject({ name: 'Port 1', profileOverrideEnable: true });
        });

        it('applies the same recovery through updateSwitchPort', async () => {
            const { api, request } = rejecting();
            expect((await finish(api.updateSwitchPort(MAC, '1', { profileId: 'new' }))).ports[0].verification.status).toBe('verified');
            expect(request).toHaveBeenCalledTimes(2);
        });

        it('previews the profile names and the VLAN change', async () => {
            const { api, request } = rejecting();
            const result = await api.setSwitchPortProfile(MAC, 1, 'new', undefined, { dryRun: true });
            expect(result.ports[0]).toMatchObject({
                profile: { before: 'All', after: 'Guest' },
                vlans: { status: 'not-run', before: TRUNK, expected: ACCESS },
            });
            expect(request).not.toHaveBeenCalled();
        });

        it.each([
            ['allows all networks', { networkTagsSetting: 0, nativeNetworkId: 'n1' }, TRUNK],
            [
                'lists custom networks',
                { networkTagsSetting: 2, nativeNetworkId: 'n1', tagNetworkIds: ['n30'], untagNetworkIds: ['n1', 'n10'] },
                { native: 1, tagged: [30], untagged: [1, 10] },
            ],
        ])('predicts VLANs for a profile that %s', async (_label, fields, expected) => {
            const { api } = rejecting(-39855, { ...GUEST, ...fields });
            const result = await api.setSwitchPortProfile(MAC, 1, 'new', undefined, { dryRun: true });
            expect(result.ports[0].vlans?.expected).toEqual(expected);
        });

        it.each([
            ['a voice network', { voiceNetworkEnable: true }],
            ['an unknown network', { nativeNetworkId: 'gone' }],
            ['an unknown tag mode', { networkTagsSetting: 9 }],
        ])('does not predict VLANs for a profile with %s', async (_label, fields) => {
            const { api } = rejecting(-39855, { ...GUEST, ...fields });
            const result = await finish(api.setSwitchPortProfile(MAC, 1, 'new'));
            expect(result.ports[0]).toMatchObject({ vlans: { status: 'unknown', after: ACCESS }, verification: { status: 'verified' } });
            expect(result.ports[0].vlans?.expected).toBeUndefined();
            expect(result.warnings.join(' ')).toContain('could not be predicted');
        });

        it('verifies the VLANs after the write', async () => {
            const { api } = rejecting();
            const result = await finish(api.setSwitchPortProfile(MAC, 1, 'new'));
            expect(result.ports[0].vlans).toEqual({ status: 'verified', before: TRUNK, expected: ACCESS, after: ACCESS });
        });

        it('reports a mismatch when the profile changed but the VLANs did not', async () => {
            const { api, control } = rejecting();
            control.moveVlans = false;
            const result = await finish(api.setSwitchPortProfile(MAC, 1, 'new'));
            expect(result.ports[0]).toMatchObject({
                vlans: { status: 'mismatch', after: TRUNK },
                verification: { status: 'mismatch', mismatchedFields: ['vlans'] },
            });
        });

        it('still assigns the profile when VLAN membership cannot be read', async () => {
            const { api, control } = rejecting();
            control.networks = false;
            const result = await finish(api.setSwitchPortProfile(MAC, 1, 'new'));
            expect(result.ports[0]).toMatchObject({ vlans: { status: 'unknown' }, verification: { status: 'verified' } });
        });

        it('keeps the port VLANs and says so when the profile carries no VLAN configuration', async () => {
            const { api, request } = rejecting(-33854, { ...GUEST, vlanConfigEnable: false });
            const result = await finish(api.setSwitchPortProfile(MAC, 1, 'new'));
            expect(request).toHaveBeenLastCalledWith(
                config({ portList: [1], profileId: 'new', profileOverrideEnable: true, profileVlanOverrideEnable: true }),
                false
            );
            expect(result.warnings.join(' ')).toContain('VLAN membership is not changed');
            expect(result.ports[0].vlans).toEqual({ status: 'verified', before: TRUNK, expected: TRUNK, after: TRUNK });
        });

        it('blocks an unknown profile ID in the preview and lists the available profiles', async () => {
            const { api, request } = rejecting();
            const preview = await api.setSwitchPortProfile(MAC, 1, 'typo', undefined, { dryRun: true });
            expect(preview.canApply).toBe(false);
            expect(preview.ports[0].blockers.join(' ')).toMatch(/not found.*All \(profile-old\).*Guest \(new\)/);
            await expect(api.setSwitchPortProfile(MAC, 1, 'typo')).rejects.toThrow('not found');
            expect(request).not.toHaveBeenCalled();
        });

        it.each([
            ['a profile with unknown VLAN mode', { id: 'new', name: 'Guest' }, {}, {}],
            ['an unknown override state', GUEST, { profileOverrideEnable: undefined }, {}],
            ['a LAG member', GUEST, { lagPort: true }, {}],
            ['a mirroring port', GUEST, {}, { operation: 'MIRRORING' }],
        ])('does not guess for %s', async (_label, profile, port, row) => {
            const { api, state, telemetry, request } = rejecting(-39855, profile);
            Object.assign(state[0], port);
            Object.assign(telemetry[0], row);
            await expect(finish(api.setSwitchPortProfile(MAC, 1, 'new', undefined, { allowDisruption: true }))).rejects.toThrow(
                /errorCode: -39855.*not changed/
            );
            expect(request).toHaveBeenCalledTimes(1);
        });

        it('reports a failed profile lookup as a rejection, not as a lost acknowledgement', async () => {
            const { api, telemetry, request, fetchPaginated } = rejecting();
            fetchPaginated.mockImplementation((path?: string) =>
                path?.includes('/lan-profiles') ? Promise.reject(new Error('lookup failed')) : Promise.resolve(structuredClone(telemetry))
            );
            await expect(finish(api.setSwitchPortProfile(MAC, 1, 'new'))).rejects.toThrow('errorCode: -39855');
            expect(request).toHaveBeenCalledTimes(1);
        });

        it.each([false, true])('sets override to %s for one port and for a batch after -1001', async (enabled) => {
            for (const ports of [[1], [1, 2]]) {
                const { api, state, request } = rejecting(-1001);
                for (const port of state) port.profileOverrideEnable = !enabled;
                const result = await finish(
                    ports.length === 1 ? api.setSwitchPortProfileOverride(MAC, 1, enabled) : api.batchSetSwitchPortProfile(MAC, ports, enabled)
                );
                expect(request).toHaveBeenCalledTimes(2);
                expect(request).toHaveBeenLastCalledWith(config({ portList: ports, profileOverrideEnable: enabled }), false);
                expect(result.ports.map((port) => port.verification.status)).toEqual(ports.map(() => 'verified'));
            }
        });

        it('sets PoE for one port and for a batch after -1001, sending the required override flag', async () => {
            for (const ports of [[1], [1, 2]]) {
                const { api, request } = rejecting(-1001);
                const result = await finish(ports.length === 1 ? api.setSwitchPortPoe(MAC, 1, 1) : api.batchSetSwitchPortPoe(MAC, ports, 1));
                expect(request).toHaveBeenCalledTimes(2);
                expect(request).toHaveBeenLastCalledWith(config({ portList: ports, poe: 1, profileOverrideEnable: true }), false);
                expect(result.ports.map((port) => port.verification.status)).toEqual(ports.map(() => 'verified'));
            }
        });

        it('does not send a batch fallback when any target is a mirroring port', async () => {
            const { api, telemetry, request } = rejecting(-1001);
            telemetry[1].operation = 'MIRRORING';
            await expect(finish(api.batchSetSwitchPortPoe(MAC, [1, 2], 1))).rejects.toThrow(/-1001.*not changed.*Port 2/);
            expect(request).toHaveBeenCalledTimes(1);
        });

        it('warns before disabling override that custom port settings are reset', async () => {
            const { api, state } = rejecting(-1001);
            const off = await api.setSwitchPortProfileOverride(MAC, 1, false, undefined, { dryRun: true });
            expect(off.warnings.join(' ')).toMatch(/resets settings.*PoE may stay/);
            state[0].profileOverrideEnable = false;
            const on = await api.setSwitchPortProfileOverride(MAC, 1, true, undefined, { dryRun: true });
            expect(on.warnings.join(' ')).not.toMatch(/resets settings.*PoE may stay/);
        });

        it.each([-39702, -1, -1001])('does not send a second profile request after unrelated rejection %s', async (code) => {
            const { api, request } = rejecting(code);
            await expect(finish(api.setSwitchPortProfile(MAC, 1, 'new'))).rejects.toThrow(`errorCode: ${code}`);
            expect(request).toHaveBeenCalledTimes(1);
        });

        it('does not use the fallback for names or administrative status', async () => {
            const { api, request } = rejecting(-1001);
            await expect(finish(api.setSwitchPortStatus(MAC, 1, 0))).rejects.toThrow('errorCode: -1001');
            await expect(finish(api.setSwitchPortName(MAC, 1, 'New'))).rejects.toThrow('errorCode: -1001');
            expect(request).toHaveBeenCalledTimes(2);
        });

        it('does not send a second request when the first response is lost', async () => {
            const { api, request } = rejecting();
            request.mockRejectedValue(new Error('lost response'));
            expect((await finish(api.setSwitchPortProfile(MAC, 1, 'new'))).written).toBe('unknown');
            expect(request).toHaveBeenCalledTimes(1);
        });

        it('surfaces a rejection from the config endpoint', async () => {
            const { api, request } = rejecting();
            request.mockResolvedValueOnce({ errorCode: -39855, result: {} }).mockResolvedValueOnce({ errorCode: -39840, result: {} });
            await expect(finish(api.setSwitchPortProfile(MAC, 1, 'new'))).rejects.toThrow('errorCode: -39840');
            expect(request).toHaveBeenCalledTimes(2);
        });
    });
});
