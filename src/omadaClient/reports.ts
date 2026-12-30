import type { OmadaApiResponse } from '../types/index.js';
import { compatibleRead, missingRoute } from './compatibility.js';
import { evidenceMac } from './healthDiagnostics.js';
import { array, type Row, record } from './reportValues.js';
import type { RequestHandler } from './request.js';
import type { SiteOperations } from './site.js';

const day = 86400000;
const strings = (value: unknown) => array(value).filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 128);
function fields(value: unknown, keys: string[]) {
    const row = record(value);
    return Object.fromEntries(keys.filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]]));
}
function pathId(value: string) {
    if (!value || value === '.' || value === '..') throw new Error('Invalid identifier.');
    return encodeURIComponent(value);
}
export interface WindowQuery {
    siteId?: string;
    hours?: number;
    end?: number;
}
export interface HealthQuery extends WindowQuery {
    view?: 'site' | 'wifi' | 'clients' | 'ap' | 'switch' | 'gateway' | 'client';
    mac?: string;
}
export interface IncidentQuery extends WindowQuery {
    mac?: string;
    incidentId?: string;
    anomalyCode?: number | string;
    category?: number;
    page?: number;
}
export interface ReportQuery extends WindowQuery {
    tab?: string;
    topK?: 5 | 10 | 20;
}
export interface AuditQuery {
    page?: number;
    pageSize?: number;
    searchKey?: string;
}

function windowOf({ hours = 24, end = Date.now() }: WindowQuery) {
    if (!Number.isSafeInteger(end) || end > Date.now() || !Number.isInteger(hours) || hours < 1 || hours > 168 || end < hours * 3600000)
        throw new Error('Use a past window of 1 to 168 hours.');
    return { start: end - hours * 3600000, end };
}
function incident(value: unknown) {
    return fields(value, [
        'incidentId',
        'anomalyCode',
        'category',
        'level',
        'firstTime',
        'lastTime',
        'time',
        'startTime',
        'endTime',
        'count',
        'status',
        'objectType',
        'object',
        'macs',
        'impactedClients',
        'impactedDevices',
    ]);
}
function requireMac(value?: string) {
    const mac = evidenceMac(value);
    if (!mac) throw new Error('A full MAC is required for this view.');
    return mac;
}
function reason(error: unknown) {
    if (missingRoute(error)) return 'Unsupported controller route.';
    const e = error as { status?: number; errorCode?: number; message?: string };
    if (e.status === 403 || e.errorCode === -1505 || e.errorCode === -1005 || e.message?.includes('Controller access denied.'))
        return 'Controller access denied. Check the app role and site access.';
    return 'Missing controller evidence' + (e.status ? ' (HTTP ' + e.status + ')' : e.errorCode ? ' (code ' + e.errorCode + ')' : '.');
}

export class ReportOperations {
    constructor(
        private readonly request: RequestHandler,
        private readonly site: SiteOperations,
        private readonly build: (path: string, version?: string) => string
    ) {}
    private base(siteId?: string) {
        return '/sites/' + pathId(this.site.resolveSiteId(siteId));
    }

    // These POST paths are fixed query contracts. Never pass a caller-selected path, header or request body.
    private async read(path: string, params?: Row, data?: Row, version?: 'header' | 'v2') {
        const response = await this.request.request<OmadaApiResponse<unknown>>({
            method: data ? 'POST' : 'GET',
            url: this.build(path, version === 'v2' ? 'v2' : 'v1'),
            params,
            data,
            ...(version === 'header' ? { headers: { 'api-version': 'v2' } } : {}),
            maxRedirects: 0,
            maxContentLength: 1048576,
            timeout: 10000,
        });
        this.request.ensureSuccess(response);
        return response.result;
    }
    private versioned(path: string, params: Row, legacy?: 'v2') {
        return compatibleRead(
            () => this.read(path, params, undefined, 'header'),
            () => this.read(path, params, undefined, legacy)
        );
    }

