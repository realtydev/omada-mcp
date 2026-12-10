import { isDeepStrictEqual } from 'node:util';
import { apRadioBandKey } from '../types/apRadio.js';
import type { ApRadioBand, ApRadioChange, ApRadioField, ApRadioSettings, OmadaApiResponse, SetApRadioResult } from '../types/index.js';

import { isDefiniteWriteRejection, verifyWrite } from '../utils/write-verification.js';
import { type ApRadioChangeReceipt, apRadioChangeReceiptSchema, radioChangeConfig, sameShape } from './networkChange.js';
import type { RequestHandler } from './request.js';
import type { SiteOperations } from './site.js';

type RadioBand = Record<string, unknown>;
type RadioConfig = Record<string, RadioBand | undefined>;

interface AvailableChannelRadio {
    radioId?: number;
    apChannelDetailList?: { channel?: number; freq?: number; index?: number }[];
}

/** `radioId` values used by the available-channel endpoint. */
export const apRadioBandIds: Record<ApRadioBand, number> = { '2g': 0, '5g': 1, '5g2': 2, '6g': 3 };

/** Band fields the PATCH schema accepts. The GET also returns others (e.g. autoSwitchOffWifi) that are not sent back. */
const WRITABLE_FIELDS = ['radioEnable', 'channelRange', 'channelWidth', 'channel', 'txPower', 'txPowerLevel', 'freq', 'wirelessMode'] as const;

const REQUESTABLE_FIELDS: ApRadioField[] = ['radioEnable', 'channel', 'channelWidth', 'txPowerLevel', 'txPower'];

const VERIFY_ATTEMPTS = 3;
const VERIFY_DELAY_MS = 2000;

/**
 * AP radio operations (v1 API).
 */
export class ApRadioOperations {
    constructor(
        private readonly request: RequestHandler,
        private readonly site: SiteOperations,
        private readonly buildPath: (path: string) => string,
        private readonly controllerId?: string
    ) {}

