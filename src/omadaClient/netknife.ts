import { z } from 'zod';
import { type ApRadioBand, type ApRadioSettings, apRadioBandKey, apRadioBands } from '../types/apRadio.js';
import type { OmadaDeviceInfo } from '../types/index.js';
import { apMacSchema } from '../utils/ap-mac.js';
import {
    maxNetknifeAps,
    type NetknifeBand,
    type NetknifePlan,
    type NetknifeRadioChange,
    netknifeBand,
    netknifeFormat,
    netknifePowerModes,
    netknifeRadioChangeSchema,
    netknifeWidthCodes,
    parseNetknifePlan,
} from '../utils/netknife-plan.js';
import type { ApLoadBalanceOperations, ApLoadBalanceSettings } from './apLoadBalance.js';
import { type ApRadioOperations, apRadioBandIds } from './apRadio.js';
import type { DeviceOperations } from './device.js';
import type { SiteOperations } from './site.js';

const autoWidthCodes: Record<ApRadioBand, number> = { '2g': 4, '5g': 6, '5g2': 6, '6g': 8 };
const widthByCode: Partial<Record<number, number>> = { 2: 20, 3: 40, 5: 80, 7: 160, 9: 240, 10: 320 };
const radioFields = ['enabled', 'channel', 'width', 'txPowerMode', 'txPower'] as const;
const channelSchema = z.object({
    channel: z.number().int().positive(),
    freq: z.number().int().positive(),
    index: z.number().int().positive(),
    availableChannelWidthList: z.array(z.number()).max(16).optional(),
});
const availableSchema = z.array(z.object({ radioId: z.number(), apChannelDetailList: z.array(z.unknown()).max(256) })).max(16);
type Channel = z.infer<typeof channelSchema>;
type RadioConfig = Awaited<ReturnType<ApRadioOperations['getRadioConfig']>>;
type BalanceConfig = Awaited<ReturnType<ApLoadBalanceOperations['getApLoadBalance']>>;
interface RadioState {
    enabled: boolean;
    channel: number | 'auto';
    width: number | 'auto';
    txPowerMode: (typeof netknifePowerModes)[number];
    txPower: number | null;
    channels: number[];
    widths: number[];
}
export interface NetknifeApState {
    mac: string;
    name: string;
    ip: string | null;
    model: string | null;
    radios: Partial<Record<ApRadioBand, RadioState>>;
    loadBalance?: Partial<Record<ApRadioBand, { rssiEnable: boolean; threshold?: number }>>;
    error?: string;
    loadBalanceError?: string;
}
interface ApSnapshot {
    state: NetknifeApState;
    config?: RadioConfig;
    channels: Partial<Record<ApRadioBand, Channel[]>>;
    balance?: BalanceConfig;
}
interface PlanStep {
    band: ApRadioBand;
    kind: 'radio' | 'loadBalance';
    preview: StepResult;
    apply: () => Promise<StepResult>;
    proposedChannel?: number;
}
type StepResult = Awaited<ReturnType<ApRadioOperations['setApRadio']> | ReturnType<ApLoadBalanceOperations['setApLoadBalance']>>;
type PlanEntry = NetknifePlan['aps'][number];
interface PlanTarget {
    name: string | null;
    mac: string | null;
    status: 'planned' | 'error' | 'skipped' | 'unchanged';
    reason?: string;
    mismatches?: string[];
    steps?: PlanStep[];
}
export interface NetknifeStateOptions {
    siteId?: string;
    siteName?: string;
}
export interface ApplyNetknifeOptions {
    siteId?: string;
    dryRun?: boolean;
    force?: boolean;
    stopOnError?: boolean;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

const countryAliases = new Map([
    ['uk', 'GB'],
    ['united states of america', 'US'],
    ['russian federation', 'RU'],
    ['czech republic', 'CZ'],
    ['republic of korea', 'KR'],
]);
let regions: Map<string, string> | undefined;
function countryCode(value: unknown): string | null {
    if (typeof value !== 'string' || !value.trim()) return null;
    const region = value.trim();
    const alias = countryAliases.get(region.toLowerCase());
    if (alias) return alias;
    if (/^[a-z]{2}$/i.test(region)) return region.toUpperCase();
    if (!regions) {
        const names = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
        regions = new Map();
        for (const first of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
            for (const second of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
                const code = first + second;
                const name = names.of(code);
                if (name) regions.set(name.toLowerCase(), code);
            }
        }
    }
    return regions.get(region.toLowerCase()) ?? null;
}

function radioState(raw: Record<string, unknown>, details: Channel[]): RadioState | undefined {
    if (typeof raw.channel !== 'number' && typeof raw.channel !== 'string') return undefined;
    const channelIndex = Number(raw.channel);
    const channel =
        channelIndex === 0
            ? 'auto'
            : (details.find(({ freq }) => freq === Number(raw.freq)) ?? details.find(({ index }) => index === channelIndex))?.channel;
    const code = Number(raw.channelWidth);
    const width = [4, 6, 8].includes(code) ? 'auto' : widthByCode[code];
    const txPowerMode = netknifePowerModes[Number(raw.txPowerLevel)];
    if (typeof raw.radioEnable !== 'boolean' || channel === undefined || width === undefined || txPowerMode === undefined) return undefined;
    return {
        enabled: raw.radioEnable,
        channel,
        width,
        txPowerMode,
        txPower: txPowerMode === 'custom' && typeof raw.txPower === 'number' ? raw.txPower : null,
        channels: [...new Set(details.map((detail) => detail.channel))].sort((a, b) => a - b),
        widths: [...new Set(details.flatMap((detail) => detail.availableChannelWidthList ?? []))].sort((a, b) => a - b),
    };
}

function radioSettings(band: ApRadioBand, change: NetknifeRadioChange, current: RadioState | undefined, details: Channel[]): ApRadioSettings {
    if (!radioFields.some((field) => change[field] != null)) return {};
    if (!current) throw new Error(`No usable ${band} radio configuration was available for this AP.`);
    const settings: ApRadioSettings = {};
    if (change.enabled != null) settings.radioEnable = change.enabled;
    const targetChannel = change.channel ?? current.channel;
    const targetWidth = change.width ?? current.width;
    const detail = typeof targetChannel === 'number' ? details.find((item) => item.channel === targetChannel) : undefined;
    if (change.channel != null) {
        if (change.channel !== 'auto' && !detail) throw new Error(`${band} channel ${change.channel} is unavailable on this AP.`);
        settings.channel = change.channel === 'auto' ? 0 : detail!.index;
    }
    if (change.width != null) {
        if (change.width !== 'auto' && !current.widths.includes(change.width))
            throw new Error(`${band} width ${change.width} MHz is unavailable on this AP.`);
        settings.channelWidth = change.width === 'auto' ? autoWidthCodes[band] : netknifeWidthCodes[change.width];
    }
    if (
        (change.channel != null || change.width != null) &&
        typeof targetWidth === 'number' &&
        detail?.availableChannelWidthList?.length &&
        !detail.availableChannelWidthList.includes(targetWidth)
    ) {
        throw new Error(`${band} channel ${targetChannel} does not support ${targetWidth} MHz on this AP.`);
    }
    if (change.txPowerMode != null) settings.txPowerLevel = netknifePowerModes.indexOf(change.txPowerMode);
    if (change.txPowerMode === 'custom' && change.txPower == null && current.txPower === null) {
        throw new Error(`${band} needs a transmit power value when switching to custom power mode.`);
    }
    if (change.txPower != null) {
        if ((change.txPowerMode ?? current.txPowerMode) !== 'custom') throw new Error(`${band} must use custom power mode to set transmit power.`);
        settings.txPower = change.txPower;
    }
    return settings;
}

function radioTarget(ap: ApSnapshot, label: NetknifeBand, change: NetknifeRadioChange) {
    if (label === '5g1' && ap.config?.radioSetting5g && ap.config.radioSetting5g1) {
        throw new Error('The controller reports both 5g and 5g1 settings for the same radio ID. This target is ambiguous.');
    }
    const band = netknifeBand(label);
    const settings = radioSettings(band, change, ap.state.radios[band], ap.channels[band] ?? []);
    if (!Object.keys(settings).length) return undefined;
    const expected = ap.config?.[apRadioBandKey(band, ap.config)];
    if (expected === undefined) throw new Error(`No ${band} radio preflight configuration was available.`);
    return { band, settings, expected };
}

function differences(entry: PlanEntry, state: NetknifeApState): string[] {
    const { current } = entry;
    if (!current) return [];
    const { loadBalance, ...radios } = current;
    const mismatches: string[] = [];
    for (const band of apRadioBands) {
        const expected = radios[band] ?? (band === '5g' ? radios['5g1'] : undefined);
        const actual = state.radios[band];
        for (const field of radioFields) if (expected?.[field] != null && expected[field] !== actual?.[field]) mismatches.push(`${band}.${field}`);
        const expectedBalance = loadBalance?.[band] ?? (band === '5g' ? loadBalance?.['5g1'] : undefined);
        const actualBalance = state.loadBalance?.[band];
        if (expectedBalance && expectedBalance.rssiEnable !== actualBalance?.rssiEnable) mismatches.push(`${band}.loadBalance.rssiEnable`);
        if (expectedBalance?.threshold !== undefined && expectedBalance.threshold !== actualBalance?.threshold)
            mismatches.push(`${band}.loadBalance.threshold`);
    }
    return mismatches;
}

function coChannelWarnings(targets: PlanTarget[]): string[] {
    const assignments = new Map<string, Set<string>>();
    for (const target of targets) {
        for (const step of target.steps ?? []) {
            if (step.proposedChannel === undefined) continue;
            const key = `${step.band.startsWith('5g') ? '5 GHz' : step.band === '2g' ? '2.4 GHz' : '6 GHz'} channel ${step.proposedChannel}`;
            const aps = assignments.get(key) ?? new Set<string>();
            aps.add(target.name ?? target.mac ?? 'AP');
            assignments.set(key, aps);
        }
    }
    return [...assignments]
        .filter(([, aps]) => aps.size >= 3)
        .map(([channel, aps]) => `The plan assigns ${aps.size} enabled APs to ${channel}: ${[...aps].join(', ')}.`);
}

export class NetknifeOperations {
    constructor(
        private readonly sites: Pick<SiteOperations, 'resolveSiteId' | 'listSites'>,
        private readonly devices: Pick<DeviceOperations, 'listDevices' | 'getApAvailableChannels'>,
        private readonly radios: Pick<ApRadioOperations, 'getRadioConfig' | 'setApRadio'>,
        private readonly balance: Pick<ApLoadBalanceOperations, 'getApLoadBalance' | 'setApLoadBalance'>
    ) {}