    async getHealthHistory(query: HealthQuery) {
        const { start, end } = windowOf(query);
        const { view = 'site', mac } = query;
        const base = this.base(query.siteId);
        const entity = { site: '', wifi: '', clients: '', ap: 'eaps', switch: 'switches', gateway: 'gateways', client: 'clients' }[view];
        if (!entity && mac) throw new Error('Choose a single device or client view when passing mac.');
        const path = base + (entity ? '/' + entity + '/' + requireMac(mac) : view === 'wifi' ? '/wifi' : '') + '/health';
        const scores: Row[] = [],
            warnings: string[] = [];
        const seen = new Set<number>();
        let missingScores = 0,
            invalidRecords = 0;
        for (let from = start; from < end; from += day) {
            const until = Math.min(end, from + day);
            try {
                const value = record(await this.read(path + (view === 'clients' ? '/client/timeline' : '/timeline'), { start: from, end: until }));
                const rows = array(value.scores);
                if (!rows.length) warnings.push('No samples for window beginning ' + from);
                if (rows.length > 512) warnings.push('Window truncated at 512 samples.');
                for (const item of rows.slice(0, 512)) {
                    const r = record(item),
                        time = r.time;
                    if (typeof time !== 'number' || !Number.isSafeInteger(time) || time < from || time > until) {
                        invalidRecords++;
                        continue;
                    }
                    if (seen.has(time)) {
                        if (time !== from) invalidRecords++;
                        continue;
                    }
                    seen.add(time);
                    const point: Row = { time };
                    const source = view === 'clients' ? record(r.scoreDetail) : r;
                    const keys =
                        view === 'site'
                            ? ['siteHealthScore', 'deviceHealthScore', 'clientHealthScore', 'wifiHealthScore', 'wanHealthScore']
                            : view === 'clients'
                              ? Object.keys(source)
                              : ['score'];
                    if (!keys.length) missingScores++;
                    for (const key of keys) {
                        const n = source[key];
                        if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 2147483647) point[key] = n;
                        else missingScores++;
                    }
                    scores.push(point);
                }
            } catch (error) {
                warnings.push('Timeline ' + from + ' — ' + reason(error));
            }
        }
        const availableScores = scores.reduce((total, point) => total + Object.keys(point).length - 1, 0);
        if (scores.length && !availableScores) warnings.push('The controller returned timestamps without usable health scores.');
        let latestDetail;
        const detailWindow = { start: Math.max(start, end - day), end };
        if (entity) {
            try {
                const detail = record(
                    await (view === 'client' ? this.versioned(path + '/detail', detailWindow, 'v2') : this.read(path + '/detail', detailWindow))
                );
                if (!Object.keys(detail).length) warnings.push('No health detail returned.');
                latestDetail = Object.fromEntries(
                    Object.entries(detail).map(([key, value]) => [
                        key,
                        typeof value === 'object' ? fields(value, ['summaryScore', 'support', 'averageNum', 'averageTime']) : value,
                    ])
                );
            } catch (error) {
                warnings.push('Detail — ' + reason(error));
            }
        }
        return {
            view,
            start,
            end,
            scores: scores.sort((a, b) => Number(a.time) - Number(b.time)),
            availableScores,
            missingScores,
            invalidRecords,
            warnings,
            collectionComplete: !!scores.length && !missingScores && !invalidRecords && !warnings.length,
            ...(entity ? { detailWindow, latestDetail } : {}),
        };
    }

    async listIncidents(query: IncidentQuery) {
        const { start, end } = windowOf(query);
        const base = this.base(query.siteId);
        if (query.incidentId) {
            if (query.mac || query.category !== undefined || query.anomalyCode !== undefined)
                throw new Error('Use incidentId without site or MAC filters.');
            const detail = incident(await this.read(base + '/anomaly/incident/' + pathId(query.incidentId)));
            if (detail.incidentId !== query.incidentId) throw new Error('Incident detail unavailable.');
            return { incident: detail };
        }
        const filters = { 'filters.startTime': start, 'filters.endTime': end };
        const page = query.page ?? 1;
        const warnings: string[] = [];
        const optional = async (label: string, load: () => Promise<unknown>) => {
            try {
                return (await load()) ?? null;
            } catch (error) {
                warnings.push(label + ' — ' + reason(error));
                return null;
            }
        };
        const mac = query.mac ? requireMac(query.mac) : undefined;
        if (mac && (query.category !== undefined || query.anomalyCode !== undefined))
            throw new Error('Category and anomaly filters apply to site incidents only.');
        const result = record(
            await this.versioned(base + (mac ? '/incident/' + mac : '/anomaly/incidents'), {
                ...filters,
                page,
                pageSize: 100,
                ...(query.category === undefined ? {} : { 'filters.category': query.category }),
                ...(query.anomalyCode === undefined ? {} : { 'filters.anomalyCode': query.anomalyCode }),
            })
        );
        if (!Array.isArray(result.data)) throw new Error('Controller did not return an incident page.');
        const common = { start, end, page, totalRows: result.totalRows, incidents: result.data.slice(0, 100).map(incident), warnings };
        if (mac) {
            const health = await optional('Health', () => this.versioned(base + '/health/incident/' + mac, filters));
            return { ...common, health: health === null ? null : array(health).slice(0, 100).map(incident) };
        }
        const overview = base + '/anomaly/overview/';
        const statistics = await optional('Statistics', () => this.read(overview + 'statistics', filters));
        const distribution = await optional('Distribution', () => this.read(overview + 'incident-distribution', filters));
        const code = query.anomalyCode ?? common.incidents.find((row) => /^\d+$/.test(String(row.anomalyCode)))?.anomalyCode;
        const rankings =
            code === undefined
                ? undefined
                : await optional('Rankings', () =>
                      this.read(overview + 'ranking-cards', undefined, { startTime: start, endTime: end, topK: 10, anomalyCode: Number(code) })
                  );
        return { ...common, statistics, distribution, rankingCode: code, rankings };
    }

    async getNetworkReport(query: ReportQuery) {
        const { start, end } = windowOf(query);
        const base = this.base(query.siteId) + '/report/';
        const parse = (value: unknown) =>
            array(record(value).reportTabVOs ?? value)
                .map(record)
                .filter((v) => typeof v.tabId === 'string' || typeof v.name === 'string');
        let tabs: Row[] = [];
        try {
            tabs = parse(await this.read(base + 'all-tabs'));
        } catch (error) {
            if (!missingRoute(error)) throw error;
        }
        if (!tabs.length) tabs = parse(await this.read(base + 'allTabs'));
        const index = tabs.map((t) => ({
            tabId: t.tabId,
            name: t.name,
            cards: [...new Set([...strings(t.cards), ...array(t.cardGroupList).flatMap((g) => strings(record(g).cardList))])],
        }));
        if (!query.tab) return { tabs: index };
        const matches = index.filter((t) => t.tabId === query.tab || t.name === query.tab);
        if (matches.length !== 1) throw new Error('Select a unique report tab by ID or exact name.');
        const tab = matches[0];
        if (!tab.cards.length || tab.cards.length > 64) throw new Error('The tab has no usable card list or exceeds 64 cards.');
        const body = {
            start: Math.floor(start / 1000),
            end: Math.floor(end / 1000),
            cards: tab.cards.map((type) => ({ type, topK: query.topK ?? 5 })),
        };
        const cards = await this.read(base + 'cards', undefined, body);
        if (!cards) throw new Error('No report card data returned.');
        return { tab, start, end, cards };
    }

    async getFirmwareOverview() {
        const reads = [
            ['inventory', 'firmwares', 'firmwares'],
            ['tasks', 'tasks', 'plans'],
            ['logs', 'logs', 'logs'],
            ['settings', 'upgrade-settings/simple', undefined],
            ['critical', 'firmwares/bad/tips', 'critical'],
        ] as const;
        const result: Row = {};
        const warnings: string[] = [];
        for (const [label, current, legacy] of reads) {
            const params = ['inventory', 'tasks', 'logs'].includes(label) ? { page: 1, pageSize: 50 } : undefined;
            try {
                result[label] =
                    legacy === undefined
                        ? await this.read('/firmware/' + current)
                        : await compatibleRead(
                              () => this.read('/firmware/' + current, params),
                              () => this.read('/upgrade/overview/' + legacy, label === 'inventory' ? { ...params, channel: 0 } : params)
                          );
            } catch (error) {
                warnings.push(label + ' — ' + reason(error));
            }
        }
        return { ...result, warnings };
    }

    async listControllerAudit({ page = 1, pageSize = 50, searchKey }: AuditQuery) {
        const result = record(await this.read('/audit-logs', { page, pageSize, searchKey }));
        if (!Array.isArray(result.data)) throw new Error('Audit page unavailable.');
        return {
            page,
            totalRows: result.totalRows,
            events: result.data.map((row) => fields(row, ['time', 'operator', 'resource', 'ip', 'auditType', 'level', 'result', 'label'])),
        };
    }
}
