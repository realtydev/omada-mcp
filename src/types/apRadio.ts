import type { ApRadioChangeReceipt } from '../omadaClient/networkChange.js';

/**
 * AP radio band. `5g` is the single 5 GHz radio (or 5GHz-1 on tri-band APs), `5g2` the second 5 GHz radio.
 */
export const apRadioBands = ['2g', '5g', '5g2', '6g'] as const;
export type ApRadioBand = (typeof apRadioBands)[number];

const radioBandKeys = { '2g': 'radioSetting2g', '5g': 'radioSetting5g', '5g2': 'radioSetting5g2', '6g': 'radioSetting6g' } as const;

export function apRadioBandKey(band: ApRadioBand, config: Partial<Record<string, unknown>>) {
    return band === '5g' && config.radioSetting5g === undefined && config.radioSetting5g1 !== undefined ? 'radioSetting5g1' : radioBandKeys[band];
}

/**
 * Settings that setApRadio can change on one radio band. Every field is optional; only supplied fields are sent.
 */
export interface ApRadioSettings {
    /** Enable or disable the radio */
    radioEnable?: boolean;

    /** Channel index; 0 = auto. Must be one of the AP's available channels */
    channel?: number;

    /** Channel width code: 2=20MHz, 3=40MHz, 4=2.4G auto, 5=80MHz, 6=5G auto, 7=160MHz, 8=160/80/40/20, 9=240MHz, 10=320MHz */
    channelWidth?: number;

    /** Tx power level: 0=low, 1=medium, 2=high, 3=custom, 4=auto */
    txPowerLevel?: number;

    /** Tx power in dBm; applies with txPowerLevel 3 (custom), which is implied when txPowerLevel is omitted */
    txPower?: number;
}

/** Fields of a radio band that setApRadio can change and report on. */
export type ApRadioField = 'radioEnable' | 'channel' | 'channelWidth' | 'txPowerLevel' | 'txPower';

export interface ApRadioChange {
    field: ApRadioField;

    /** Value before the write (as read from radio-config) */
    before: unknown;

    /** Requested value before a write; the value actually read back afterwards once written */
    after: unknown;
}

export interface SetApRadioResult {
    dryRun: boolean;

    /** True only when a PATCH was actually sent */
    written: boolean | 'unknown';

    band: ApRadioBand;

    /** Requested fields whose value differs from the current one (empty when nothing needs changing) */
    changes: ApRadioChange[];

    /** dryRun only: the full PATCH body that would be sent */
    requestBody?: Record<string, unknown>;

    /** Present after a write: whether the re-read showed only the requested changes and nothing else */
    rollbackReceipt?: ApRadioChangeReceipt;
    rollbackUnavailable?: string;

    verification?: {
        ok: boolean;
        /** Band fields (other than the requested ones and the derived `freq`) or other bands that differ after the write */
        unexpectedChanges: string[];
    };
}
