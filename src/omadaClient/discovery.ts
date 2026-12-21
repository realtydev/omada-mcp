import type { AxiosInstance } from 'axios';
import type { EnvironmentConfig } from '../config.js';
import { CatalogCache } from '../discovery/cache.js';
import type { ApiMethod, ApiOperation, ApiSearchOptions, OperationCatalog } from '../discovery/catalog.js';
import { type DiscoveryTarget, executeDiscoveredOperation } from '../discovery/execute.js';
import { CatalogLoadError, CatalogLoader, catalogSnapshot, documentationPath } from '../discovery/load.js';
import { ToolAccessPolicy } from '../server/toolPolicy.js';
import type { RequestHandler } from './request.js';

export interface DiscoveryPolicy {
    readOnly?: boolean;
    accessPolicy?: ToolAccessPolicy;
}
export type SearchApiOperationsOptions = Pick<ApiSearchOptions, 'query' | 'tag' | 'limit' | 'offset' | 'detail'> & { method?: ApiMethod };
export interface ExecuteApiOperationOptions {
    operationId: string;
    customerId?: string;
    params?: Record<string, unknown>;
    body?: unknown;
    dryRun?: boolean;
    files?: Record<string, string | string[]>;
    downloadFile?: string;
}

export type ResolveDiscoveryTarget = (operation: ApiOperation, options: ExecuteApiOperationOptions) => Promise<DiscoveryTarget>;

type DiscoveryConfig = Pick<EnvironmentConfig, 'apiSpec' | 'requestTimeout'> &
    Partial<Pick<EnvironmentConfig, 'baseUrl' | 'omadacId' | 'mspId' | 'strictSsl' | 'caFile'>>;

// Only the controller build identifies the schema. The metadata API version is unrelated.
async function firmwareVersion(http: AxiosInstance, timeout = 5000): Promise<string | undefined> {
    const { data } = await http.get('/api/info', { maxRedirects: 0, maxContentLength: 256 * 1024, timeout: Math.min(timeout, 5000) });
    const info = data?.errorCode === undefined ? data : data.errorCode === 0 ? data.result : undefined;
    const version = info?.controllerVer ?? info?.controllerVersion ?? info?.version;
    return typeof version === 'string' && version.length <= 100 && /^v?\d+(?:\.\d+){1,5}(?:[-+ ][a-zA-Z0-9. ()_-]+)?$/.test(version)
        ? version
        : undefined;
}

export function createDiscoveryCatalog(http: AxiosInstance, config: DiscoveryConfig): CatalogLoader {
    const disk =
        config.apiSpec !== 'bundled' && config.baseUrl && config.omadacId
            ? new CatalogCache([config.baseUrl, config.omadacId, config.mspId, config.strictSsl, config.caFile], () =>
                  firmwareVersion(http, config.requestTimeout)
              )
            : undefined;
    return new CatalogLoader(
        async (path) => {
            const response = await http.get<unknown>(documentationPath(path), {
                // Same controller/TLS agent, no redirects or external references. No token is sent to documentation endpoints.
                maxRedirects: 0,
                maxContentLength: 16 * 1024 * 1024,
                timeout: Math.min(config.requestTimeout ?? 30_000, 60_000),
            });
            return response.data;
        },
        config.apiSpec,
        undefined,
        disk
    );
}

/** Discovery stays lazy so existing tools and offline stdio initialization retain their behavior. */
export class DiscoveryOperations {
    private readonly loader: CatalogLoader;
    constructor(
        private readonly request: RequestHandler,
        http: AxiosInstance,
        private readonly config: DiscoveryConfig &
            Pick<EnvironmentConfig, 'omadacId' | 'siteId' | 'toolProfile' | 'toolCategories' | 'transferDirectory' | 'maxTransferBytes'>,
        loader?: CatalogLoader
    ) {
        this.loader = loader ?? createDiscoveryCatalog(http, config);
    }

    private readOnly(policy: DiscoveryPolicy): boolean {
        return this.config.toolProfile === 'read-only' || policy.readOnly === true || policy.accessPolicy?.readOnly === true;
    }

