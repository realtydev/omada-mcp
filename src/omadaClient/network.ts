import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { type ResourceRow, readResourceRows } from '../discovery/resourceInventory.js';
import type { DynamicDnsEntry } from '../types/dynamicDns.js';
import type { OmadaApiResponse, PaginatedResult } from '../types/index.js';
import { explainGatewayAclListError } from '../utils/gateway-acl-error.js';
import { logger } from '../utils/logger.js';
import { completeSsidSchema, mergeSsidConfig, ssidRecord, ssidSecurityGroupActive, ssidUpdateSchema } from '../utils/ssid-update-schema.js';
import { verifyWrite } from '../utils/write-verification.js';
import type { InternalRequestHandler } from './internalRequest.js';
import { type SsidChangeReceipt, safeSsidChangeConfig, sameShape, ssidChangeReceiptSchema } from './networkChange.js';
import type { PaginationReadOptions, RequestHandler } from './request.js';
import type { SiteOperations } from './site.js';

/** The controller replaces this submitted placeholder with its own feature-support metadata. */
const PORT_FORWARD_METADATA_FIELD = 'featureDescription';

// Keep firmware-specific settings, but require something to write and compare beyond row metadata.
export const portForwardRuleSchema = z
    .record(z.string(), z.unknown())
    .refine(
        (rule) => Object.entries(rule).some(([key, value]) => key !== 'id' && key !== PORT_FORWARD_METADATA_FIELD && value !== undefined),
        'Provide at least one port forwarding setting besides id and featureDescription.'
    );

export interface CreatePortForwardResult {
    written: true;
    ruleId?: string;
    rule?: ResourceRow;
    verification: { status: 'verified' | 'mismatch' | 'unknown'; attempts: number; message?: string };
    warning?: string;
}

/** Service and state codes used by the controller's own Dynamic DNS page. */
const DDNS_PROVIDERS = ['DynDNS', 'NO-IP', 'Peanuthull', 'Comexe', 'Custom', 'TP-Link'];
const DDNS_STATES = ['connected', 'disconnected', 'connecting', 'incorrect credentials', 'incorrect domain'];

/** Provider replies that are safe to return: DuckDNS's OK/KO and the common DynDNS-style return codes. */
const DDNS_REPLIES = ['OK', 'KO', 'good', 'nochg', 'nohost', 'badauth', 'notfqdn', 'numhost', 'abuse', 'badagent', 'dnserr', '911'];

/** Any other text is withheld, because a custom provider's reply can echo the credentials it was sent. */
function ddnsReply(value: unknown): string | undefined {
    if (typeof value !== 'string' || !value.trim()) return undefined;
    // `good` and `nochg` are often followed by the IP address.
    const reply = value
        .trim()
        .replace(/^(good|nochg)\s+[\da-f.:]+$/i, '$1')
        .toLowerCase();
    return DDNS_REPLIES.find((known) => known.toLowerCase() === reply) ?? 'unrecognized response';
}

/** errorCode returned by getIpsConfig on gateway models that don't support IDS/IPS at all. */
const IPS_UNSUPPORTED_ERROR_CODE = -35205;
const EVENT_SCAN_PAGE_SIZE = 1000;
const EVENT_SCAN_MAX_PAGES = 100;

function ssidRequestedFields(value: Record<string, unknown>, prefix: string[] = []): { path: string[]; value: unknown }[] {
    return Object.entries(value).flatMap(([key, item]) => {
        if (item === undefined) return [];
        const path = [...prefix, key];
        const nested = ssidRecord(item);
        return nested ? ssidRequestedFields(nested, path) : [{ path, value: item }];
    });
}

function ssidField(value: unknown, path: string[]): unknown {
    return path.reduce<unknown>((record, key) => ssidRecord(record)?.[key], value);
}

function fieldMatches(expected: unknown, actual: unknown): boolean {
    if (typeof expected === 'number' && typeof actual === 'string') return String(expected) === actual;
    if (Array.isArray(expected) && Array.isArray(actual)) {
        return JSON.stringify([...expected].sort()) === JSON.stringify([...actual].sort());
    }
    return expected === actual;
}

function ssidSecretField(path: string[]): boolean {
    return path.some((key) => /psk|password|secret|key|credential/i.test(key));
}

function ssidHiddenSecret(path: string[], value: unknown): boolean {
    return (
        /securityKey|password|secret/i.test(path.at(-1) ?? '') &&
        (value === undefined || value === '[redacted]' || (typeof value === 'string' && /^\*+$/.test(value)))
    );
}

/**
 * Network-related operations for the Omada API.
 * Covers internet, LAN, WLAN, firewall, and port forwarding configurations.
 */
export class NetworkOperations {
    private internalRequest?: InternalRequestHandler;

    constructor(
        private readonly request: RequestHandler,
        private readonly site: SiteOperations,
        private readonly buildPath: (path: string, version?: string) => string,
        private readonly controllerId?: string
    ) {}

    /**
     * Set the internal request handler for web UI API access.
     * When configured, firewall ACL operations will use the internal API.
     */
    public setInternalRequest(internalRequest: InternalRequestHandler): void {
        this.internalRequest = internalRequest;
    }

    /**
     * Check whether the internal API is available for use.
     */
    private get hasInternalApi(): boolean {
        return this.internalRequest !== undefined;
    }