    /**
     * Change one radio band of an AP via `PATCH /aps/{apMac}/radio-config`, then verify it stuck.
     *
     * Reads the current radio-config, overlays the requested fields on the band's current writable
     * fields and PATCHes that complete band object (the spec marks every field optional but does not
     * say whether omitted ones keep their value; a partial body was accepted with errorCode 0 yet not
     * applied on at least one EAP245). It then re-reads radio-config and throws if a requested field
     * did not take, so a controller that answers "success" without applying is not reported as done.
     *
     * `channel` is the channel INDEX from the available-channel list (0 = auto), not the channel
     * number: on a 5 GHz radio index 1 is typically channel 36. It is validated against that list and
     * `freq` is set to match, since the API corrects `channel` from `freq` when they disagree.
     * `channelWidth` is a code (2=20MHz, 3=40MHz, 4=2.4G auto, 5=80MHz, 6=5G auto, 7=160MHz,
     * 8=160/80/40/20, 9=240MHz, 10=320MHz). `txPower` needs `txPowerLevel` 3 (custom), set implicitly.
     * Reconfiguring a radio can drop every client on that band. With `dryRun`, nothing is written.
     */
    public async setApRadio(
        apMac: string,
        band: ApRadioBand,
        settings: ApRadioSettings,
        siteId?: string,
        dryRun = false,
        expectedBand?: RadioBand
    ): Promise<SetApRadioResult> {
        const requested = ApRadioOperations.buildRequested(settings);

        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const base = `/sites/${encodeURIComponent(resolvedSiteId)}/aps/${encodeURIComponent(apMac)}`;
        const configPath = this.buildPath(`${base}/radio-config`);
        const before = await this.readConfig(configPath);
        const bandKey = apRadioBandKey(band, before);
        const current = before[bandKey];
        if (current === undefined) {
            const present = Object.keys(before).filter((key) => key.startsWith('radioSetting'));
            throw new Error(`AP ${apMac} has no ${band} radio (radio-config has: ${present.join(', ') || 'none'}).`);
        }
        if (expectedBand !== undefined && !isDeepStrictEqual(current, expectedBand)) {
            throw new Error('AP radio settings changed after the plan preflight. Read the current state and preview again.');
        }

        const changes: ApRadioChange[] = REQUESTABLE_FIELDS.filter(
            (field) => requested[field] !== undefined && requested[field] !== current[field]
        ).map((field) => ({ field, before: current[field], after: requested[field] }));
        if (changes.length === 0) return { dryRun, written: false, band, changes };

        const channelChanged = changes.some(({ field }) => field === 'channel');
        const derived: RadioBand = {};
        if (channelChanged && requested.channel !== undefined && requested.channel !== '0') {
            const channels = await this.readChannels(`${base}/available-channel`, band);
            derived.freq = this.resolveFreq(channels, apMac, band, requested.channel);
            if (Array.isArray(current.channelRange) && current.channelRange.length === 0) {
                const frequencies = this.availableFrequencies(channels);
                if (frequencies.length) derived.channelRange = frequencies;
            }
        }

        const merged: RadioBand = {};
        for (const field of WRITABLE_FIELDS) {
            if (current[field] !== undefined) {
                merged[field] = current[field];
            }
        }
        Object.assign(merged, requested, derived);
        if ((requested.channel ?? current.channel) === '0') {
            // Auto channel: a stale freq would make the controller correct the channel back from it.
            delete merged.freq;
        } else if (!channelChanged && Number(current.channel) > 0) {
            // Fixed-channel readbacks return a controller index. Let the matching frequency preserve the fixed channel.
            if (typeof current.freq !== 'number' || current.freq <= 0) {
                const channels = await this.readChannels(`${base}/available-channel`, band);
                merged.freq = this.resolveFreq(channels, apMac, band, String(current.channel));
            }
            delete merged.channel;
        }
        if (dryRun) {
            return { dryRun: true, written: false, band, changes, requestBody: { [bandKey]: merged } };
        }
        if (expectedBand !== undefined && !isDeepStrictEqual((await this.readConfig(configPath))[bandKey], expectedBand)) {
            throw new Error('AP radio settings changed after the plan preflight. Read the current state and preview again.');
        }

        let response: OmadaApiResponse<unknown> | undefined;
        try {
            response = await this.request.request<OmadaApiResponse<unknown>>(
                { method: 'PATCH', url: configPath, data: { [bandKey]: merged } },
                false
            );
        } catch (error) {
            if (isDefiniteWriteRejection(error)) throw error;
            // A lost acknowledgement is reconciled with reads; never replay the radio mutation.
        }
        if (response !== undefined) this.request.ensureSuccess(response);

        let after: RadioConfig = before;
        let notApplied: ApRadioChange[] = changes;
        for (let attempt = 1; attempt <= VERIFY_ATTEMPTS; attempt++) {
            after = await this.readConfig(configPath);
            notApplied = changes.filter((change) => after[bandKey]?.[change.field] !== change.after);
            if (notApplied.length === 0) {
                break;
            }
            if (attempt < VERIFY_ATTEMPTS) {
                await new Promise((resolve) => setTimeout(resolve, VERIFY_DELAY_MS));
            }
        }

        const result: SetApRadioResult = {
            dryRun: false,
            written: response === undefined ? 'unknown' : true,
            band,
            changes: changes.map((change) => ({ ...change, after: after[bandKey]?.[change.field] })),
            verification: { ok: false, unexpectedChanges: ApRadioOperations.unexpectedChanges(before, after, bandKey, changes, derived) },
        };
        if (notApplied.length > 0) {
            const detail = notApplied.map(
                (change) =>
                    `${change.field}: requested ${JSON.stringify(change.after)}, controller kept ${JSON.stringify(after[bandKey]?.[change.field])}`
            );
            throw new Error(
                `${response === undefined ? 'The radio write outcome is unknown' : `The controller accepted the ${band} radio-config PATCH for ${apMac} (errorCode 0) but did not apply`}: ${detail.join('; ')}. ` +
                    `The value may be outside what this AP, region or channel allows. Result: ${JSON.stringify(result)}`
            );
        }
        result.verification = {
            ok: result.verification?.unexpectedChanges.length === 0,
            unexpectedChanges: result.verification?.unexpectedChanges ?? [],
        };
        const oldConfig = radioChangeConfig(before);
        const appliedConfig = radioChangeConfig(after);
        const receipt =
            this.controllerId && result.verification.ok && oldConfig && appliedConfig && sameShape(oldConfig, appliedConfig)
                ? apRadioChangeReceiptSchema.safeParse({
                      version: 1,
                      resource: 'ap-radio',
                      controllerId: this.controllerId,
                      siteId: resolvedSiteId,
                      apMac,
                      band,
                      before: oldConfig,
                      applied: appliedConfig,
                  })
                : undefined;
        if (receipt?.success) result.rollbackReceipt = receipt.data;
        else if (this.controllerId)
            result.rollbackUnavailable = 'Complete, shape-preserving radio evidence and verified preservation are required for rollback.';
        return result;
    }