    private async collectAp(device: OmadaDeviceInfo, siteId: string, includeLoadBalance = true): Promise<ApSnapshot> {
        const mac = apMacSchema.parse(device.mac);
        const state: NetknifeApState = { mac, name: device.name || mac, ip: device.ip ?? null, model: device.model ?? null, radios: {} };
        const channels: ApSnapshot['channels'] = {};
        const [config, available] = await Promise.allSettled([
            this.radios.getRadioConfig(mac, siteId),
            this.devices.getApAvailableChannels(mac, siteId),
        ]);
        if (config.status === 'rejected') {
            state.error = `Radio configuration unavailable: ${errorMessage(config.reason)}`;
            return { state, channels };
        }
        if (available.status === 'rejected') state.error ??= `Available channels unavailable: ${errorMessage(available.reason)}`;
        if (available.status === 'fulfilled') {
            const parsed = availableSchema.safeParse(available.value);
            if (!parsed.success) state.error = 'The controller returned malformed available-channel data.';
            for (const band of apRadioBands) {
                const raw = config.value[apRadioBandKey(band, config.value)];
                if (!raw) continue;
                const details = parsed.data?.find((entry) => entry.radioId === apRadioBandIds[band])?.apChannelDetailList ?? [];
                channels[band] = details.flatMap((entry) => {
                    const match = channelSchema.safeParse(entry);
                    return match.success ? [match.data] : [];
                });
                const radio = radioState(raw, channels[band]);
                if (radio) state.radios[band] = radio;
                else state.error ??= `The controller returned incomplete ${band} radio state.`;
            }
            if (!Object.keys(state.radios).length) state.error ??= 'The controller returned no usable radio settings.';
        }
        if (!includeLoadBalance) return { state, channels, config: config.value };
        let balance: BalanceConfig | undefined;
        try {
            balance = await this.balance.getApLoadBalance(mac, siteId);
            state.loadBalance = {};
            for (const band of apRadioBands) {
                const { rssiEnable, threshold } = balance[band];
                if (rssiEnable !== undefined) state.loadBalance[band] = { rssiEnable, ...(threshold === undefined ? {} : { threshold }) };
            }
        } catch (error) {
            state.loadBalanceError = `AP load balancing unavailable: ${errorMessage(error)}`;
        }
        return { state, channels, config: config.value, balance };
    }