    /**
     * Get internet configuration info for a site.
     * OperationId: getInternet
     */
    public async getInternetInfo(siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/internet`);
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * Get port forwarding status for a specific type (User or UPnP).
     *
     * For 'User' rules, uses the internal web UI API (`/setting/transmission/portForwardings`)
     * when web credentials are configured — confirmed by capturing the controller's own web UI
     * network traffic. When falling back to the public Open API's `insight/port-forwarding` path
     * (used always for 'UPnP', and for 'User' when no internal API is configured), the `type`
     * path segment must be lowercase (`user`/`upnp`) — the enum values `User`/`UPnP` documented in
     * the OpenAPI spec return "Invalid request parameters" (errorCode -1001) on this controller.
     *
     * @param type - Port forwarding type: 'User' or 'UPnP'
     * @param siteId - Optional site ID (uses default if not provided)
     * @param page - Page number (required by API, default: 1)
     * @param pageSize - Page size (required by API, range: 1-1000, default: 10)
     */
    public async getPortForwardingStatus(type: 'User' | 'UPnP', siteId?: string, page = 1, pageSize = 10): Promise<PaginatedResult<unknown>> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);

        if (type === 'User' && this.hasInternalApi) {
            logger.info('Using internal API for getPortForwardingStatus (User)');
            const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/transmission/portForwardings`;
            const response = await this.internalRequest!.get<OmadaApiResponse<PaginatedResult<unknown>>>(path, {
                currentPage: page,
                currentPageSize: pageSize,
            });
            return this.internalRequest!.ensureSuccess(response);
        }

        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/insight/port-forwarding/${encodeURIComponent(type.toLowerCase())}`);

        const response = await this.request.get<OmadaApiResponse<PaginatedResult<unknown>>>(path, {
            page,
            pageSize,
        });

        return this.request.ensureSuccess(response);
    }

    /**
     * Get LAN network list (v2 API) with pagination.
     * OperationId: getLanNetworkListV2
     */
    public async getLanNetworkList(siteId?: string): Promise<unknown[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/lan-networks`, 'v2');
        return await this.request.fetchPaginated<unknown>(path);
    }

    /**
     * Get LAN profile list with pagination.
     * OperationId: getLanProfileList
     */
    public async getLanProfileList(siteId?: string): Promise<unknown[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/lan-profiles`);
        return await this.request.fetchPaginated<unknown>(path);
    }

    /**
     * Get WLAN group list.
     * OperationId: getWlanGroupList
     */
    public async getWlanGroupList(siteId?: string): Promise<unknown[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/wireless-network/wlans`);
        const response = await this.request.get<OmadaApiResponse<unknown[]>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * Get SSID list for a specific WLAN group.
     * OperationId: getSsidList
     *
     * @param wlanId - WLAN group ID (can be obtained from getWlanGroupList)
     */
    public async getSsidList(wlanId: string, siteId?: string, readOptions?: PaginationReadOptions): Promise<unknown[]> {
        if (!wlanId) {
            throw new Error('A wlanId must be provided. Use getWlanGroupList to get available WLAN group IDs.');
        }

        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/wireless-network/wlans/${encodeURIComponent(wlanId)}/ssids`);
        return readOptions === undefined
            ? await this.request.fetchPaginated<unknown>(path)
            : await this.request.fetchPaginated<unknown>(path, {}, undefined, readOptions);
    }

    /**
     * Get detailed information for a specific SSID.
     * OperationId: getSsidDetail
     *
     * @param wlanId - WLAN group ID (can be obtained from getWlanGroupList)
     * @param ssidId - SSID ID (can be obtained from getSsidList)
     */
    public async getSsidDetail(wlanId: string, ssidId: string, siteId?: string): Promise<unknown> {
        if (!wlanId) {
            throw new Error('A wlanId must be provided. Use getWlanGroupList to get available WLAN group IDs.');
        }
        if (!ssidId) {
            throw new Error('An ssidId must be provided. Use getSsidList to get available SSID IDs.');
        }

        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(
            `/sites/${encodeURIComponent(resolvedSiteId)}/wireless-network/wlans/${encodeURIComponent(wlanId)}/ssids/${encodeURIComponent(ssidId)}`
        );
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * Update an SSID's basic config (v1 API): name, band, security, VLAN, PSK, PMF, 802.11r, etc.
     * This does NOT control ssidEnable (use setSsidEnable) and does not touch schedule, rate
     * limit/control, MAC filter, multicast, or Hotspot 2.0 settings — those are separate
     * sub-resource endpoints the Omada Open API exposes independently.
     * Required fields per Omada's spec: band, broadcast, enable11r, guestNetEnable, mloEnable,
     * name, pmfMode, security, vlanEnable.
     *
     * @param wlanId - WLAN group ID (can be obtained from getWlanGroupList)
     * @param ssidId - SSID ID (can be obtained from getSsidList)
     */
    public async updateSsid(
        wlanId: string,
        ssidId: string,
        data: Record<string, unknown>,
        siteId?: string,
        dryRun = false,
        expected?: SsidChangeReceipt['applied']
    ): Promise<unknown> {
        if (!wlanId) {
            throw new Error('A wlanId must be provided. Use getWlanGroupList to get available WLAN group IDs.');
        }
        if (!ssidId) {
            throw new Error('An ssidId must be provided. Use getSsidList to get available SSID IDs.');
        }

        const parsed = ssidUpdateSchema.safeParse(data);
        if (!parsed.success) throw new Error('Invalid SSID basic configuration; use supported fields and their documented types.');
        const requested = ssidRequestedFields(parsed.data);
        if (requested.length === 0) throw new Error('At least one SSID field must be changed.');
        const before = ssidRecord(await this.getSsidDetail(wlanId, ssidId, siteId));
        if (!before) throw new Error('Cannot preserve SSID settings: the controller did not return an SSID object.');
        if (expected && !isDeepStrictEqual(safeSsidChangeConfig(before), expected))
            throw new Error('Rollback refused: SSID basic settings changed while preparing restoration.');
        for (const group of ['pskSetting', 'entSetting', 'ppskSetting']) {
            if (
                parsed.data[group as keyof typeof parsed.data] !== undefined &&
                !ssidSecurityGroupActive(group, parsed.data.security ?? before.security)
            ) {
                throw new Error(`${group} does not apply to the selected SSID security mode. No settings were written.`);
            }
        }
        const merged = mergeSsidConfig(before, parsed.data);
        const key = ssidRecord(merged.pskSetting)?.securityKey;
        const suppliedKey = parsed.data.pskSetting?.securityKey;
        if (merged.security === 3 && (typeof key !== 'string' || (suppliedKey === undefined && (/^\*+$/.test(key) || key === '[redacted]')))) {
            throw new Error('Cannot preserve a hidden SSID password. Supply the actual pskSetting.securityKey; no settings were written.');
        }
        const complete = completeSsidSchema.safeParse(merged);
        if (!complete.success) {
            const fields = complete.error.issues.map((issue) => issue.path.join('.')).join(', ');
            throw new Error(`Cannot preserve a valid SSID basic configuration (${fields}); supply the missing settings. No settings were written.`);
        }
        const changes = requested
            .filter(({ path, value }) => !fieldMatches(value, ssidField(before, path)))
            .map(({ path, value }) => ({
                field: path.join('.'),
                before: ssidSecretField(path) ? '[redacted]' : ssidField(before, path),
                after: ssidSecretField(path) ? '[redacted]' : value,
            }));
        if (dryRun || changes.length === 0) {
            return { dryRun, written: false, changes, verification: { status: changes.length === 0 ? 'verified' : 'not-run', attempts: 0 } };
        }

        // The API has no conditional write: refuse detected drift immediately before submitting.
        let fresh: Record<string, unknown> | undefined;
        try {
            fresh = ssidRecord(await this.getSsidDetail(wlanId, ssidId, siteId));
        } catch {
            throw new Error('Cannot confirm unchanged SSID settings before writing. No settings were written.');
        }
        if (!fresh) throw new Error('Cannot confirm unchanged SSID settings before writing. No settings were written.');
        const snapshot = mergeSsidConfig(before, {});
        const latest = mergeSsidConfig(fresh, {});
        const snapshotFields = [...ssidRequestedFields(snapshot), ...ssidRequestedFields(latest)];
        if (snapshotFields.some(({ path }) => !fieldMatches(ssidField(snapshot, path), ssidField(latest, path)))) {
            throw new Error('SSID settings changed while preparing this update. Read the latest SSID and retry; no settings were written.');
        }

        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(
            `/sites/${encodeURIComponent(resolvedSiteId)}/wireless-network/wlans/${encodeURIComponent(wlanId)}/ssids/${encodeURIComponent(ssidId)}/update-basic-config`
        );
        let response: OmadaApiResponse<unknown> | undefined;
        try {
            // A lost acknowledgement must never replay a mutation, including through auth retry.
            response = await this.request.request<OmadaApiResponse<unknown>>({ method: 'PATCH', url: path, data: complete.data }, false);
        } catch {
            // Reconcile state below; request errors may contain the submitted password, so do not echo them.
        }
        if (response !== undefined && response.errorCode !== 0) {
            const code = typeof response.errorCode === 'number' && Number.isFinite(response.errorCode) ? ` (errorCode: ${response.errorCode})` : '';
            throw new Error(`SSID update rejected by the controller${code}. No automatic retry was made.`);
        }
        const requestedNames = new Set(requested.map(({ path }) => JSON.stringify(path)));
        const preserved = ssidRequestedFields(complete.data).filter(({ path }) => !requestedNames.has(JSON.stringify(path)));
        let mismatchedFields: string[] = [];
        let unexpectedChanges: string[] = [];
        let unverifiedPreservedFields: string[] = [];
        const verification = await verifyWrite(
            () => this.getSsidDetail(wlanId, ssidId, siteId),
            (observed) => {
                const unreadable = requested.some(
                    ({ path }) => ssidField(observed, path) === undefined || ssidHiddenSecret(path, ssidField(observed, path))
                );
                mismatchedFields = requested
                    .filter(({ path, value }) => !fieldMatches(value, ssidField(observed, path)))
                    .map(({ path }) => path.join('.'));
                unverifiedPreservedFields = preserved
                    .filter(({ path }) => ssidHiddenSecret(path, ssidField(observed, path)))
                    .map(({ path }) => path.join('.'));
                const readablePreserved = preserved.filter(({ path }) => !ssidHiddenSecret(path, ssidField(observed, path)));
                unexpectedChanges = readablePreserved
                    .filter(({ path, value }) => ssidField(observed, path) !== undefined && !fieldMatches(value, ssidField(observed, path)))
                    .map(({ path }) => path.join('.'));
                const missingPreserved = readablePreserved.some(({ path }) => ssidField(observed, path) === undefined);
                const readableRequestedMismatch = requested.some(({ path, value }) => {
                    const actual = ssidField(observed, path);
                    return actual !== undefined && !ssidHiddenSecret(path, actual) && !fieldMatches(value, actual);
                });
                if (unexpectedChanges.length > 0 || readableRequestedMismatch) return false;
                if (unreadable || missingPreserved) throw new Error('The controller did not expose all fields needed for verification.');
                return mismatchedFields.length === 0 && unexpectedChanges.length === 0;
            }
        );
        const oldConfig = safeSsidChangeConfig(before);
        const observedConfig = safeSsidChangeConfig(verification.observed);
        const receipt =
            this.controllerId &&
            verification.status === 'verified' &&
            oldConfig &&
            observedConfig &&
            oldConfig.security === observedConfig.security &&
            sameShape(oldConfig, observedConfig)
                ? ssidChangeReceiptSchema.safeParse({
                      version: 1,
                      resource: 'ssid-basic',
                      controllerId: this.controllerId,
                      siteId: resolvedSiteId,
                      wlanId,
                      ssidId,
                      before: oldConfig,
                      applied: observedConfig,
                  })
                : undefined;
        return {
            ...(receipt?.success
                ? { rollbackReceipt: receipt.data }
                : this.controllerId
                  ? {
                        rollbackUnavailable:
                            'SSID rollback requires complete, secret-free open/enterprise configuration with unchanged field presence and verified read-back.',
                    }
                  : {}),
            dryRun: false,
            written: response === undefined ? 'unknown' : true,
            acknowledged: response !== undefined,
            changes,
            verification: {
                status: verification.status,
                attempts: verification.attempts,
                mismatchedFields,
                unexpectedChanges,
                unverifiedPreservedFields,
                ...(verification.status === 'unknown'
                    ? { message: 'Requested settings could not be confirmed. Read the SSID before deciding whether to retry.' }
                    : {}),
            },
        };
    }

    public async rollbackSsidChange(receipt: SsidChangeReceipt, dryRun = true): Promise<unknown> {
        const parsed = ssidChangeReceiptSchema.parse(receipt);
        if (!this.controllerId || parsed.controllerId !== this.controllerId) throw new Error('Rollback receipt belongs to a different controller');
        if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean');
        const current = safeSsidChangeConfig(await this.getSsidDetail(parsed.wlanId, parsed.ssidId, parsed.siteId));
        if (isDeepStrictEqual(current, parsed.before))
            return {
                operation: 'rollback',
                resource: parsed.resource,
                dryRun,
                written: false,
                changes: [],
                verification: { status: 'verified', attempts: 0 },
            };
        if (!current || !isDeepStrictEqual(current, parsed.applied))
            throw new Error('Rollback refused: SSID basic settings changed after this receipt was issued.');
        const result = await this.updateSsid(parsed.wlanId, parsed.ssidId, parsed.before, parsed.siteId, dryRun, parsed.applied);
        return { ...(result as Record<string, unknown>), operation: 'rollback', resource: parsed.resource };
    }

    /**
     * Enable or disable an SSID network-wide.
     * Not part of the documented Open API surface — confirmed by capturing the controller's own
     * web UI network traffic, since neither PUT/PATCH on /ssids/{ssidId} (405, GET/DELETE only)
     * nor the update-basic-config sub-resource honors an ssidEnable field.
     *
     * @param ssidId - SSID ID (can be obtained from getSsidList)
     */
    public async setSsidEnable(ssidId: string, enable: boolean, siteId?: string): Promise<unknown> {
        if (!ssidId) {
            throw new Error('An ssidId must be provided. Use getSsidList to get available SSID IDs.');
        }

        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/wireless-network/ssids/${encodeURIComponent(ssidId)}/enable`);
        const response = await this.request.request<OmadaApiResponse<unknown>>({ method: 'PATCH', url: path, data: { ssidEnable: enable } });
        return this.request.ensureSuccess(response);
    }

    /**
     * Get firewall settings for a site.
     * OperationId: getFirewallSetting
     */
    public async getFirewallSetting(siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/firewall`);
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * Get IDS/IPS (threat protection) config for a site's gateway.
     * OperationId: getIpsConfig. Public Open API — not internal-web-UI-only, unlike ACLs/IP groups.
     * Not all gateway models support IDS/IPS; the controller signals that with errorCode -35205
     * ("The adopted gateway does not support IDS/IPS configurations") instead of a generic failure.
     * That's a meaningful, distinct answer for a network audit, so it's surfaced as
     * `{ supported: false, reason }` here rather than thrown.
     */
    public async getIpsSetting(siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/network-security/ips`);
        const response = await this.request.get<OmadaApiResponse<unknown>>(path);

        if (response.errorCode === IPS_UNSUPPORTED_ERROR_CODE) {
            return {
                supported: false,
                reason: response.msg ?? 'This gateway does not support IDS/IPS configuration.',
            };
        }

        return { supported: true, ...(this.request.ensureSuccess(response) as Record<string, unknown>) };
    }

    /**
     * Enable/disable and configure IDS/IPS (threat protection) for a site's gateway.
     * OperationId: setIpsConfig. PATCH on the same resource getIpsSetting reads. Confirmed live:
     * `{ enable: false }` succeeds (errorCode 0); `{ enable: true }` was rejected with
     * IPS_UNSUPPORTED_ERROR_CODE on every gateway model available for testing (ER605 v2.0) even
     * though getIpsSetting reports `supported: true` for it — so that model's read-side support
     * flag doesn't reflect actual write support. `mode`/`level`/allow-list field names follow
     * TP-Link's documented shape but are unverified against a live enabled-state response, since
     * no available gateway would accept enabling. Same graceful handling as getIpsSetting applies
     * here: report `{ supported: false, reason }` instead of throwing on that errorCode, since it's
     * a meaningful per-gateway-model answer rather than a request error.
     */
    public async setIpsSetting(data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/network-security/ips`);
        const response = await this.request.request<OmadaApiResponse<unknown>>({ method: 'PATCH', url: path, data });

        if (response.errorCode === IPS_UNSUPPORTED_ERROR_CODE) {
            return {
                supported: false,
                reason: response.msg ?? 'This gateway does not support IDS/IPS configuration.',
            };
        }

        return { supported: true, ...(this.request.ensureSuccess(response) as Record<string, unknown>) };
    }

    /**
     * Create a new LAN network (v2 API).
     */
    public async createLanNetwork(data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/lan-networks`, 'v2');
        const response = await this.request.post<OmadaApiResponse<unknown>>(path, data);
        return this.request.ensureSuccess(response);
    }

    /**
     * Update an existing LAN network (v2 API).
     * The Open API spec's `/lan-networks/{networkId}` only exposes PATCH — PUT 405s.
     */
    public async updateLanNetwork(networkId: string, data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/lan-networks/${encodeURIComponent(networkId)}`, 'v2');
        const response = await this.request.request<OmadaApiResponse<unknown>>({ method: 'PATCH', url: path, data });
        return this.request.ensureSuccess(response);
    }

    /**
     * Delete a LAN network (v1 API).
     * The v2 `/lan-networks/{networkId}` path only exposes PATCH — DELETE is v1-only.
     */
    public async deleteLanNetwork(networkId: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/lan-networks/${encodeURIComponent(networkId)}`);
        const response = await this.request.delete<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * Create a new LAN profile (v1 API).
     */
    public async createLanProfile(data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/lan-profiles`);
        const response = await this.request.post<OmadaApiResponse<unknown>>(path, data);
        return this.request.ensureSuccess(response);
    }

    /**
     * Update an existing LAN profile (v1 API).
     */
    public async updateLanProfile(profileId: string, data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/lan-profiles/${encodeURIComponent(profileId)}`);
        const response = await this.request.request<OmadaApiResponse<unknown>>({ method: 'PATCH', url: path, data });
        return this.request.ensureSuccess(response);
    }

    /**
     * Update firewall settings for a site (v1 API).
     * The Open API spec's `/firewall` path only exposes PATCH — PUT 405s.
     */
    public async updateFirewallSetting(data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/firewall`);
        const response = await this.request.request<OmadaApiResponse<unknown>>({ method: 'PATCH', url: path, data });
        return this.request.ensureSuccess(response);
    }

    /**
     * Update a gateway WAN port's connection settings (v1 API).
     * OperationId: modifyWanPortSettings. Despite the Open API spec naming this request body
     * WanPortSettingOpenApiVO — suggesting it mirrors getInternetInfo's `wanPortSettings` read
     * shape — the controller's actual validator rejects that shape outright. Confirmed by
     * capturing the web UI's own request: field names differ (`portUuid` not `portId`, `proto`
     * not `protoType`, `wanPortIpv4Setting.ipv4Dhcp.unicast: "on"/"off"` not `unicastDhcp: bool`,
     * `wanPortMacSetting.method: "recover"` not a numeric enum, `wanPortIpv6Setting.enable: 0/1`
     * not a bool), and only the *active* protocol's sub-object (e.g. `ipv4Dhcp` for `proto:
     * "dhcp"`) should be present — omit the others entirely rather than sending them as `{}`.
     * Passing the read-model shape through unchanged produces ~50 unrelated validation errors
     * naming fields (`mssClampingType`, `subnetMask`, `userName`, `connectionMode`, etc.) that
     * belong to the *other* unused protocol sub-objects, not the one being changed. Minimal
     * working example for enabling unicast DHCP on WAN1:
     * ```json
     * {
     *   "portDesc": "",
     *   "portUuid": "1_e98d1ea14d7c401591fdfcf431e5c348",
     *   "wanPortMacSetting": { "portUuid": "1_e98d1ea14d7c401591fdfcf431e5c348", "method": "recover" },
     *   "wanPortIpv4Setting": {
     *     "proto": "dhcp",
     *     "ipv4Dhcp": { "unicast": "on", "mtu": 1500, "dhcpOptions": [] },
     *     "vlanId": 0, "qosTagEnable": false, "portDesc": "",
     *     "portUuid": "1_e98d1ea14d7c401591fdfcf431e5c348",
     *     "supportQosTagEnable": true, "supportInternetVlan": true
     *   },
     *   "wanPortIpv6Setting": { "enable": 0, "portUuid": "1_e98d1ea14d7c401591fdfcf431e5c348" }
     * }
     * ```
     * `type` is hardcoded to 0 (WAN); this method doesn't cover the sibling USB/LTE port types
     * the same endpoint also accepts, since none of this tool's callers manage those.
     */
    public async updateWanPortSetting(portSetting: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/wan/networks/port-setting`);
        const response = await this.request.request<OmadaApiResponse<unknown>>({
            method: 'PATCH',
            url: path,
            data: { type: 0, wanPortSetting: portSetting },
        });
        return this.request.ensureSuccess(response);
    }

    /**
     * Get paginated events for a site (v1 API).
     * The Open API spec's path is `/sites/{siteId}/logs/events`, not `/sites/{siteId}/events`
     * — the latter 404s. `filters.timeStart`/`filters.timeEnd` (epoch milliseconds) are required
     * by the API; default to the last 7 days when not supplied, matching the default window the
     * sibling `audit-logs` endpoint applies internally when its own time filter is omitted.
     *
     * `keyPrefix`/`excludeKeyPrefix` filter on the event `key` (e.g. `DEV_` or `OSG_`). The API has no
     * such filter, so these scan up to EVENT_SCAN_MAX_PAGES server pages and paginate the matches;
     * `scanTruncated` is set when the scan cap was hit before the whole time range was covered.
     */
    public async listEvents(
        siteId?: string,
        page = 1,
        pageSize = 10,
        timeStart?: number,
        timeEnd?: number,
        module?: 'System' | 'Device' | 'Client',
        keyPrefix?: string,
        excludeKeyPrefix?: string,
        scanOptions?: { maxPages: number }
    ): Promise<PaginatedResult<unknown> & { scanTruncated?: boolean }> {
        const maxPages = scanOptions?.maxPages ?? EVENT_SCAN_MAX_PAGES;
        if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > EVENT_SCAN_MAX_PAGES) throw new Error('Invalid event scan page bound');
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const resolvedTimeEnd = timeEnd ?? Date.now();
        const resolvedTimeStart = timeStart ?? resolvedTimeEnd - 7 * 24 * 60 * 60 * 1000;
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/logs/events`);
        const params: Record<string, unknown> = {
            page,
            pageSize,
            'filters.timeStart': resolvedTimeStart,
            'filters.timeEnd': resolvedTimeEnd,
        };
        if (module !== undefined) {
            params['filters.module'] = module;
        }
        if (keyPrefix === undefined && excludeKeyPrefix === undefined) {
            const response = await this.request.get<OmadaApiResponse<PaginatedResult<unknown>>>(path, params);
            return this.request.ensureSuccess(response);
        }

        // The API has no event-key filter, so scan server pages and filter client-side.
        const matches: unknown[] = [];
        let scanTruncated = false;
        for (let scanPage = 1; ; scanPage++) {
            const response = await this.request.get<OmadaApiResponse<PaginatedResult<{ key?: string }>>>(path, {
                ...params,
                page: scanPage,
                pageSize: EVENT_SCAN_PAGE_SIZE,
            });
            const result = this.request.ensureSuccess(response);
            if (!Array.isArray(result.data)) throw new Error('Event scan did not return a record array');
            for (const event of result.data ?? []) {
                const key = event.key ?? '';
                if ((keyPrefix === undefined || key.startsWith(keyPrefix)) && (excludeKeyPrefix === undefined || !key.startsWith(excludeKeyPrefix))) {
                    matches.push(event);
                }
            }
            if (!Number.isSafeInteger(result.totalRows) || Number(result.totalRows) < 0) {
                scanTruncated = true;
                break;
            }
            if (scanPage * EVENT_SCAN_PAGE_SIZE >= (result.totalRows ?? 0)) {
                break;
            }
            if (scanPage >= maxPages) {
                scanTruncated = true;
                break;
            }
        }
        const data = matches.slice((page - 1) * pageSize, page * pageSize);
        return { data, totalRows: matches.length, currentPage: page, currentSize: data.length, ...(scanTruncated && { scanTruncated }) };
    }

    /**
     * Get paginated audit logs for a site (v1 API): system logs and configuration changes.
     * The Open API spec's path is `/sites/{siteId}/audit-logs`, not `/sites/{siteId}/logs`
     * — the latter 404s.
     */
    public async listLogs(siteId?: string, page = 1, pageSize = 10): Promise<PaginatedResult<unknown>> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/audit-logs`);
        const response = await this.request.get<OmadaApiResponse<PaginatedResult<unknown>>>(path, {
            page,
            pageSize,
        });
        return this.request.ensureSuccess(response);
    }

    /**
     * Get paginated alerts for a site (v1 API).
     * Path is `/sites/{siteId}/logs/alerts`. Like `logs/events`, `filters.timeStart`/`filters.timeEnd`
     * (epoch milliseconds) default to the last 7 days when not supplied.
     */
    public async listAlerts(
        siteId?: string,
        page = 1,
        pageSize = 10,
        timeStart?: number,
        timeEnd?: number,
        module?: 'System' | 'Device' | 'Client',
        resolved?: boolean
    ): Promise<PaginatedResult<unknown>> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        const resolvedTimeEnd = timeEnd ?? Date.now();
        const resolvedTimeStart = timeStart ?? resolvedTimeEnd - 7 * 24 * 60 * 60 * 1000;
        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/logs/alerts`);
        const params: Record<string, unknown> = {
            page,
            pageSize,
            'filters.timeStart': resolvedTimeStart,
            'filters.timeEnd': resolvedTimeEnd,
        };
        if (module !== undefined) {
            params['filters.module'] = module;
        }
        if (resolved !== undefined) {
            params['filters.resolved'] = resolved;
        }
        const response = await this.request.get<OmadaApiResponse<PaginatedResult<unknown>>>(path, params);
        return this.request.ensureSuccess(response);
    }

    /**
     * Update a switch port configuration (v1 API).
     */
    public updateSwitchPort(_switchMac: string, _portId: string, _data: Record<string, unknown>, _siteId?: string): Promise<unknown> {
        return Promise.reject(
            new Error('Generic switch port PATCH is not a verified Open API operation. Use the guarded dedicated switch port tools.')
        );
    }

    /**
     * List firewall ACL rules for a site.
     * Uses the internal web UI API when web credentials are configured (required for OC200),
     * otherwise falls back to the Open API.
     */
    public async listFirewallAcls(siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);

        if (this.hasInternalApi) {
            logger.info('Using internal API for listFirewallAcls');
            const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/firewall/acls`;
            const response = await this.internalRequest!.get<OmadaApiResponse<unknown>>(path, {
                type: 0,
                currentPage: 1,
                currentPageSize: 100,
            });
            return this.internalRequest!.ensureSuccess(response);
        }

        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/acls/osg-acls`);
        try {
            return await this.request.fetchPaginated<unknown>(path);
        } catch (error) {
            throw explainGatewayAclListError(error);
        }
    }

    /**
     * Create a firewall ACL rule.
     * Uses the internal web UI API when web credentials are configured (required for OC200),
     * otherwise falls back to the Open API.
     */
    public async createFirewallAcl(data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);

        if (this.hasInternalApi) {
            logger.info('Using internal API for createFirewallAcl');
            const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/firewall/acls`;
            const response = await this.internalRequest!.post<OmadaApiResponse<unknown>>(path, data);
            return this.internalRequest!.ensureSuccess(response);
        }

        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/acls/osg-acls`);
        const response = await this.request.post<OmadaApiResponse<unknown>>(path, data);
        return this.request.ensureSuccess(response);
    }

    /**
     * Update an existing firewall ACL rule.
     * Uses the internal web UI API when web credentials are configured (required for OC200),
     * otherwise falls back to the Open API.
     */
    public async updateFirewallAcl(aclId: string, data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);

        if (this.hasInternalApi) {
            logger.info('Using internal API for updateFirewallAcl');
            const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/firewall/acls/${encodeURIComponent(aclId)}`;
            const response = await this.internalRequest!.put<OmadaApiResponse<unknown>>(path, data);
            return this.internalRequest!.ensureSuccess(response);
        }

        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/acls/osg-acls/${encodeURIComponent(aclId)}`);
        const response = await this.request.put<OmadaApiResponse<unknown>>(path, data);
        return this.request.ensureSuccess(response);
    }

    /**
     * Delete a firewall ACL rule.
     * Uses the internal web UI API when web credentials are configured (required for OC200),
     * otherwise falls back to the Open API.
     */
    public async deleteFirewallAcl(aclId: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);

        if (this.hasInternalApi) {
            logger.info('Using internal API for deleteFirewallAcl');
            const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/firewall/acls/${encodeURIComponent(aclId)}`;
            const response = await this.internalRequest!.delete<OmadaApiResponse<unknown>>(path);
            return this.internalRequest!.ensureSuccess(response);
        }

        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/acls/${encodeURIComponent(aclId)}`);
        const response = await this.request.delete<OmadaApiResponse<unknown>>(path);
        return this.request.ensureSuccess(response);
    }

    /**
     * List IP/Port groups for a site (internal API only).
     * These groups can be used as source/destination in firewall ACL rules.
     * Requires OMADA_WEB_USERNAME and OMADA_WEB_PASSWORD to be configured.
     */
    public async listIpGroups(siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);

        if (!this.hasInternalApi) {
            throw new Error(
                'listIpGroups requires the internal web UI API. ' +
                    'Set OMADA_WEB_USERNAME and OMADA_WEB_PASSWORD environment variables to enable it.'
            );
        }

        const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/profiles/groups`;
        const response = await this.internalRequest!.get<OmadaApiResponse<unknown>>(path, {
            currentPage: 1,
            currentPageSize: 100,
        });
        return this.internalRequest!.ensureSuccess(response);
    }

    /**
     * List live Dynamic DNS status for a site. Internal API only: the Open API grid reports whether
     * an entry is enabled, but not its update result or IP. The path and codes come from the web UI's
     * Insights > Dynamic DNS page. The controller's `lastUpdated` advanced about every five minutes
     * for an entry with an hourly update interval, so it is returned as `lastReported`, the controller's timestamp. Only known
     * fields are returned, because some providers accept a token as the username.
     */
    public async listDynamicDns(siteId?: string): Promise<DynamicDnsEntry[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        this.requireInternalApi('listDynamicDns');

        const path = `/sites/${encodeURIComponent(resolvedSiteId)}/insight/ddns`;
        const rows = await readResourceRows(async (page) => {
            const response = await this.internalRequest!.get<OmadaApiResponse<unknown>>(path, { currentPage: page, currentPageSize: 100 });
            return this.internalRequest!.ensureSuccess(response);
        });
        const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
        const label = (labels: string[], code: unknown) => (typeof code === 'number' ? labels[code] : undefined);
        return rows.map((row) => {
            const { lastUpdated } = row;
            const reported = typeof lastUpdated === 'number' && lastUpdated > 0 ? new Date(lastUpdated) : undefined;
            return {
                id: row.id,
                provider: label(DDNS_PROVIDERS, row.service),
                domainName: text(row.domainName),
                status: label(DDNS_STATES, row.statusEnum) ?? ddnsReply(row.status),
                ip: text(row.ip),
                lastReported: reported && !Number.isNaN(reported.getTime()) ? reported.toISOString() : undefined,
                interfacePortId: text(row.interfacePortId),
            };
        });
    }

    /**
     * List static routes for a site.
     * Uses the internal web UI API (`/setting/transmission/staticRoutings`) when web credentials
     * are configured — confirmed by capturing the controller's own web UI network traffic; the
     * public Open API path this previously called (`/setting/routes`) 404s and appears to not
     * exist. Falls back to that public path (unverified) when internal auth isn't available.
     * Only fetches the first 100 routes; fine for a typical site's route table but not truly
     * paginated like the public-API-backed list methods.
     */
    public async listRoutes(siteId?: string): Promise<unknown[]> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);

        if (this.hasInternalApi) {
            logger.info('Using internal API for listRoutes');
            const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/transmission/staticRoutings`;
            const response = await this.internalRequest!.get<OmadaApiResponse<PaginatedResult<unknown>>>(path, {
                currentPage: 1,
                currentPageSize: 100,
            });
            const result = this.internalRequest!.ensureSuccess(response);
            return result.data ?? [];
        }

        const path = this.buildPath(`/sites/${encodeURIComponent(resolvedSiteId)}/setting/routes`);
        return await this.request.fetchPaginated<unknown>(path);
    }

    /**
     * Create a static route. Internal API only — there is no known public Open API equivalent.
     * `data` shape confirmed by capturing the controller's own web UI traffic, e.g.:
     * `{ name, status, destinations: ["203.0.113.0/24"], routeType: 0, nextHopIp: "192.168.0.1", metric: "15" }`
     * (`routeType: 0` = Next Hop; the UI also offers an Interface route type, not yet captured).
     */
    public async createRoute(data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        this.requireInternalApi('createRoute');

        const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/transmission/staticRoutings`;
        const response = await this.internalRequest!.post<OmadaApiResponse<unknown>>(path, data);
        return this.internalRequest!.ensureSuccess(response);
    }

    /**
     * Update an existing static route. Internal API only. Same body shape as `createRoute`.
     */
    public async updateRoute(routeId: string, data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        this.requireInternalApi('updateRoute');

        const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/transmission/staticRoutings/${encodeURIComponent(routeId)}`;
        const response = await this.internalRequest!.put<OmadaApiResponse<unknown>>(path, data);
        return this.internalRequest!.ensureSuccess(response);
    }

    /**
     * Delete a static route by its ID. Internal API only.
     */
    public async deleteRoute(routeId: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        this.requireInternalApi('deleteRoute');

        const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/transmission/staticRoutings/${encodeURIComponent(routeId)}`;
        const response = await this.internalRequest!.delete<OmadaApiResponse<unknown>>(path);
        return this.internalRequest!.ensureSuccess(response);
    }

    /**
     * Create a port forwarding rule. Internal API only — there is no known public Open API
     * equivalent (the public `insight/port-forwarding` path is read-only and, per
     * `getPortForwardingStatus`, doesn't reliably work on this controller anyway).
     * `data` shape confirmed by capturing the controller's own web UI traffic, e.g.:
     * `{ name, status, dMZ: false, externalPort: "59999", forwardIp: "192.168.0.253",
     *   forwardPort: "59999", protocol: 1, from: 0, interfaceWanPortId: ["<wan-port-id>"],
     *   virtualWanId: [], featureDescription: [] }`
     * (`protocol`: 0 = All, 1 = TCP, 2 = UDP. `interfaceWanPortId` values come from the WAN port
     * IDs in `getInternetInfo`'s `wanPortSettings`.)
     *
     * The controller does not return the new rule, so it is identified by comparing the rule list
     * before and after the write. Only a single new row matching the submitted settings is
     * returned. The write itself is sent once.
     */
    public async createPortForward(data: Record<string, unknown>, siteId?: string): Promise<CreatePortForwardResult> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        this.requireInternalApi('createPortForward');
        const settings = portForwardRuleSchema.parse(data);

        const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/transmission/portForwardings`;
        const readRules = () =>
            readResourceRows(async (page) => {
                const response = await this.internalRequest!.get<OmadaApiResponse<unknown>>(path, { currentPage: page, currentPageSize: 100 });
                return this.internalRequest!.ensureSuccess(response);
            });

        let existing: Set<string>;
        try {
            existing = new Set((await readRules()).map((rule) => rule.id));
        } catch (error) {
            throw new Error('Could not read the existing port forwarding rules; no rule was created.', { cause: error });
        }

        const response = await this.internalRequest!.post<OmadaApiResponse<unknown>>(path, settings);
        this.internalRequest!.ensureSuccess(response);

        const requested = Object.entries(settings).filter(([field, value]) => field !== PORT_FORWARD_METADATA_FIELD && value !== undefined);
        const findCreated = (rules: ResourceRow[]) =>
            rules.filter(
                (rule) =>
                    !existing.has(rule.id) && requested.every(([field, value]) => Object.hasOwn(rule, field) && fieldMatches(value, rule[field]))
            );
        const { status, attempts, observed, message } = await verifyWrite(readRules, (rules) => findCreated(rules).length === 1);
        const verification = { status, attempts, ...(message ? { message } : {}) };
        if (status === 'verified' && observed) {
            const [rule] = findCreated(observed);
            return { written: true, ruleId: rule.id, rule, verification };
        }

        const reason =
            status === 'unknown'
                ? 'A read failed during verification.'
                : 'The list did not show exactly one new rule matching the requested settings.';
        return {
            written: true,
            verification,
            warning:
                `The controller accepted the rule. ${reason} Check every page of getPortForwardingStatus with the same siteId and type "User". ` +
                'Confirm the rule and its enabled state before retrying to avoid a duplicate.',
        };
    }

    /**
     * Update an existing port forwarding rule. Internal API only. Same body shape as
     * `createPortForward`.
     */
    public async updatePortForward(ruleId: string, data: Record<string, unknown>, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        this.requireInternalApi('updatePortForward');
        const settings = portForwardRuleSchema.parse(data);

        const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/transmission/portForwardings/${encodeURIComponent(ruleId)}`;
        const response = await this.internalRequest!.put<OmadaApiResponse<unknown>>(path, settings);
        return this.internalRequest!.ensureSuccess(response);
    }

    /**
     * Delete a port forwarding rule by its ID. Internal API only.
     */
    public async deletePortForward(ruleId: string, siteId?: string): Promise<unknown> {
        const resolvedSiteId = this.site.resolveSiteId(siteId);
        this.requireInternalApi('deletePortForward');

        const path = `/sites/${encodeURIComponent(resolvedSiteId)}/setting/transmission/portForwardings/${encodeURIComponent(ruleId)}`;
        const response = await this.internalRequest!.delete<OmadaApiResponse<unknown>>(path);
        return this.internalRequest!.ensureSuccess(response);
    }

    /**
     * Throw a clear, actionable error when an internal-API-only operation is called without
     * OMADA_WEB_USERNAME/OMADA_WEB_PASSWORD configured, instead of a confusing null-pointer
     * failure from calling a method on `this.internalRequest` when it's undefined.
     */
    private requireInternalApi(operation: string): void {
        if (!this.hasInternalApi) {
            throw new Error(
                `${operation} requires the internal web UI API. ` +
                    'Set OMADA_WEB_USERNAME and OMADA_WEB_PASSWORD environment variables to enable it.'
            );
        }
    }
}