    public async rollbackApRadioChange(receipt: ApRadioChangeReceipt, dryRun = true): Promise<unknown> {
        const parsed = apRadioChangeReceiptSchema.parse(receipt);
        if (!this.controllerId || parsed.controllerId !== this.controllerId) throw new Error('Rollback receipt belongs to a different controller');
        if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean');
        const base = `/sites/${encodeURIComponent(parsed.siteId)}/aps/${encodeURIComponent(parsed.apMac)}`;
        const path = this.buildPath(`${base}/radio-config`);
        const current = radioChangeConfig(await this.readConfig(path));
        if (isDeepStrictEqual(current, parsed.before))
            return { operation: 'rollback', resource: parsed.resource, dryRun, written: false, verification: { status: 'verified', attempts: 0 } };
        if (!current || !isDeepStrictEqual(current, parsed.applied))
            throw new Error('Rollback refused: AP radio settings changed after this receipt was issued.');
        const bandKey = apRadioBandKey(parsed.band, parsed.before);
        const desired = parsed.before[bandKey]!;
        if (desired.channel && desired.channel !== '0') {
            const channels = await this.readChannels(`${base}/available-channel`, parsed.band);
            const freq = this.resolveFreq(channels, parsed.apMac, parsed.band, desired.channel);
            if (freq !== desired.freq) throw new Error('Rollback refused: the original channel/frequency is no longer available.');
        }
        // Channel validation performs another controller read. Refuse drift introduced during
        // that preflight before returning a preview or submitting the single restoration write.
        const fresh = radioChangeConfig(await this.readConfig(path));
        if (!fresh || !isDeepStrictEqual(fresh, parsed.applied))
            throw new Error('Rollback refused: AP radio settings changed while preparing restoration.');
        const result = {
            operation: 'rollback',
            resource: parsed.resource,
            siteId: parsed.siteId,
            apMac: parsed.apMac,
            band: parsed.band,
            requestBody: { [bandKey]: desired },
        };
        if (dryRun) return { ...result, dryRun: true, written: false, verified: false };
        let response: OmadaApiResponse<unknown> | undefined;
        try {
            response = await this.request.request<OmadaApiResponse<unknown>>({ method: 'PATCH', url: path, data: result.requestBody }, false);
        } catch (error) {
            if (isDefiniteWriteRejection(error)) throw error;
        }
        if (response !== undefined) this.request.ensureSuccess(response);
        const acknowledged = response !== undefined;
        const verification = await verifyWrite(
            () => this.readConfig(path),
            (value) => isDeepStrictEqual(radioChangeConfig(value), parsed.before)
        );
        const verified = verification.status === 'verified';
        return {
            ...result,
            dryRun: false,
            written: acknowledged ? true : 'unknown',
            verified,
            verification: { status: verification.status, attempts: verification.attempts },
            ...(verified
                ? { rollbackReceipt: apRadioChangeReceiptSchema.parse({ ...parsed, before: parsed.applied, applied: parsed.before }) }
                : { warning: 'Restoration could not be verified; no rollback receipt was issued. Do not replay an uncertain write.' }),
        };
    }

