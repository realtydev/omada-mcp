import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { OmadaApiResponse } from '../types/index.js';
import {
    normalizeMac,
    portNumber,
    type SwitchPortField,
    type SwitchPortOutcome,
    type SwitchPortState,
    type SwitchWriteOptions,
    type SwitchWriteResult,
    switchPortListSchema,
    switchPortNameSchema,
    switchSnapshot,
    switchWriteOptionsSchema,
    validateSwitchMac,
} from '../utils/switch-port-safety.js';
import { type LanProfile, type PortNetwork, parseLanProfiles, parsePortNetworks, portVlans, profileVlans } from '../utils/switch-port-vlans.js';
import { isDefiniteWriteRejection, verifyWrite } from '../utils/write-verification.js';

import type { RequestHandler } from './request.js';
import type { SiteOperations } from './site.js';

export const switchNetworkTarget = z.strictObject({
    id: z.string().trim().min(1),
    vlan: z.number().int().min(1).max(4094),
    status: z.boolean().describe('True enables this VLAN interface. False disables it.'),
});

export const switchNetworkBatch = z.strictObject({
    applyList: z
        .array(switchNetworkTarget)
        .min(1)
        .refine(
            (items) => new Set(items.map(({ id }) => id)).size === items.length && new Set(items.map(({ vlan }) => vlan)).size === items.length,
            'Each network ID and VLAN must be unique.'
        ),
});
export type SwitchNetworkBatch = z.infer<typeof switchNetworkBatch>;

// Only retain the identity, management role and enablement flag for comparison.
const networkSnapshot = z.array(z.object({ ...switchNetworkTarget.shape, mvlan: z.boolean() }));

/**
 * Controller 6.3 rejects every PUT to these narrow endpoints before changing a port. Profile assignment fails with -39855
 * because it validates a port name that endpoint cannot carry, or -33854 for profiles without VLAN configuration. Profile
 * override and PoE fail with -1001. The multi-port config PATCH accepts all three without a port name.
 */
const NARROW_ENDPOINT_REJECTIONS: Partial<Record<SwitchPortField, readonly number[]>> = {
    profileId: [-39855, -33854],
    profileOverrideEnable: [-1001],
    poeMode: [-1001],
};

interface SwitchPortTelemetry {
    switchMac?: string;
    [key: string]: unknown;
}

/**
 * Switch port and cable test operations for the Omada API.
 * Covers single-port config, batch operations, cable tests, and switch networks.
 */
export class SwitchOperations {
    constructor(
        private readonly request: RequestHandler,
        private readonly site: SiteOperations,
        private readonly buildPath: (path: string, version?: string) => string
    ) {}

    /**
     * Get full switch info including portList array (v1 API).
     */
    public async getSwitch(switchMac: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/switches/${encodeURIComponent(switchMac)}`);
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * List site-wide switch port telemetry, optionally filtered by switch MAC.
     *
     * Unlike the per-switch detail endpoint, this endpoint supports Omada
     * Agile Series switches and includes live link, traffic, STP, LLDP and PoE
     * fields. Omada requires pagination parameters, supplied by fetchPaginated.
     */
    public async listSwitchPorts(switchMac?: string, siteId?: string): Promise<SwitchPortTelemetry[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/switches/ports/poe-info`);
        const ports = await this.request.fetchPaginated<SwitchPortTelemetry>(path);

        if (!switchMac) {
            return ports;
        }

