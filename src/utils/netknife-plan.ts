import { z } from 'zod';
import { type ApRadioBand, apRadioBands } from '../types/apRadio.js';
import { apMacSchema } from './ap-mac.js';

export const netknifeFormat = 'netknife-omada/1';
export const maxNetknifeAps = 128;
export const maxNetknifePlanBytes = 1024 * 1024;

export const netknifeBandSchema = z.enum([...apRadioBands, '5g1']);
export type NetknifeBand = z.infer<typeof netknifeBandSchema>;
export function netknifeBand(band: NetknifeBand): ApRadioBand {
    return band === '5g1' ? '5g' : band;
}

export const netknifePowerModes = ['low', 'medium', 'high', 'custom', 'auto'] as const;
export const netknifeWidthCodes = { 20: 2, 40: 3, 80: 5, 160: 7, 240: 9, 320: 10 } as const;
const widths = z.union([z.literal(20), z.literal(40), z.literal(80), z.literal(160), z.literal(240), z.literal(320)]);
const channel = z.union([z.number().int().positive(), z.literal('auto')]);
const width = z.union([widths, z.literal('auto')]);
const powerMode = z.enum(netknifePowerModes);
export const netknifeRadioSettingsSchema = z.strictObject({
    enabled: z.boolean().nullish(),
    channel: channel.nullish(),
    width: width.nullish(),
    txPowerMode: powerMode.nullish(),
    txPower: z.number().int().min(1).max(30).nullish(),
});
export const netknifeRadioChangeSchema = netknifeRadioSettingsSchema
    .extend({
        // Planners may carry read-only capabilities alongside desired settings.
        channels: z.array(z.number().int().positive()).max(256).optional(),
        widths: z.array(widths).max(16).optional(),
    })
    .refine((radio) => radio.txPower == null || radio.txPowerMode == null || radio.txPowerMode === 'custom', {
        path: ['txPowerMode'],
        message: 'Specify custom mode when setting transmit power.',
    });
const currentRadio = z.object({
    enabled: z.boolean().nullish(),
    channel: channel.nullish(),
    width: width.nullish(),
    txPowerMode: powerMode.nullish(),
    txPower: z.number().int().nullish(),
});
export const netknifeLoadBalance = z
    .strictObject({
        rssiEnable: z.boolean(),
        threshold: z.number().int().min(-95).max(-40).optional(),
    })
    .refine((settings) => !settings.rssiEnable || settings.threshold !== undefined, {
        path: ['threshold'],
        message: 'A threshold is required when RSSI filtering is enabled.',
    });
const currentLoadBalance = z.object({ rssiEnable: z.boolean(), threshold: z.number().int().optional() });

function singleFiveGig(value: Partial<Record<NetknifeBand, unknown>> | null | undefined): boolean {
    return !(value?.['5g'] && value['5g1']);
}

const loadBalance = z
    .partialRecord(netknifeBandSchema, netknifeLoadBalance.nullish())
    .refine(singleFiveGig, 'Use either 5g or 5g1 for the first 5 GHz radio.');
const current = z
    .strictObject({
        '2g': currentRadio.nullish(),
        '5g': currentRadio.nullish(),
        '5g1': currentRadio.nullish(),
        '5g2': currentRadio.nullish(),
        '6g': currentRadio.nullish(),
        loadBalance: z.partialRecord(netknifeBandSchema, currentLoadBalance.nullish()).refine(singleFiveGig).nullish(),
    })
    .refine(singleFiveGig, 'Use either 5g or 5g1 in the current radio settings.');

const advisory = z.union([
    z.string().max(1024),
    z.object({
        name: z.string().max(256).nullish(),
        mac: z.string().max(64).nullish(),
        text: z.string().max(1024).nullish(),
        reason: z.string().max(1024).nullish(),
        code: z.string().max(128).nullish(),
        band: z.string().max(16).nullish(),
        aps: z.array(z.string().max(256)).max(maxNetknifeAps).optional(),
    }),
]);
const planSchema = z.object({
    format: z.literal(netknifeFormat),
    kind: z.literal('plan'),
    site: z.string().max(256).optional(),
    generated: z.string().max(64).optional(),
    aps: z
        .array(
            z
                .object({
                    name: z.string().trim().min(1).max(256).nullish(),
                    mac: apMacSchema.nullish(),
                    radios: z
                        .partialRecord(netknifeBandSchema, netknifeRadioChangeSchema.nullish())
                        .refine(singleFiveGig, 'Use either 5g or 5g1 for the first 5 GHz radio.')
                        .default({}),
                    loadBalance: loadBalance.nullish(),
                    current: current.nullish(),
                })
                .refine((ap) => Boolean(ap.mac || ap.name), 'An AP MAC address or name is required.')
        )
        .max(maxNetknifeAps),
    warnings: z.array(advisory).max(maxNetknifeAps).nullish(),
    unmanaged: z.array(advisory).max(maxNetknifeAps).nullish(),
    unchanged: z.array(advisory).max(maxNetknifeAps).nullish(),
});
export type NetknifePlan = z.infer<typeof planSchema>;
export type NetknifeRadioChange = z.infer<typeof netknifeRadioChangeSchema>;

/** Legacy planners emitted strings in current-state evidence. Only normalize fields that cannot drive a write. */
export function parseNetknifePlan(input: unknown): { plan: NetknifePlan; warnings: string[] } {
    const json = typeof input === 'string' ? input : JSON.stringify(input);
    if (!json || Buffer.byteLength(json) > maxNetknifePlanBytes) throw new Error('Provide a NetKnife plan of at most 1 MiB.');
    const raw: unknown = JSON.parse(json);
    const warnings: string[] = [];
    const envelope = z.object({ aps: z.array(z.unknown()).max(maxNetknifeAps) }).parse(raw);
    for (const [index, ap] of envelope.aps.entries()) {
        if (ap === null || typeof ap !== 'object' || !('current' in ap) || !ap.current || typeof ap.current !== 'object') continue;
        const normalized: string[] = [];
        for (const [band, radio] of Object.entries(ap.current)) {
            if (band === 'loadBalance' || !radio || typeof radio !== 'object') continue;
            for (const field of ['channel', 'width', 'txPower'] as const) {
                const value: unknown = radio[field];
                if (typeof value !== 'string' || value === 'auto') continue;
                if (value.trim() === '') radio[field] = null;
                else if (/^-?\d+$/.test(value.trim())) radio[field] = field === 'channel' && Number(value) === 0 ? 'auto' : Number(value);
                else continue;
                normalized.push(`${band}.${field}`);
            }
        }
        if (normalized.length) warnings.push(`AP ${index + 1} uses legacy strings in current: ${normalized.join(', ')}.`);
    }
    return { plan: planSchema.parse(raw), warnings };
}