    private async collect(siteId: string, siteName?: string) {
        const [devices, sites] = await Promise.allSettled([this.devices.listDevices(siteId, { maxRecords: 2000 }), this.sites.listSites()]);
        if (devices.status === 'rejected') throw devices.reason;
        const site = sites.status === 'fulfilled' ? sites.value.find((entry) => entry.siteId === siteId) : undefined;
        const aps = devices.value.filter((device) => device.type?.toLowerCase() === 'ap');
        if (aps.length > maxNetknifeAps) throw new Error(`NetKnife supports up to ${maxNetknifeAps} APs per site export.`);
        const snapshots: ApSnapshot[] = [];
        const warnings: string[] = [];
        const seen = new Set<string>();
        for (const device of aps) {
            const mac = apMacSchema.safeParse(device.mac);
            if (!mac.success) {
                warnings.push('An inventory AP had an invalid MAC address and was omitted.');
                continue;
            }
            if (seen.has(mac.data)) throw new Error('The site inventory returned duplicate AP MAC addresses.');
            seen.add(mac.data);
            const snapshot = await this.collectAp(device, siteId);
            for (const warning of [snapshot.state.error, snapshot.state.loadBalanceError])
                if (warning) warnings.push(`${snapshot.state.name}: ${warning}`);
            snapshots.push(snapshot);
        }
        const state = {
            format: netknifeFormat,
            kind: 'state' as const,
            site: siteName ?? site?.name ?? siteId,
            omadaSite: site?.name ?? null,
            generated: new Date().toISOString(),
            country: countryCode(site?.region),
            aps: snapshots.map(({ state }) => state),
            warnings,
        };
        return { state, snapshots };
    }