    private static buildRequested(settings: ApRadioSettings): Partial<Record<ApRadioField, unknown>> & { channel?: string; channelWidth?: string } {
        const requested: Partial<Record<ApRadioField, unknown>> & { channel?: string; channelWidth?: string } = {};
        if (settings.radioEnable !== undefined) {
            requested.radioEnable = settings.radioEnable;
        }
        if (settings.channel !== undefined) {
            requested.channel = String(settings.channel);
        }
        if (settings.channelWidth !== undefined) {
            requested.channelWidth = String(settings.channelWidth);
        }
        if (settings.txPowerLevel !== undefined) {
            requested.txPowerLevel = settings.txPowerLevel;
        }
        if (settings.txPower !== undefined) {
            if (settings.txPowerLevel !== undefined && settings.txPowerLevel !== 3) {
                throw new Error('txPower can only be set with txPowerLevel 3 (custom); omit txPowerLevel or use 3.');
            }
            requested.txPower = settings.txPower;
            requested.txPowerLevel = 3;
        }
        if (Object.keys(requested).length === 0) {
            throw new Error('At least one radio setting (radioEnable, channel, channelWidth, txPowerLevel, txPower) must be provided.');
        }
        return requested;
    }

    public async getRadioConfig(apMac: string, siteId?: string): Promise<RadioConfig> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        return await this.readConfig(this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/aps/${encodeURIComponent(apMac)}/radio-config`));
    }

    private async readConfig(path: string): Promise<RadioConfig> {
        const response = await this.request.get<OmadaApiResponse<RadioConfig>>(path);
        const config = this.request.ensureSuccess(response);
        if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('The controller returned malformed radio configuration.');
        return config;
    }

    /**
     * Look up the frequency for a channel index in the AP's available-channel list, rejecting indexes that are not listed.
     */
    private async readChannels(relativePath: string, band: ApRadioBand): Promise<NonNullable<AvailableChannelRadio['apChannelDetailList']>> {
        const response = await this.request.get<OmadaApiResponse<AvailableChannelRadio[]>>(this.buildPath(relativePath));
        const radio = this.request.ensureSuccess(response).find((entry) => entry.radioId === apRadioBandIds[band]);
        return radio?.apChannelDetailList ?? [];
    }

    private availableFrequencies(channels: NonNullable<AvailableChannelRadio['apChannelDetailList']>): number[] {
        return [...new Set(channels.flatMap(({ freq }) => (typeof freq === 'number' && Number.isInteger(freq) && freq > 0 ? [freq] : [])))];
    }

    private resolveFreq(
        channels: NonNullable<AvailableChannelRadio['apChannelDetailList']>,
        apMac: string,
        band: ApRadioBand,
        channelIndex: string
    ): number {
        const match = channels.find((entry) => String(entry.index) === channelIndex);
        if (match?.freq === undefined) {
            const valid = channels.map((entry) => `${entry.index} (channel ${entry.channel}, ${entry.freq} MHz)`).join(', ');
            throw new Error(
                `Channel index ${channelIndex} is not available on the ${band} radio of ${apMac}. \`channel\` is the channel INDEX, not the channel number. Available: ${valid || 'none'}.`
            );
        }
        return match.freq;
    }

    /**
     * Everything that differs between two reads other than the requested fields and `freq` (which follows `channel`).
     */
    private static unexpectedChanges(
        before: RadioConfig,
        after: RadioConfig,
        bandKey: string,
        changes: ApRadioChange[],
        derived: RadioBand
    ): string[] {
        const unexpected: string[] = [];
        const beforeBand = before[bandKey] ?? {};
        const afterBand = after[bandKey] ?? {};
        const requestedFields = new Set<string>(changes.map((change) => change.field));
        if (requestedFields.has('channel') || String(beforeBand.channel) === '0') requestedFields.add('freq');
        if (derived.freq !== undefined && afterBand.freq !== derived.freq) unexpected.push(`${bandKey}.freq`);
        for (const field of new Set([...Object.keys(beforeBand), ...Object.keys(afterBand)])) {
            if (field === 'channelRange' && derived.channelRange !== undefined && isDeepStrictEqual(afterBand[field], derived.channelRange)) continue;
            if (!requestedFields.has(field) && JSON.stringify(beforeBand[field]) !== JSON.stringify(afterBand[field])) {
                unexpected.push(`${bandKey}.${field}`);
            }
        }
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (key !== bandKey && JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
                unexpected.push(key);
            }
        }
        return unexpected;
    }
}