    private accessPolicy(policy: DiscoveryPolicy): ToolAccessPolicy {
        const configured = new ToolAccessPolicy(this.config.toolProfile, this.config.toolCategories);
        return configured.intersect(policy.accessPolicy ?? new ToolAccessPolicy(policy.readOnly ? 'read-only' : 'full'));
    }

    /** Share provenance and structural eligibility without fetching a second specification. */
    public async getCatalog(): Promise<OperationCatalog> {
        return await this.loader.get();
    }

    public async searchApiOperations(options: SearchApiOperationsOptions = {}, policy: DiscoveryPolicy = {}): Promise<unknown> {
        if (this.readOnly(policy) && options.method && options.method !== 'GET') throw new Error('Read-only discovery only exposes GET operations');
        const access = this.accessPolicy(policy);
        const catalog = await this.loader.get();
        return {
            ...catalog.search({
                ...options,
                readOnly: this.readOnly(policy),
                allowsOperation: (operation) => access.allowsOperation(operation.method, operation.path),
            }),
            discoveryDiagnostics: this.loader.diagnostics(catalog),
        };
    }

    public async describeApiOperation(operationId: string, policy: DiscoveryPolicy = {}): Promise<unknown> {
        const catalog = await this.loader.get();
        const operation = catalog.get(operationId);
        if (operation && !this.accessPolicy(policy).allowsOperation(operation.method, operation.path)) {
            if (this.readOnly(policy) && operation.method !== 'GET') throw new Error('The read-only profile does not expose write operations');
            throw new Error('Unknown or inaccessible API operation.');
        }
        return { ...catalog.describe(operationId, { readOnly: this.readOnly(policy) }), discoveryDiagnostics: this.loader.diagnostics(catalog) };
    }

    /** Refresh only the configured documentation source; never perform controller mutations. */
    public async refreshApiCatalog(confirmLive = false): Promise<unknown> {
        if (this.loader.mode !== 'bundled' && confirmLive !== true) {
            return {
                status: 'confirmation_required',
                warning:
                    'Generating API documentation can exhaust controller memory and disrupt connectivity, especially after a restart. Ask the operator before retrying with confirmLive: true.',
                mode: this.loader.mode,
            };
        }
        // Resolve a prior disk snapshot before replacing it, even if refresh was the first tool call.
        const previous = this.loader.peek() ?? (this.loader.mode === 'auto' ? await this.loader.get().catch(() => undefined) : undefined);
        const previousSnapshot = previous ? catalogSnapshot(previous) : undefined;
        try {
            const catalog = await this.loader.refresh();
            const current = catalogSnapshot(catalog);
            const discoveryDiagnostics = this.loader.diagnostics(catalog);
            if (this.loader.mode !== 'bundled' && catalog.source !== 'live') {
                return { status: 'failed', current, cacheRetained: previous === catalog, discoveryDiagnostics };
            }
            return {
                status: 'refreshed',
                current,
                ...(previousSnapshot ? { previous: previousSnapshot, changed: previousSnapshot.documentHash !== current.documentHash } : {}),
                discoveryDiagnostics,
            };
        } catch (error) {
            const current = this.loader.peek();
            return {
                status: 'failed',
                cacheRetained: current !== undefined,
                ...(current ? { current: catalogSnapshot(current) } : {}),
                ...(error instanceof CatalogLoadError ? { discoveryDiagnostics: error.diagnostics } : { reason: 'catalogue_load_failed' }),
            };
        }
    }

    public async executeApiOperation(
        options: ExecuteApiOperationOptions,
        policy: DiscoveryPolicy = {},
        resolveTarget?: ResolveDiscoveryTarget
    ): Promise<unknown> {
        if (options.customerId !== undefined && !resolveTarget) throw new Error('customerId requires MSP customer routing.');
        const catalogue: OperationCatalog = await this.loader.get();
        return await executeDiscoveredOperation(catalogue, this.request, options, {
            omadacId: this.config.omadacId,
            mspId: this.config.mspId,
            transferDirectory: this.config.transferDirectory,
            maxTransferBytes: this.config.maxTransferBytes,
            siteId: this.config.siteId,
            readOnly: this.readOnly(policy),
            accessPolicy: this.accessPolicy(policy),
            ...(resolveTarget ? { resolveTarget: (operation) => resolveTarget(operation, options) } : {}),
        });
    }
}