    public async getNetknifeState(options: NetknifeStateOptions = {}) {
        return (await this.collect(this.sites.resolveSiteId(options.siteId), options.siteName)).state;
    }

    public async setApRadioConfig(apMac: string, band: NetknifeBand, change: NetknifeRadioChange, siteId?: string, dryRun = true) {
        if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean.');
        const parsed = netknifeRadioChangeSchema.parse(change);
        const resolved = this.sites.resolveSiteId(siteId);
        const ap = await this.collectAp({ mac: apMac }, resolved, false);
        if (!ap.config) throw new Error(ap.state.error);
        const target = radioTarget(ap, band, parsed);
        if (!target) throw new Error('Supply at least one radio setting.');
        return await this.radios.setApRadio(ap.state.mac, target.band, target.settings, resolved, dryRun, target.expected);
    }

    private async prepare(entry: PlanEntry, ap: ApSnapshot, siteId: string): Promise<PlanStep[]> {
        const steps: PlanStep[] = [];
        const { mac, radios } = ap.state;
        for (const [label, change] of Object.entries(entry.radios)) {
            if (!change) continue;
            const target = radioTarget(ap, label as NetknifeBand, change);
            if (!target) continue;
            const { band, settings, expected } = target;
            const preview = await this.radios.setApRadio(mac, band, settings, siteId, true, expected);
            steps.push({
                band,
                kind: 'radio',
                preview,
                apply: () => this.radios.setApRadio(mac, band, settings, siteId, false, expected),
                proposedChannel: typeof change.channel === 'number' && (change.enabled ?? radios[band]?.enabled) ? change.channel : undefined,
            });
        }
        for (const [label, change] of Object.entries(entry.loadBalance ?? {})) {
            if (!change) continue;
            const band = netknifeBand(label as keyof typeof entry.radios);
            const expected = ap.balance?.[band];
            if (!expected) throw new Error(`No ${band} load-balancing preflight configuration was available.`);
            const settings: ApLoadBalanceSettings = change.rssiEnable ? change : { rssiEnable: false };
            const preview = await this.balance.setApLoadBalance(mac, band, settings, siteId, true, expected);
            steps.push({
                band,
                kind: 'loadBalance',
                preview,
                apply: () => this.balance.setApLoadBalance(mac, band, settings, siteId, false, expected),
            });
        }
        return steps;
    }

