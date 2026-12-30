import type {
    ActiveClientInfo,
    ClientActivity,
    ClientHistory,
    ClientPastConnection,
    ClientRoam,
    ClientSession,
    ClientTimeline,
    ClientTimelineEvent,
    ClientTimelineType,
    GetClientActivityOptions,
    GetClientHistoryOptions,
    GetClientTimelineOptions,
    ListClientsPastConnectionsOptions,
    OmadaApiResponse,
    OmadaClientInfo,
    PaginatedResult,
} from '../types/index.js';
import { findIdentity } from './lookup.js';

import type { PaginationReadOptions, RequestHandler } from './request.js';
import type { SiteOperations } from './site.js';

const HISTORY_PAGE_SIZE = 1000;
const HISTORY_MAX_PAGES = 20;
const DEFAULT_ROAM_MAX_GAP_SECONDS = 60;
const DEFAULT_TIMELINE_WINDOW_MS = 24 * 60 * 60 * 1000;

const TIMELINE_QUERY_CODES: Record<ClientTimelineType, number> = {
    connection: 0,
    association: 1,
    roaming: 2,
    disconnection: 3,
};

/** `eventType` codes documented for the client-timeline endpoint in the Open API spec. */
const CLIENT_TIMELINE_EVENT_NAMES: Record<number, string> = {
    0: 'CONNECT_WIRELESS',
    1: 'DISCONNECT_WIRELESS',
    2: 'ROAMING',
    3: 'BLOCK_WIRELESS',
    100: 'CONNECT_WIRED',
    101: 'DISCONNECT_WIRED',
    102: 'BLOCK_WIRED',
    200: 'AUTH_SUCCESS',
    201: 'AUTH_FAIL',
    202: 'UNBLOCK',
};

interface RawClientTimelineConnection {
    mac?: string;
    start?: number;
    end?: number;
    events?: Array<Omit<ClientTimelineEvent, 'eventName'>>;
}

const normaliseMac = (mac: string): string => mac.replace(/[^0-9a-f]/gi, '').toLowerCase();

function clientMac(value: string): string | undefined {
    const address = value.trim();
    if (!/^(?:[a-f0-9]{12}|(?:[a-f0-9]{2}:){5}[a-f0-9]{2}|(?:[a-f0-9]{2}-){5}[a-f0-9]{2})$/i.test(address)) return undefined;
    return normaliseMac(address).toUpperCase().match(/../g)?.join('-');
}

/**
 * Client-related operations for the Omada API.
 */
export class ClientOperations {
    constructor(
        private readonly request: RequestHandler,
        private readonly site: SiteOperations,
        private readonly buildPath: (path: string) => string
    ) {}