        const normalizedMac = normalizeMac(switchMac);
        return ports.filter((port) => typeof port.switchMac === 'string' && normalizeMac(port.switchMac) === normalizedMac);
    }

    public async setSwitchPortProfile(
        switchMac: string,
        port: number,
        profileId: string,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        return await this.writePorts(switchMac, [{ port, value: profileId }], 'profileId', 'profile', siteId, options);
    }

    public async setSwitchPortPoe(
        switchMac: string,
        port: number,
        poeMode: number,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        return await this.writePorts(switchMac, [{ port, value: poeMode }], 'poeMode', 'poe-mode', siteId, options);
    }

    public async setSwitchPortName(
        switchMac: string,
        port: number,
        name: string,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        return await this.writePorts(switchMac, [{ port, value: name }], 'name', 'name', siteId, options);
    }

    public async setSwitchPortStatus(
        switchMac: string,
        port: number,
        status: number,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        return await this.writePorts(switchMac, [{ port, value: status }], 'status', 'status', siteId, options);
    }

    public async setSwitchPortProfileOverride(
        switchMac: string,
        port: number,
        profileOverrideEnable: boolean,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        return await this.writePorts(
            switchMac,
            [{ port, value: profileOverrideEnable }],
            'profileOverrideEnable',
            'profile-override',
            siteId,
            options
        );
    }

    public async batchSetSwitchPortProfile(
        switchMac: string,
        portList: number[],
        profileOverrideEnable: boolean,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        return await this.writePorts(
            switchMac,
            portList.map((port) => ({ port, value: profileOverrideEnable })),
            'profileOverrideEnable',
            'profile-override',
            siteId,
            options,
            true
        );
    }

    public async batchSetSwitchPortPoe(
        switchMac: string,
        portList: number[],
        poeMode: number,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        return await this.writePorts(
            switchMac,
            portList.map((port) => ({ port, value: poeMode })),
            'poeMode',
            'poe-mode',
            siteId,
            options,
            true
        );
    }

    public async batchSetSwitchPortStatus(
        switchMac: string,
        portList: number[],
        status: number,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        return await this.writePorts(
            switchMac,
            portList.map((port) => ({ port, value: status })),
            'status',
            'status',
            siteId,
            options,
            true
        );
    }

    public async batchSetSwitchPortName(
        switchMac: string,
        portNameList: Array<{ port: number; name: string }>,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        return await this.writePorts(
            switchMac,
            portNameList.map(({ port, name }) => ({ port, value: name })),
            'name',
            'name',
            siteId,
            options,
            true
        );
    }

    /** The bundled API defines narrow setting endpoints, not a generic port PATCH. */
    public async updateSwitchPort(
        switchMac: string,
        portId: string,
        data: Record<string, unknown>,
        siteId?: string,
        options?: SwitchWriteOptions
    ): Promise<SwitchWriteResult> {
        const keys = Object.keys(data);
        if (keys.length !== 1 || !['profileId', 'poe'].includes(keys[0]))
            throw new Error(
                'updateSwitchPort supports one profileId or poe setting per call. Other fields and combined updates have no verified Open API contract; use the dedicated port tools.'
            );
        const port = portNumber(portId);
        if (port === undefined) throw new Error('portId must identify a positive physical port number.');
        if (keys[0] === 'profileId') {
            if (typeof data.profileId !== 'string') throw new Error('profileId must be a non-empty string.');
            return await this.setSwitchPortProfile(switchMac, port, data.profileId, siteId, options);
        }
        if (typeof data.poe !== 'boolean') throw new Error('poe must be a boolean.');
        return await this.setSwitchPortPoe(switchMac, port, data.poe ? 1 : 0, siteId, options);
    }

    private async writePorts(
        switchMac: string,
        targets: Array<{ port: number; value: string | number | boolean }>,
        field: SwitchPortField,
        endpoint: string,
        siteId?: string,
        options: SwitchWriteOptions = {},
        batch = false
    ): Promise<SwitchWriteResult> {
        validateSwitchMac(switchMac);
        const policy = switchWriteOptionsSchema.parse(options);
        switchPortListSchema.parse(targets.map(({ port }) => port));
        for (const { value } of targets) {
            if (field === 'name') switchPortNameSchema.parse(value);
            else if (field === 'profileId' && (typeof value !== 'string' || !value.trim())) throw new Error('profileId must be a non-empty string.');
            else if (field === 'profileOverrideEnable' && typeof value !== 'boolean') throw new Error('profileOverrideEnable must be a boolean.');
            else if ((field === 'status' || field === 'poeMode') && value !== 0 && value !== 1) throw new Error(`${field} must be 0 or 1.`);
        }
        const read = async () => switchSnapshot(await this.getSwitch(switchMac, siteId), switchMac);
        const readTelemetry = async () => {
            try {
                return await this.listSwitchPorts(switchMac, siteId);
            } catch {
                return undefined;
            }
        };
        const before = await read();
        const telemetry = await readTelemetry();
        const plan = (states: Map<number, SwitchPortState>, telemetry: SwitchPortTelemetry[] | undefined) =>
            targets.map(({ port, value }): SwitchPortOutcome => {
                const state = states.get(port);
                if (!state) throw new Error(`Port ${port} was not returned by the switch detail; no ports were written.`);
                const rows = telemetry?.filter((row) => portNumber(row.port) === port);
                const metadata = rows?.length === 1 ? rows[0] : undefined;
                const lag = state.lagPort ?? 'unknown';
                const stack =
                    state.configStack === true || metadata?.configStack === true
                        ? true
                        : typeof metadata?.configStack === 'boolean'
                          ? metadata.configStack
                          : (state.configStack ?? 'unknown');
                const uplink = state.uplinkPort ?? 'unknown';
                const mlag =
                    metadata?.configMlagPeerLink === true || metadata?.configMlagDad === true
                        ? true
                        : metadata?.configMlagPeerLink === false && metadata?.configMlagDad === false
                          ? false
                          : 'unknown';
                const changes = state[field] === value ? [] : [{ field, before: state[field], after: value }];
                const blockers: string[] = [];
                if (
                    changes.length &&
                    field !== 'name' &&
                    !policy.allowDisruption &&
                    (lag === true || stack === true || uplink === true || mlag === true)
                )
                    blockers.push('Observed LAG, uplink, stack or MLAG membership requires allowDisruption=true.');
                if (changes.length && field === 'status' && lag === true) blockers.push('The status endpoint only supports non-LAG ports.');
                if (field === 'poeMode') {
                    if (metadata?.supportPoe !== true)
                        blockers.push(
                            metadata?.supportPoe === false
                                ? 'This port explicitly does not support PoE.'
                                : 'PoE support could not be established from port telemetry.'
                        );
                    if (state.profileOverrideEnable !== true)
                        blockers.push('PoE changes require profileOverrideEnable=true; enable and verify it separately first.');
                }
                return {
                    port,
                    changes,
                    risk: { lag, uplink, stack, mlag },
                    blockers,
                    verification: {
                        status: changes.length || blockers.length ? 'not-run' : 'verified',
                        attempts: 0,
                        mismatchedFields: [],
                        unexpectedChanges: [],
                    },
                };
            });
        const outcomes = plan(before, telemetry);
        const warnings = [
            'Uplink/stack membership and PoE support may be unavailable. Unknown evidence is not a safe-port assertion; port names and live link state are not configuration evidence. Verification compares configured fields, not live link health or delivered PoE power.',
        ];
        if (field === 'profileId' || field === 'profileOverrideEnable')
            warnings.push(
                'Profile changes may alter inherited port settings; verification covers the requested field and stable identity/name, not unknown profile effects.'
            );
        const pending = outcomes.filter((outcome) => outcome.changes.length);
        let profile: LanProfile | undefined;
        if (field === 'profileId' && pending.length) {
            const [profiles, networks] = await Promise.all([this.lanProfiles(siteId), this.portNetworks(switchMac, siteId)]);
            profile = profiles?.find(({ id }) => id === targets[0].value);
            for (const outcome of pending) {
                const current = networks && portVlans(networks, outcome.port);
                outcome.profile = {
                    before: profiles?.find(({ id }) => id === outcome.changes[0].before)?.name ?? undefined,
                    after: profile?.name ?? undefined,
                };
                outcome.vlans = {
                    status: 'not-run',
                    before: current,
                    expected: profile?.vlanConfigEnable === false ? current : profile && networks && profileVlans(profile, networks),
                };
                if (profiles?.length && !profile)
                    outcome.blockers.push(
                        `LAN profile ${targets[0].value} was not found. Available profiles: ${profiles.map(({ id, name }) => `${name ?? 'unnamed'} (${id})`).join(', ')}.`
                    );
            }
            if (profile?.vlanConfigEnable === false)
                warnings.push(
                    'This profile has no VLAN configuration, so the port VLAN membership is not changed. To move the port to other VLANs, assign a profile with VLAN configuration enabled.'
                );
            else if (profile && pending.some(({ vlans }) => !vlans?.expected))
                warnings.push(
                    'The resulting VLAN membership could not be predicted, so it will be reported but not verified. Check it with listSwitchPortNetworks.'
                );
        }
        if (field === 'profileOverrideEnable' && pending.some(({ changes }) => changes[0].after === false))
            warnings.push(
                'Disabling profile override resets settings such as port isolation and LLDP-MED to the profile values, and enabling it again does not restore them. PoE may stay as it was set, so check it first if the port powers a device.'
            );
        const canApply = outcomes.every((outcome) => outcome.blockers.length === 0);
        if (policy.dryRun || !pending.length) {
            if (!policy.dryRun && !canApply)
                throw new Error(outcomes.flatMap((outcome) => outcome.blockers.map((blocker) => `Port ${outcome.port}: ${blocker}`)).join(' '));
            return {
                dryRun: policy.dryRun === true,
                written: false,
                acknowledged: false,
                verificationScope: 'configured_port_fields',
                canApply,
                ports: outcomes,
                warnings,
            };
        }
        if (!canApply)
            throw new Error(outcomes.flatMap((outcome) => outcome.blockers.map((blocker) => `Port ${outcome.port}: ${blocker}`)).join(' '));
        const fresh = await read();
        const freshTelemetry = await readTelemetry();
        const freshPlan = plan(fresh, freshTelemetry);
        if (freshPlan.some((outcome) => outcome.blockers.length))
            throw new Error('Port safety prerequisites changed during preflight; no ports were written.');
        for (const { port } of targets) {
            if (JSON.stringify(before.get(port)) !== JSON.stringify(fresh.get(port)))
                throw new Error(`Port ${port} configuration changed during preflight; no ports were written.`);
        }
        for (let index = 0; index < outcomes.length; index += 1) outcomes[index].risk = freshPlan[index].risk;
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const suffix = batch ? `multi-ports/${endpoint}` : `ports/${pending[0].port}/${endpoint}`;
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/switches/${encodeURIComponent(switchMac)}/${suffix}`);
        const data = batch
            ? field === 'name'
                ? { portNameList: pending.map((outcome) => ({ port: outcome.port, name: outcome.changes[0].after })) }
                : { portList: pending.map((outcome) => outcome.port), [field]: pending[0].changes[0].after }
            : { [field]: pending[0].changes[0].after };
        const submit = async (method: 'PUT' | 'PATCH', url: string, body: Record<string, unknown>) => {
            const response = await this.request.request<OmadaApiResponse<unknown> | null | undefined>({ method, url, data: body }, false);
            if (typeof response?.errorCode === 'number' && response.errorCode !== 0) throw new PortWriteRejected(response.errorCode);
            return response?.errorCode === 0;
        };
        let acknowledged = false;
        try {
            try {
                acknowledged = await submit('PUT', path, data);
            } catch (error) {
                if (!(error instanceof PortWriteRejected) || !NARROW_ENDPOINT_REJECTIONS[field]?.includes(error.code)) throw error;
                const body = portConfigPatch(error.code, field, pending, fresh, freshTelemetry, profile);
                const config = this.buildPath(
                    `/sites/${encodeURIComponent(resolvedSiteId)}/switches/${encodeURIComponent(switchMac)}/multi-ports/config`
                );
                try {
                    acknowledged = await submit('PATCH', config, body);
                } catch (rejection) {
                    if (!(rejection instanceof PortWriteRejected)) throw rejection;
                    throw new PortWriteRejected(
                        rejection.code,
                        `the dedicated endpoint had already rejected it (errorCode: ${error.code}). Read the port back before trying again.`
                    );
                }
            }
        } catch (error) {
            if (error instanceof PortWriteRejected)
                throw new Error(`Switch port update rejected (errorCode: ${error.code}); ${error.detail ?? 'no automatic retry was made.'}`);
            // Lost acknowledgement is reconciled with reads; never replay a port mutation.
        }
        let attempts = 0;
        const verification = await verifyWrite(
            () => {
                attempts += 1;
                return read();
            },
            (observed) => {
                let allMatch = true;
                for (const outcome of pending) {
                    const wanted = outcome.changes[0];
                    const state = observed.get(outcome.port);
                    const original = before.get(outcome.port) as SwitchPortState;
                    const preserved = (Object.keys(original) as Array<keyof SwitchPortState>).filter(
                        (key) =>
                            key !== field &&
                            key !== 'port' &&
                            !(
                                (field === 'profileId' || field === 'profileOverrideEnable') &&
                                ['status', 'poeMode', 'profileOverrideEnable'].includes(key)
                            )
                    );
                    const missing = state?.[field] === undefined || preserved.some((key) => state?.[key] === undefined);
                    const mismatchedFields = state?.[field] !== undefined && state[field] !== wanted.after ? [field] : [];
                    const unexpectedChanges = preserved.filter((key) => state?.[key] !== undefined && state[key] !== original[key]);
                    const status = mismatchedFields.length || unexpectedChanges.length ? 'mismatch' : missing ? 'unknown' : 'verified';
                    outcome.verification = { status, attempts, mismatchedFields, unexpectedChanges };
                    if (status !== 'verified') allMatch = false;
                }
                return allMatch;
            }
        );
        // If every read failed, preserve explicit unknown outcomes rather than the initial plan status.
        for (const outcome of pending) {
            if (outcome.verification.status === 'not-run' || (verification.status === 'unknown' && outcome.verification.status !== 'verified'))
                outcome.verification = { ...outcome.verification, status: 'unknown', attempts: verification.attempts };
        }
        if (field === 'profileId') await this.verifyPortVlans(switchMac, pending, siteId);
        return {
            dryRun: false,
            written: acknowledged ? true : 'unknown',
            acknowledged,
            verificationScope: 'configured_port_fields',
            canApply: true,
            ports: outcomes,
            warnings,
        };
    }

    /** Only the v2 profile list reports VLAN configuration. */
    private async lanProfiles(siteId?: string): Promise<LanProfile[] | undefined> {
        const path = this.buildPath(`/sites/${encodeURIComponent(this.site.resolveSiteId(siteId))}/lan-profiles`, 'v2');
        try {
            return parseLanProfiles(await this.request.fetchPaginated(path));
        } catch {
            return undefined;
        }
    }

    private async portNetworks(switchMac: string, siteId?: string): Promise<PortNetwork[] | undefined> {
        try {
            return parsePortNetworks(await this.listSwitchPortNetworks(switchMac, siteId));
        } catch {
            return undefined;
        }
    }

    /** The profile can change while the VLANs stay behind, so compare the membership the controller reports. */
    private async verifyPortVlans(switchMac: string, outcomes: SwitchPortOutcome[], siteId?: string): Promise<void> {
        const check = (networks: PortNetwork[] | undefined) => {
            for (const outcome of outcomes) {
                const { before, expected } = outcome.vlans ?? {};
                const after = networks && portVlans(networks, outcome.port);
                const status = !after || !expected ? 'unknown' : isDeepStrictEqual(after, expected) ? 'verified' : 'mismatch';
                outcome.vlans = { status, before, expected, after };
            }
            return outcomes.every(({ vlans }) => vlans?.status === 'verified');
        };
        if (outcomes.every(({ vlans }) => vlans?.expected)) await verifyWrite(() => this.portNetworks(switchMac, siteId), check);
        else check(await this.portNetworks(switchMac, siteId));
        for (const { vlans, verification } of outcomes) {
            if (vlans?.status !== 'mismatch') continue;
            verification.mismatchedFields.push('vlans');
            if (verification.status === 'verified') verification.status = 'mismatch';
        }
    }

    /**
     * Start a cable test on a switch (v1 API).
     */
    public async startCableTest(switchMac: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/cable-test/switches/${encodeURIComponent(switchMac)}/start`);
        const response = await this.request.post<OmadaApiResponse<unknown>>(path, {});
        return this.request.ensureSuccess(response);
    }

    /**
     * Get cable test results for a switch (v1 API).
     */
    public async getCableTestResults(switchMac: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/cable-test/switches/${encodeURIComponent(switchMac)}/full-results`);
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    private networksPath(switchMac: string, siteId?: string) {
        validateSwitchMac(switchMac);
        const site = this.site.resolveSiteId(siteId);
        return this.buildPath(`/sites/${encodeURIComponent(site)}/switches/${encodeURIComponent(switchMac)}/networks`);
    }

    /** Both switch network endpoints require page and pageSize. */
    public async getSwitchNetworks(switchMac: string, siteId?: string): Promise<unknown[]> {
        return await this.request.fetchPaginated(this.networksPath(switchMac, siteId));
    }

    public async listSwitchPortNetworks(switchMac: string, siteId?: string): Promise<unknown[]> {
        return await this.request.fetchPaginated(`${this.networksPath(switchMac, siteId)}-detail`);
    }

    /** POST changes interface enablement only. Port membership is a separate resource. */
    public async setSwitchNetworks(switchMac: string, data: SwitchNetworkBatch, siteId?: string, dryRun = true) {
        const { applyList } = switchNetworkBatch.parse(data);
        const path = this.networksPath(switchMac, siteId);
        const read = async () => {
            const parsed = networkSnapshot.safeParse(await this.request.fetchPaginated(path));
            if (!parsed.success) throw new Error('Incomplete VLAN interface identity, management flag or status. Check getSwitchNetworks.');
            return applyList.map(({ id, vlan }) => {
                const matches = parsed.data.filter((row) => row.id === id || row.vlan === vlan);
                const row = matches[0];
                if (matches.length !== 1 || row.id !== id || row.vlan !== vlan)
                    throw new Error(`VLAN ${vlan} does not uniquely match the specified network ID. Check getSwitchNetworks.`);
                if (row.mvlan) throw new Error(`Refusing to change management VLAN ${vlan}.`);
                return { id, vlan, status: row.status };
            });
        };
        const before = await read();
        const pending = applyList.filter((item, index) => item.status !== before[index].status);
        const plan = { before, requested: applyList, requestBody: { applyList: pending } };
        if (dryRun !== false || !pending.length)
            return {
                ...plan,
                dryRun: dryRun !== false,
                written: false,
                verification: { status: pending.length ? 'not-run' : 'verified', attempts: 0 },
            };

        if (!isDeepStrictEqual(before, await read())) throw new Error('VLAN interface status changed during preflight. Preview again.');
        let response: OmadaApiResponse<unknown> | undefined;
        try {
            response = await this.request.request<OmadaApiResponse<unknown>>({ method: 'POST', url: path, data: plan.requestBody }, false);
        } catch (error) {
            if (isDefiniteWriteRejection(error)) throw error;
            // Lost acknowledgements are reconciled by readback without replaying the batch.
        }
        if (response) this.request.ensureSuccess(response);
        const verification = await verifyWrite(read, (observed) => isDeepStrictEqual(observed, applyList));
        return { ...plan, dryRun: false, written: response ? true : 'unknown', verification };
    }
}

class PortWriteRejected extends Error {
    constructor(
        public readonly code: number,
        public readonly detail?: string
    ) {
        super('Controller rejected the port update');
    }
}

/**
 * Build the multi-port config PATCH. The controller keeps omitted settings except the override flags, which a profile
 * assignment resets, and it silently ignores PoE without the override flag. Unknown values are refused, never guessed.
 */
function portConfigPatch(
    code: number,
    field: SwitchPortField,
    pending: SwitchPortOutcome[],
    states: Map<number, SwitchPortState>,
    telemetry: SwitchPortTelemetry[] | undefined,
    profile: LanProfile | undefined
): Record<string, unknown> {
    const refuse = (reason: string) => new PortWriteRejected(code, `the configuration was not changed. ${reason}`);
    const portList = pending.map(({ port }) => port);
    const value = pending[0].changes[0].after;
    for (const port of portList) {
        const operation = telemetry?.find((row) => portNumber(row.port) === port)?.operation;
        if (states.get(port)?.lagPort === true || (typeof operation === 'string' && operation.toLowerCase() !== 'switching'))
            throw refuse(`Port ${port} is a LAG or mirroring port, which needs the controller UI for this change.`);
    }
    if (field === 'poeMode') return { portList, poe: value, profileOverrideEnable: true };
    if (field === 'profileOverrideEnable') return { portList, profileOverrideEnable: value };
    const { profileOverrideEnable } = states.get(portList[0]) ?? {};
    if (typeof profileOverrideEnable !== 'boolean') throw refuse('The current profile override state is unavailable.');
    if (typeof profile?.vlanConfigEnable !== 'boolean')
        throw refuse('Whether the LAN profile has VLAN configuration could not be established. Check that the account can read LAN profiles.');
    // False makes the port follow the profile VLANs; omitting it would change the profile but leave the old VLANs.
    return { portList, profileId: value, profileOverrideEnable, profileVlanOverrideEnable: !profile.vlanConfigEnable };
}
