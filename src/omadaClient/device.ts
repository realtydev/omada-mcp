import type {
    GatewayWanStatus,
    GetDeviceStatsOptions,
    OmadaApiResponse,
    OmadaDeviceInfo,
    OmadaDeviceStats,
    OswStackDetail,
    PaginatedResult,
} from '../types/index.js';
import { findIdentity } from './lookup.js';

import type { PaginationReadOptions, RequestHandler } from './request.js';
import type { SiteOperations } from './site.js';

/**
 * Device-related operations for the Omada API.
 */
export class DeviceOperations {
    constructor(
        private readonly request: RequestHandler,
        private readonly site: SiteOperations,
        private readonly buildPath: (path: string, version?: string) => string
    ) {}

    /**
     * List all devices in a site.
     */
    public async listDevices(siteId?: string, readOptions?: PaginationReadOptions): Promise<OmadaDeviceInfo[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/devices`);
        return readOptions === undefined
            ? await this.request.fetchPaginated<OmadaDeviceInfo>(path)
            : await this.request.fetchPaginated<OmadaDeviceInfo>(path, {}, undefined, readOptions);
    }

    public async getFleetSummary(firstSite = 0) {
        const sites = await this.site.listSites();
        const inventory = [];
        for (const { siteId, name } of sites.slice(firstSite, firstSite + 20)) {
            try {
                const devices = await this.listDevices(siteId, { maxRecords: 1000 });
                const byType = Object.create(null) as Record<string, number>;
                for (const device of devices) {
                    const type = device.type ?? 'unknown';
                    byType[type] = (byType[type] ?? 0) + 1;
                }
                inventory.push({ siteId, name, devices: devices.length, byType });
            } catch {
                inventory.push({ siteId, name, status: 'unavailable' });
            }
        }
        return { totalSites: sites.length, inventory, nextSite: sites.length > firstSite + 20 ? firstSite + 20 : undefined };
    }

    /** Read the controller's inventory of devices that support Bluetooth advertising. */
    public async listBluetoothAdvertisingDevices(siteId?: string, page = 1, pageSize = 10): Promise<PaginatedResult<unknown>> {
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
            throw new Error('Bluetooth inventory requires a positive page and a page size of 1–1000.');
        }
        const resolved = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolved)}/setting/iot/devices`);
        const response = await this.request.get<OmadaApiResponse<PaginatedResult<unknown>>>(path, { page, pageSize });
        const result = this.request.ensureSuccess(response);
        if (
            !result ||
            !Array.isArray(result.data) ||
            typeof result.totalRows !== 'number' ||
            !Number.isSafeInteger(result.totalRows) ||
            result.totalRows < result.data.length ||
            result.currentPage !== page ||
            result.data.length > pageSize
        )
            throw new Error('The controller returned an invalid Bluetooth inventory page.');
        return result;
    }

    /**
     * Get an AP's radio configuration and radio statistics (v1 API).
     * Combines `/aps/{apMac}/radio-config` (channel, width, tx power per band) with
     * `/aps/{apMac}/radios` (rx/tx packet, retry and drop counters per band).
     */
    public async getApRadios(apMac: string, siteId?: string): Promise<{ radioConfig: unknown; radioStats: unknown }> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const base = `/sites/${encodeURIComponent(resolvedSiteId)}/aps/${encodeURIComponent(apMac)}`;
        const [config, stats] = await Promise.all([
            this.request.get<OmadaApiResponse<unknown>>(this.buildPath(`${base}/radio-config`)),
            this.request.get<OmadaApiResponse<unknown>>(this.buildPath(`${base}/radios`)),
        ]);
        return { radioConfig: this.request.ensureSuccess(config), radioStats: this.request.ensureSuccess(stats) };
    }

    /** Read the latest RF scan results using the non-deprecated v2 endpoint. Does not start a scan. */
    public async getApRfScanResults(apMac: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/aps/${encodeURIComponent(apMac)}/rf-scan-result`, 'v2');
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    /** Read AFC status on supported APs without changing their regulatory configuration. */
    public async getApAfcStatus(apMac: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/aps/${encodeURIComponent(apMac)}/afc`);
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    /** Read the controller's allowed channels and channel indices before configuring a radio. */
    public async getApAvailableChannels(apMac: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/aps/${encodeURIComponent(apMac)}/available-channel`);
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * Get a specific device by MAC address or device ID.
     */
    public async getDevice(identifier: string, siteId?: string): Promise<OmadaDeviceInfo | undefined> {
        const devices = await this.listDevices(siteId);
        return findIdentity(devices, identifier, (row) => row.deviceId);
    }

    /**
     * Get the live WAN status reported by a gateway.
     */
    public async getGatewayWanStatus(gatewayMac: string, siteId?: string): Promise<GatewayWanStatus[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/gateways/${encodeURIComponent(gatewayMac)}/wan-status`);
        const response = await this.request.get<OmadaApiResponse<GatewayWanStatus[]>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * Get detailed information about a switch stack.
     */
    public async getSwitchStackDetail(stackId: string, siteId?: string): Promise<OswStackDetail> {
        if (!stackId) {
            throw new Error('A stack id must be provided.');
        }

        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/stacks/${encodeURIComponent(stackId)}`);

        const response = await this.request.get<OmadaApiResponse<OswStackDetail>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * Search for devices globally across all sites the user has access to.
     */
    public async searchDevices(searchKey: string): Promise<OmadaDeviceInfo[]> {
        if (!searchKey) {
            throw new Error('A search key must be provided.');
        }

        const path = this.buildPath(`/devices?searchKey=${encodeURIComponent(searchKey)}`);
        const response = await this.request.get<OmadaApiResponse<OmadaDeviceInfo[]>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * Get statistics for global adopted devices with filtering and pagination.
     */
    public async listDevicesStats(options: GetDeviceStatsOptions): Promise<OmadaDeviceStats> {
        const queryParams = new URLSearchParams();
        queryParams.append('page', options.page.toString());
        queryParams.append('pageSize', options.pageSize.toString());

        if (options.searchMacs) {
            queryParams.append('searchMacs', options.searchMacs);
        }
        if (options.searchNames) {
            queryParams.append('searchNames', options.searchNames);
        }
        if (options.searchModels) {
            queryParams.append('searchModels', options.searchModels);
        }
        if (options.searchSns) {
            queryParams.append('searchSns', options.searchSns);
        }
        if (options.filterTag) {
            queryParams.append('filters.tag', options.filterTag);
        }
        if (options.filterDeviceSeriesType) {
            queryParams.append('filters.deviceSeriesType', options.filterDeviceSeriesType);
        }

        const path = this.buildPath(`/devices/stat?${queryParams.toString()}`);
        const response = await this.request.get<OmadaApiResponse<OmadaDeviceStats>>(path);
        return this.request.ensureSuccess(response);
    }
}