    /**
     * List all clients in a site.
     */
    public async listClients(siteId?: string, readOptions?: PaginationReadOptions): Promise<OmadaClientInfo[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/clients`);
        return readOptions === undefined
            ? await this.request.fetchPaginated<OmadaClientInfo>(path)
            : await this.request.fetchPaginated<OmadaClientInfo>(path, {}, undefined, readOptions);
    }

    /**
     * Get a specific client by MAC address or client ID.
     */
    public async getClient(identifier: string, siteId?: string): Promise<OmadaClientInfo | undefined> {
        const site = this.site.resolveSiteId(siteId);
        // The list only includes connected clients. Known offline clients still have a detail record.
        let mac = clientMac(identifier);
        if (!mac) {
            const listed = findIdentity(await this.listClients(site), identifier, (row) => row.id);
            if (!listed) return undefined;
            mac = clientMac(listed.mac);
            if (!mac) throw new Error('The client list returned an invalid MAC address.');
        }

        const path = this.buildPath(`/sites/${encodeURIComponent(site)}/clients/${mac}`);
        const response = await this.request.get<OmadaApiResponse<OmadaClientInfo>>(path);
        if (response.errorCode === -41011) return undefined; // Client does not exist.
        const detail = this.request.ensureSuccess(response);
        if (!detail?.mac || clientMac(detail.mac) !== mac) throw new Error('Client detail did not identify the requested MAC address.');
        return detail;
    }

    /**
     * Get most active clients in a site (dashboard endpoint).
     * Returns clients sorted by total traffic.
     *
     * @param siteId - Optional site ID, uses default from config if not provided
     * @returns Array of active client information
     */
    public async listMostActiveClients(siteId?: string): Promise<ActiveClientInfo[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const response = await this.request.get<OmadaApiResponse<ActiveClientInfo[]>>(
            this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/dashboard/active-clients`)
        );
        return response.result ?? [];
    }

    /**
     * Get client activity statistics over time (dashboard endpoint).
     * Returns time-series data about new, active, and disconnected clients.
     *
     * @param options - Options including optional siteId, start, and end timestamps
     * @returns Array of client activity snapshots over time
     */
    public async listClientsActivity(options: GetClientActivityOptions = {}): Promise<ClientActivity[]> {
        const resolvedSiteId = this.site.resolveSiteId(options.siteId);
        const params: Record<string, unknown> = {};

        if (options.start !== undefined) {
            params.start = options.start;
        }
        if (options.end !== undefined) {
            params.end = options.end;
        }

        const response = await this.request.get<OmadaApiResponse<ClientActivity[]>>(
            this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/dashboard/client-activity`),
            params
        );
        return response.result ?? [];
    }

    /**
     * Get client past connection list (insight endpoint).
     * Returns historical client connection data with support for pagination, filtering, and sorting.
     *
     * @param options - Options including siteId, pagination, filters, and search parameters
     * @returns Array of client past connection information
     */
    public async listClientsPastConnections(options: ListClientsPastConnectionsOptions): Promise<ClientPastConnection[]> {
        const resolvedSiteId = this.site.resolveSiteId(options.siteId);
        const params: Record<string, unknown> = {
            page: options.page,
            pageSize: options.pageSize,
        };

        // Add optional sort parameter
        if (options.sortLastSeen !== undefined) {
            params['sorts.lastSeen'] = options.sortLastSeen;
        }

        // Add optional filter parameters
        if (options.timeStart !== undefined) {
            params['filters.timeStart'] = String(options.timeStart);
        }
        if (options.timeEnd !== undefined) {
            params['filters.timeEnd'] = String(options.timeEnd);
        }
        if (options.guest !== undefined) {
            params['filters.guest'] = String(options.guest);
        }

        // Add optional search parameter
        if (options.searchKey !== undefined) {
            params.searchKey = options.searchKey;
        }

        const response = await this.request.get<OmadaApiResponse<PaginatedResult<ClientPastConnection>>>(
            this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/insight/past-connection`),
            params
        );

        const result = this.request.ensureSuccess(response);
        return result.data ?? [];
    }
    /**
     * Get a client's association sessions over a time range, optionally with a roam timeline.
     *
     * Built on the insight `past-connection` endpoint rather than `/clients/{mac}/client-history`: on
     * controllers checked so far the latter ignores `page`, `pageSize` and the time filters and always
     * returns the 10 most recent sessions. Here `firstSeen` is the session start, `lastSeen` its end
     * and `duration` the length in seconds. `searchKey` is a fuzzy match, so results are re-filtered
     * to the exact MAC.
     */
    public async getClientHistory(options: GetClientHistoryOptions): Promise<ClientHistory> {
        const timeEnd = options.timeEnd ?? Date.now();
        const timeStart = options.timeStart ?? timeEnd - 7 * 24 * 60 * 60 * 1000;
        const wantedMac = normaliseMac(options.clientMac);

        const sessions: ClientSession[] = [];
        let truncated = false;
        for (let page = 1; ; page++) {
            const rows = await this.listClientsPastConnections({
                siteId: options.siteId,
                page,
                pageSize: HISTORY_PAGE_SIZE,
                sortLastSeen: 'desc',
                timeStart,
                timeEnd,
                searchKey: options.clientMac,
            });
            for (const row of rows) {
                if (row.mac !== undefined && normaliseMac(row.mac) === wantedMac && row.firstSeen !== undefined && row.lastSeen !== undefined) {
                    sessions.push({
                        start: row.firstSeen,
                        end: row.lastSeen,
                        durationSeconds: row.duration ?? Math.round((row.lastSeen - row.firstSeen) / 1000),
                        deviceName: row.deviceName,
                        ssid: row.ssid,
                        port: row.port,
                        associationTimeMs: row.associationTime,
                        download: row.download,
                        upload: row.upload,
                    });
                }
            }
            if (rows.length < HISTORY_PAGE_SIZE) {
                break;
            }
            if (page >= HISTORY_MAX_PAGES) {
                truncated = true;
                break;
            }
        }
        sessions.sort((a, b) => a.start - b.start);

        const history: ClientHistory = { clientMac: options.clientMac, sessions };
        if (options.roamTimeline) {
            history.roams = ClientOperations.findRoams(sessions, options.maxGapSeconds ?? DEFAULT_ROAM_MAX_GAP_SECONDS);
        }
        if (truncated) {
            history.truncated = true;
        }
        return history;
    }

    /**
     * Get a client's event timeline (connect, disconnect, roam, block, auth) from
     * `/clients/{clientMac}/client-timeline`.
     *
     * Some 6.x controllers store client events separately from the site event log.
     * The endpoint is per client. The spec has no site-wide equivalent.
     *
     * The default window is deliberately short (24 hours) to keep the query cheap on small controllers.
     */
    public async getClientTimeline(options: GetClientTimelineOptions): Promise<ClientTimeline> {
        const resolvedSiteId = this.site.resolveSiteId(options.siteId);
        const timeEnd = options.timeEnd ?? Date.now();
        const timeStart = options.timeStart ?? timeEnd - DEFAULT_TIMELINE_WINDOW_MS;
        if (timeStart > timeEnd) throw new Error('timeStart must not be after timeEnd');
        const type = options.type ?? 'connection';

        const response = await this.request.get<OmadaApiResponse<RawClientTimelineConnection[]>>(
            this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/clients/${encodeURIComponent(options.clientMac)}/client-timeline`),
            { start: timeStart, end: timeEnd, type: TIMELINE_QUERY_CODES[type] }
        );
        this.request.ensureSuccess(response);
        const result = response.result ?? [];
        if (!Array.isArray(result)) throw new Error('Client timeline did not return a connection array');

        const connections = result.map((connection) => ({
            mac: connection.mac,
            start: connection.start,
            end: connection.end,
            events: (connection.events ?? []).map((event) => ({
                ...event,
                ...(event.eventType !== undefined && { eventName: CLIENT_TIMELINE_EVENT_NAMES[event.eventType] ?? `UNKNOWN_${event.eventType}` }),
            })),
        }));
        return { clientMac: options.clientMac, type, timeStart, timeEnd, connections };
    }

    /**
     * A roam is two consecutive wireless sessions (sorted by start) on different devices where the
     * next session starts no more than `maxGapSeconds` after the previous one ended.
     */
    private static findRoams(sessions: ClientSession[], maxGapSeconds: number): ClientRoam[] {
        const roams: ClientRoam[] = [];
        for (let i = 1; i < sessions.length; i++) {
            const prev = sessions[i - 1];
            const next = sessions[i];
            const bothWireless = prev.ssid !== undefined && next.ssid !== undefined;
            const gapSeconds = (next.start - prev.end) / 1000;
            if (bothWireless && prev.deviceName !== next.deviceName && gapSeconds <= maxGapSeconds) {
                roams.push({
                    at: next.start,
                    from: { deviceName: prev.deviceName, ssid: prev.ssid, sessionEnd: prev.end },
                    to: { deviceName: next.deviceName, ssid: next.ssid, sessionStart: next.start },
                    gapSeconds,
                });
            }
        }
        return roams;
    }
}
