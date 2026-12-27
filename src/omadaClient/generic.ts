import { isManagedResourceWrite } from '../discovery/managedResources.js';
import { ToolAccessPolicy } from '../server/toolPolicy.js';
import { redactForLogs } from '../utils/redact.js';
import type { RequestHandler } from './request.js';

/**
 * Generic API operations for the Omada API.
 * Provides an escape hatch for any API call not explicitly covered.
 */
export class GenericOperations {
    constructor(
        private readonly request: RequestHandler,
        private readonly buildPath: (path: string, version?: string) => string,
        private readonly policy = new ToolAccessPolicy()
    ) {}

    /**
     * Execute an arbitrary Omada API call.
     */
    public async genericApiCall(
        method: string,
        path: string,
        version = 'v1',
        body?: unknown,
        queryParams?: Record<string, unknown>
    ): Promise<unknown> {
        this.policy.assertGeneric(method, path, version, queryParams);
        const fullPath = this.buildPath(path, version);
        if (
            method !== 'GET' &&
            (/\/clients\/[^/]+\/lock-to-ap\/?$/.test(fullPath) ||
                (/\/clients\/config\/?$/.test(fullPath) && (typeof body !== 'object' || body === null || Object.hasOwn(body, 'lockToAp'))))
        )
            throw new Error('Use setClientApLock for guarded AP-lock changes.');
        if (isManagedResourceWrite(method, fullPath) || (method !== 'GET' && /\/maintenance\/(?:multi-)?backup\//.test(fullPath)))
            throw new Error('Use executeApiOperation for this write to preserve managed workflow validation and read-back checks.');
        const response = await this.request.request<unknown>({
            method,
            url: fullPath,
            data: body,
            params: queryParams,
        });
        // This endpoint returns the URL as a bare string, so there is no field name to match.
        if (
            method === 'GET' &&
            /\/setting\/service\/ddns\/update-url\/?$/.test(path) &&
            typeof response === 'object' &&
            response !== null &&
            'result' in response &&
            response.result
        )
            return { ...response, result: '[redacted]' };
        return method === 'GET' && version === 'v1' && /^\/sites\/[^/]+\/setting\/service\/ddns\/?$/.test(path) ? redactForLogs(response) : response;
    }
}
