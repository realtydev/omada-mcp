import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { type ApRadioBand, apRadioBands } from '../types/apRadio.js';
import type { OmadaApiResponse } from '../types/index.js';
import { apMacSchema } from '../utils/ap-mac.js';
import { isDefiniteWriteRejection, verifyWrite } from '../utils/write-verification.js';
import type { RequestHandler } from './request.js';
import type { SiteOperations } from './site.js';

export const apLoadBalanceSettingsSchema = z.strictObject({
    maxClientsEnable: z.boolean().optional(),
    maxClients: z.number().int().min(1).max(512).optional(),
    rssiEnable: z.boolean().optional(),
    threshold: z.number().int().min(-95).max(0).optional(),
});
export type ApLoadBalanceSettings = z.infer<typeof apLoadBalanceSettingsSchema>;
type Field = keyof ApLoadBalanceSettings;
type Configuration = Partial<Record<`${Field}${ApRadioBand | '5g1'}` | 'enable', number | boolean>>;
const fields = ['maxClientsEnable', 'maxClients', 'rssiEnable', 'threshold'] as const;

function bandSuffix(config: Configuration, band: ApRadioBand) {
    return band === '5g' && !fields.some((field) => Object.hasOwn(config, `${field}5g`)) ? '5g1' : band;
}

function loadBalanceBand(config: Configuration, band: ApRadioBand): ApLoadBalanceSettings {
    const suffix = bandSuffix(config, band);
    return Object.fromEntries(
        fields.filter((field) => Object.hasOwn(config, `${field}${suffix}`)).map((field) => [field, config[`${field}${suffix}`]])
    );
}

export class ApLoadBalanceOperations {
    constructor(
        private readonly request: RequestHandler,
        private readonly site: SiteOperations,
        private readonly buildPath: (path: string) => string
    ) {}

    private path(apMac: string, siteId?: string) {
        return this.buildPath(`/sites/${encodeURIComponent(this.site.resolveSiteId(siteId))}/aps/${apMacSchema.parse(apMac)}/load-balance`);
    }

    private async read(path: string): Promise<Configuration> {
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);
        const raw = z.record(z.string(), z.unknown()).parse(this.request.ensureSuccess(response));
        const config: Configuration = {};
        if (Object.hasOwn(raw, 'enable')) {
            if (typeof raw.enable !== 'boolean') throw new Error('Controller returned an invalid load-balancing value for enable.');
            config.enable = raw.enable;
        }
        for (const band of [...apRadioBands, '5g1'] as const) {
            for (const field of fields) {
                const key = `${field}${band}` as const;
                if (!Object.hasOwn(raw, key)) continue;
                const value = raw[key];
                if (field.endsWith('Enable') ? typeof value !== 'boolean' : !Number.isInteger(value)) {
                    throw new Error(`Controller returned an invalid load-balancing value for ${key}.`);
                }
                if (typeof value === 'number' || typeof value === 'boolean') config[key] = value;
            }
        }
        if (!Object.keys(config).length) throw new Error('Controller returned no supported AP load-balancing fields.');
        return config;
    }

    public async getApLoadBalance(apMac: string, siteId?: string) {
        const config = await this.read(this.path(apMac, siteId));
        return Object.fromEntries(apRadioBands.map((band) => [band, loadBalanceBand(config, band)])) as Record<ApRadioBand, ApLoadBalanceSettings>;
    }

    public async setApLoadBalance(
        apMac: string,
        band: ApRadioBand,
        settings: ApLoadBalanceSettings,
        siteId?: string,
        dryRun = true,
        expectedBand?: ApLoadBalanceSettings
    ) {
        if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean.');
        const parsed = apLoadBalanceSettingsSchema.parse(settings);
        const requested = fields.filter((field) => parsed[field] !== undefined);
        if (!requested.length) throw new Error('Supply at least one load-balancing setting.');

        const path = this.path(apMac, siteId);
        const current = await this.read(path);
        const before = loadBalanceBand(current, band);
        if (expectedBand !== undefined && !isDeepStrictEqual(expectedBand, before)) {
            throw new Error('AP load-balancing settings changed after the plan preflight. Read the current state and preview again.');
        }
        for (const field of requested) {
            if (before[field] === undefined) throw new Error(`The controller does not report ${field} on the ${band} radio.`);
        }
        const after = { ...before, ...Object.fromEntries(requested.map((field) => [field, parsed[field]])) };
        if (parsed.threshold !== undefined && after.rssiEnable !== true) throw new Error('Enable the RSSI threshold when setting a threshold value.');
        if (parsed.rssiEnable === true && before.threshold === undefined)
            throw new Error('The controller does not report a threshold value for this band.');
        if (parsed.maxClientsEnable === true && before.maxClients === undefined)
            throw new Error('The controller does not report a client limit for this band.');

        const changes = requested
            .filter((field) => before[field] !== after[field])
            .map((field) => ({ field, before: before[field], after: after[field] }));
        const warnings: string[] = [];
        if (after.rssiEnable && after.threshold !== undefined && after.threshold > -70)
            warnings.push('This RSSI threshold may reject clients at the edge of coverage.');
        if (band === '2g' && after.rssiEnable) warnings.push('An RSSI threshold on 2.4 GHz may disconnect weak-signal IoT devices.');
        const result = { band, before, after, changes, warnings };
        if (!changes.length) return { ...result, dryRun, written: false as const };

        const suffix = bandSuffix(current, band);
        const requestBody: Configuration = { ...current, ...Object.fromEntries(requested.map((field) => [`${field}${suffix}`, parsed[field]])) };
        if (dryRun) return { ...result, dryRun: true as const, written: false as const, requestBody };

        if (!isDeepStrictEqual(current, await this.read(path)))
            throw new Error('AP load-balancing settings changed during preflight. Preview the change again.');
        let response: OmadaApiResponse<unknown> | undefined;
        try {
            response = await this.request.request<OmadaApiResponse<unknown>>({ method: 'PATCH', url: path, data: requestBody }, false);
        } catch (error) {
            if (isDefiniteWriteRejection(error)) throw error;
        }
        if (response !== undefined) this.request.ensureSuccess(response);

        const verification = await verifyWrite(
            () => this.read(path),
            (readback) => isDeepStrictEqual(requestBody, readback)
        );
        const observed = verification.observed;
        const requestedKeys = new Set<string>(requested.map((field) => `${field}${suffix}`));
        const differences = observed
            ? [...new Set([...Object.keys(requestBody), ...Object.keys(observed)])].filter(
                  (key) => requestBody[key as keyof Configuration] !== observed[key as keyof Configuration]
              )
            : [];
        return {
            ...result,
            after: observed ? loadBalanceBand(observed, band) : undefined,
            dryRun: false as const,
            written: response === undefined ? ('unknown' as const) : (true as const),
            verification: {
                status: verification.status,
                attempts: verification.attempts,
                mismatchedFields: differences.filter((field) => requestedKeys.has(field)),
                unexpectedChanges: differences.filter((field) => !requestedKeys.has(field)),
            },
        };
    }
}
