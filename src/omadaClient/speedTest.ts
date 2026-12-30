import { setTimeout as sleep } from 'node:timers/promises';
import type { OmadaApiResponse } from '../types/index.js';
import { compatibleRead, missingRoute } from './compatibility.js';
import { evidenceMac } from './healthDiagnostics.js';
import type { MonitoringOperations } from './monitoring.js';
import { array, type Row, record } from './reportValues.js';
import type { RequestHandler } from './request.js';
import type { SiteOperations } from './site.js';

const identifier = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(v);
function ports(value: Row) {
    return [
        ...new Set(
            [
                ...array(value.portUuids),
                ...array(value.wanPortSettings).flatMap((item) => [record(item).portId, record(item).portUuid, record(item).portUuId]),
                value.portUuId,
            ].filter(identifier)
        ),
    ];
}
function sampleTime(item: Row) {
    const time = Number(item.time);
    return time < 1e12 ? time * 1000 : time;
}
function validSample(item: Row, start: number, progressTime: number | undefined) {
    const ms = sampleTime(item);
    return (
        ms >= (progressTime ?? start) &&
        ms <= Date.now() + (progressTime === undefined ? 1000 : 30000) &&
        (item.status === undefined || item.status === 1) &&
        [item.down, item.up, item.latency].some((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
    );
}

export interface SpeedTestOptions {
    siteId?: string;
    gatewayMac: string;
    portUuid?: string;
    virtualWanId?: string;
    dryRun?: boolean;
    wait?: boolean;
}

export class WanSpeedTest {
    constructor(
        private readonly request: RequestHandler,
        private readonly site: SiteOperations,
        private readonly build: (path: string) => string,
        private readonly monitoring: MonitoringOperations
    ) {}
    async run(options: SpeedTestOptions, signal?: AbortSignal) {
        const { portUuid, virtualWanId } = options;
        const siteId = this.site.resolveSiteId(options.siteId);
        const gatewayMac = evidenceMac(options.gatewayMac);
        if (!gatewayMac || !siteId || ['.', '..'].includes(siteId)) throw new Error('A site and gateway MAC are required.');
        if (portUuid !== undefined && virtualWanId !== undefined) throw new Error('Select one physical or virtual WAN.');
        const site = this.build('/sites/' + encodeURIComponent(siteId));
        const gateway = site + '/gateways/' + gatewayMac;
        const request = async (path: string, body?: Row) => {
            const result = await this.request.request<OmadaApiResponse<Row>>(
                { method: body ? 'POST' : 'GET', url: path, data: body, timeout: 10000, maxRedirects: 0, maxContentLength: 1048576, signal },
                !body
            );
            this.request.ensureSuccess(result);
            return record(result.result);
        };
        let internet: Row = {};
        try {
            internet = await request(gateway + '/internet');
        } catch (error) {
            const failure = error as { errorCode?: number; message?: string };
            if (!missingRoute(error) && (failure.errorCode !== -1 || /permission|access denied|forbidden/i.test(failure.message ?? ''))) throw error;
        }
        if (internet.gatewayMac !== undefined && evidenceMac(internet.gatewayMac) !== gatewayMac)
            throw new Error('WAN inventory belongs to a different gateway.');
        let physical = ports(internet);
        if (!physical.length) {
            const fallback = await request(site + '/internet');
            if (evidenceMac(fallback.gatewayMac) !== gatewayMac) throw new Error('Cannot confirm the gateway for the site WAN inventory.');
            physical = ports(fallback);
            internet = { ...internet, ...fallback };
        }
        const virtualPorts =
            internet.supportVirtualWan === true || virtualWanId !== undefined
                ? array((await request(site + '/setting/available-virtual-wans')).wanPorts).map(record)
                : [];
        const virtual = virtualPorts.map((v) => v.virtualWanId).filter(identifier);
        if ((portUuid !== undefined && !physical.includes(portUuid)) || (virtualWanId !== undefined && !virtual.includes(virtualWanId)))
            throw new Error('The selected WAN is unavailable. Preview again to check the current port IDs.');
        const selection = virtualWanId ? { virtualWanId } : portUuid ? { portUuid } : undefined;
        const settings = array(internet.wanPortSettings).map(record);
        const physicalLinks: { portUuid: string; port: number }[] = [];
        // Some controllers use a UUID for dispatch and a numeric port in results.
        // Join only unique names on both sides, never the order of the two lists.
        if (!virtualWanId && settings.some((v) => v.portName)) {
            const response = await this.request.get<OmadaApiResponse<unknown>>(gateway + '/wan-status');
            const links = array(this.request.ensureSuccess(response)).map(record);
            for (const setting of settings) {
                const uuid = setting.portUuid ?? setting.portUuId ?? setting.portId;
                if (!identifier(uuid) || !physical.includes(uuid) || typeof setting.portName !== 'string' || !setting.portName) continue;
                if (settings.filter((v) => v.portName === setting.portName).length !== 1) continue;
                const matches = links.filter((link) => link.name === setting.portName);
                const port = matches[0]?.port;
                if (
                    matches.length === 1 &&
                    typeof port === 'number' &&
                    Number.isSafeInteger(port) &&
                    links.filter((v) => v.port === port).length === 1
                )
                    physicalLinks.push({ portUuid: uuid, port });
            }
        }
        if (options.dryRun !== false)
            return {
                dryRun: true,
                siteId,
                gatewayMac,
                physical,
                physicalLinks,
                virtual,
                selection,
                warning: 'Uses WAN bandwidth. Select one WAN, obtain approval and set dryRun:false to start.',
            };
        if (!selection) throw new Error('Preview and select exactly one portUuid or virtualWanId before starting.');
        const setting = settings.find((v) => portUuid && (v.portUuid === portUuid || v.portUuId === portUuid));
        const portId = physicalLinks.find((v) => v.portUuid === portUuid)?.port ?? setting?.portId ?? portUuid;
        const entryId = virtualPorts.find((v) => v.virtualWanId === virtualWanId)?.virtualEntryId;
        // History queries are scoped to one link. Live results must positively identify it.
        const matches = (v: Row, scoped: boolean) => {
            if (v.portUuid != null && v.portUuid !== portUuid) return false;
            if (v.virtualWanId != null && v.virtualWanId !== virtualWanId) return false;
            // Physical results can carry zero as the unused virtual entry.
            if (v.virtualWanEntryId != null && (portUuid ? v.virtualWanEntryId !== 0 : entryId == null || v.virtualWanEntryId !== entryId))
                return false;
            if (v.portId != null && (!portUuid || String(v.portId) !== String(portId))) return false;
            return (
                scoped ||
                v.portUuid != null ||
                v.portId != null ||
                v.virtualWanId != null ||
                (virtualWanId !== undefined && v.virtualWanEntryId != null)
            );
        };
        const body = { portUuidList: portUuid ? [portUuid] : [], virtualWanIdList: virtualWanId ? [virtualWanId] : [] };
        const startedAt = Date.now();
        let accepted: Row;
        try {
            accepted = await request(gateway + '/speedTest', body);
        } catch (error) {
            // A lost response may conceal a successful start. Only a missing HTTP route warrants the second spelling.
            if (!missingRoute(error) || ![404, 405].includes(Number((error as { status?: number }).status))) throw error;
            accepted = await request(gateway + '/speed-test', body);
        }
        const receipt = { dryRun: false, started: true, startedAt, siteId, gatewayMac, selection };
        if (accepted.deviceMac && evidenceMac(accepted.deviceMac) !== gatewayMac)
            return { ...receipt, verified: false, warning: 'Gateway did not match the selected device. Do not repeat the start.' };
        if (options.wait === false) return { ...receipt, verified: false };
        try {
            let progressTime: number | undefined;
            for (let attempt = 0; attempt < 23 && Date.now() - startedAt < 46000; attempt++) {
                if (attempt > 0) await sleep(2000, undefined, { signal });
                signal?.throwIfAborted();
                const latest = record(await this.monitoring.getGatewayWanSpeedTestResults(gatewayMac, siteId));
                const samples = array(latest.portSpeedResults).map(record);
                if (latest.status === 4 || latest.status === 2) {
                    // A gateway clock can run ahead. Only allow skew after observing the same
                    // link in progress, and never accept a result older than that observation.
                    for (const item of samples) {
                        const time = sampleTime(item);
                        if (item.status === 2 && matches(item, false) && time >= (progressTime ?? startedAt) && time <= Date.now() + 30000)
                            progressTime = time;
                    }
                    continue;
                }
                if (latest.status !== 1 && latest.status !== 0)
                    return {
                        ...receipt,
                        verified: false,
                        status: latest.status,
                        warning: 'No completed result. Check gateway status before retrying.',
                    };
                const direct = samples.find((v) => matches(v, false) && validSample(v, startedAt, progressTime));
                if (direct) return { ...receipt, verified: true, source: 'live', sample: direct };
                const params = { ...selection, currentPage: 1, currentPageSize: 10 };
                const history = await compatibleRead(
                    () => request(gateway + '/speedTestResult/dateList', params),
                    () => request(gateway + '/speed-test-result/date-list', params)
                );
                const sample = array(history.data)
                    .map(record)
                    .find((v) => validSample(v, startedAt, progressTime) && matches(v, true));
                if (sample) return { ...receipt, verified: true, source: 'history', sample };
                if (latest.status === 1) break;
            }
        } catch (error) {
            signal?.throwIfAborted();
            return {
                ...receipt,
                verified: false,
                warning: 'Start accepted but results are unavailable. Check result permissions before retrying.',
                status: (error as { status?: number }).status,
            };
        }
        return { ...receipt, verified: false, warning: 'No fresh matching sample yet. Read results later without restarting.' };
    }
}
