import type { OmadaSiteSummary } from '../types/index.js';

import type { RequestHandler } from './request.js';

/**
 * Site-related operations for the Omada API.
 */
export class SiteOperations {
    constructor(
        private readonly request: RequestHandler,
        private readonly buildPath: (path: string) => string,
        private readonly defaultSiteId?: string
    ) {}

    /**
     * List all sites accessible to the authenticated user.
     */
    public async listSites(): Promise<OmadaSiteSummary[]> {
        return await this.request.fetchPaginated<OmadaSiteSummary>(this.buildPath('/sites'));
    }

    public async readSite(name?: string): Promise<string> {
        if (!name && this.defaultSiteId) return this.defaultSiteId;
        const sites = await this.listSites();
        const matches = name
            ? sites.filter((site) => typeof site.name === 'string' && site.name.trim().toLowerCase() === name.trim().toLowerCase())
            : sites;
        if (matches.length !== 1 || !matches[0].siteId)
            throw new Error('Select one site with siteId or name: followed by an exact site name. Use listSites to see available sites.');
        return matches[0].siteId;
    }

    /**
     * Resolve a site ID from the parameter or default configuration.
     * @throws {Error} If no site ID is available
     */
    public resolveSiteId(siteId?: string): string {
        if (siteId) {
            return siteId;
        }

        if (this.defaultSiteId) {
            return this.defaultSiteId;
        }

        throw new Error('A site id must be provided either in the environment or as a parameter.');
    }
}