    public async applyNetknifePlan(
        input: unknown,
        { siteId: requestedSite, dryRun = true, force = false, stopOnError = true }: ApplyNetknifeOptions = {}
    ) {
        if (typeof dryRun !== 'boolean' || typeof force !== 'boolean' || typeof stopOnError !== 'boolean')
            throw new Error('NetKnife execution options must be boolean.');
        const { plan, warnings } = parseNetknifePlan(input);
        const siteId = this.sites.resolveSiteId(requestedSite);
        const { state: backup, snapshots } = await this.collect(siteId, plan.site);
        const seen = new Set<string>();
        const targets: PlanTarget[] = [];
        for (const entry of plan.aps) {
            const matches = snapshots.filter(({ state: ap }) => (entry.mac ? ap.mac === entry.mac : ap.name === entry.name));
            const ap = matches[0];
            const identity = { mac: ap?.state.mac ?? entry.mac ?? null, name: ap?.state.name ?? entry.name ?? null };
            if (matches.length > 1) throw new Error(`AP name ${entry.name} is ambiguous. Use its MAC address.`);
            if (!ap) {
                targets.push({ ...identity, status: 'skipped', reason: 'AP is outside the selected site inventory.' });
                continue;
            }
            if (seen.has(ap.state.mac)) throw new Error(`The plan lists AP ${ap.state.mac} more than once.`);
            seen.add(ap.state.mac);
            if (!ap.config) {
                targets.push({ ...identity, status: 'error', reason: ap.state.error });
                continue;
            }
            const mismatches = differences(entry, ap.state);
            if (mismatches.length && !force) {
                targets.push({ ...identity, status: 'skipped', reason: 'The plan baseline differs from the controller.', mismatches });
                continue;
            }
            try {
                const steps = await this.prepare(entry, ap, siteId);
                targets.push({
                    ...identity,
                    status: steps.some((step) => step.preview.changes.length) ? 'planned' : 'unchanged',
                    steps,
                    ...(mismatches.length ? { mismatches } : {}),
                });
            } catch (error) {
                targets.push({ ...identity, status: 'error', reason: errorMessage(error) });
            }
        }
        const blocked = stopOnError && targets.some((target) => target.status === 'error');
        const results = [];
        let stopped = false;
        for (const { steps, ...target } of targets) {
            if (target.status !== 'planned') {
                results.push(target);
                continue;
            }
            const previews = steps?.map(({ band, kind, preview }) => ({ band, kind, result: preview }));
            if (blocked || stopped || dryRun) {
                results.push({
                    ...target,
                    status: blocked || stopped ? 'skipped' : 'dry-run',
                    steps: previews,
                    ...(blocked
                        ? { reason: 'A plan target failed preflight.' }
                        : stopped
                          ? { reason: 'A previous target failed during application.' }
                          : {}),
                });
                continue;
            }
            const changes = [];
            let failure: string | undefined;
            for (const step of steps ?? []) {
                if (!step.preview.changes.length) continue;
                try {
                    const result = await step.apply();
                    changes.push({ band: step.band, kind: step.kind, result });
                    const verification = 'verification' in result ? result.verification : undefined;
                    if (result.written !== true || !verification || ('ok' in verification ? !verification.ok : verification.status !== 'verified')) {
                        failure = `${step.band} ${step.kind} change could not be verified as applied.`;
                        break;
                    }
                } catch (error) {
                    failure = errorMessage(error);
                    break;
                }
            }
            if (failure) stopped = stopOnError;
            results.push({ ...target, status: failure ? 'error' : 'applied', steps: changes, ...(failure ? { reason: failure } : {}) });
        }
        return {
            dryRun,
            siteId,
            backup,
            results,
            warnings: [...warnings, ...coChannelWarnings(targets), ...(plan.warnings ?? [])],
            unmanaged: plan.unmanaged ?? [],
            unchanged: plan.unchanged ?? [],
        };
    }
}
