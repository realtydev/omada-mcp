import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { CacheState, CatalogCache } from './cache.js';
import { type ApiDocument, OperationCatalog } from './catalog.js';

const MAX_SPEC_BYTES = 16 * 1024 * 1024;
const MAX_GROUPS = 32;
export type SpecMode = 'auto' | 'live' | 'bundled';
export type SpecFetcher = (path: string) => Promise<unknown>;
export type SpecFailureReason =
    | 'http_error'
    | 'timeout'
    | 'tls_error'
    | 'connection_error'
    | 'unexpected_content'
    | 'invalid_document'
    | 'document_too_large'
    | 'duplicate_document'
    | 'invalid_configuration'
    | 'unsafe_documentation_path'
    | 'too_many_groups'
    | 'group_conflict'
    | 'request_failed';
export interface SpecAttempt {
    stage: 'metadata' | 'combined' | 'configuration' | 'group' | 'default';
    group?: number;
    status: 'ok' | 'failed';
    reason?: SpecFailureReason;
    httpStatus?: number;
}
export interface CatalogDiagnostics {
    mode: SpecMode;
    attemptedAt: number;
    completedAt: number;
    attempts: SpecAttempt[];
    cache?: CacheState;
    controllerVersion?: string;
    savedAt?: number;
    retryAt?: number;
    cooldownPersisted?: boolean;
}
export interface CatalogSnapshot {
    source: OperationCatalog['source'];
    loadedAt: number;
    schemaVersion: string;
    apiVersion?: string;
    documentHash: string;
    operations: number;
}

class SpecError extends Error {
    constructor(readonly reason: SpecFailureReason) {
        super(reason);
    }
}
export class CatalogLoadError extends Error {
    constructor(readonly diagnostics: CatalogDiagnostics) {
        super(
            diagnostics.retryAt
                ? `Live API discovery paused until ${new Date(diagnostics.retryAt).toISOString()}. Use OMADA_API_SPEC=bundled for offline discovery.`
                : 'Live OpenAPI discovery failed; verify controller documentation availability or use OMADA_API_SPEC=bundled'
        );
    }
}

/** Deliberately exclude exception messages, URLs, headers and response bodies. */
function failure(error: unknown): Pick<SpecAttempt, 'reason' | 'httpStatus'> {
    if (error instanceof SpecError) return { reason: error.reason };
    const value = error && typeof error === 'object' ? (error as { code?: unknown; response?: { status?: unknown } }) : undefined;
    const status = value?.response?.status;
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) return { reason: 'http_error', httpStatus: status };
    const code = typeof value?.code === 'string' ? value.code : '';
    if (['ECONNABORTED', 'ETIMEDOUT'].includes(code)) return { reason: 'timeout' };
    if (/^(?:CERT_|ERR_TLS_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE)/.test(code))
        return { reason: 'tls_error' };
    if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH'].includes(code)) return { reason: 'connection_error' };
    return { reason: 'request_failed' };
}

export function catalogSnapshot(catalog: OperationCatalog): CatalogSnapshot {
    const info = catalog.document.info;
    const version = info && typeof info === 'object' ? (info as { version?: unknown }).version : undefined;
    return {
        source: catalog.source,
        loadedAt: catalog.loadedAt,
        schemaVersion: String(catalog.document.openapi),
        ...(typeof version === 'string' && version.length <= 80 && /^v?\d+(?:\.\d+){0,3}(?:[-+][A-Za-z0-9.-]+)?$/.test(version)
            ? { apiVersion: version }
            : {}),
        documentHash: createHash('sha256').update(JSON.stringify(catalog.document)).digest('hex'),
        operations: catalog.operations.length,
    };
}

function document(value: unknown): ApiDocument {
    if (typeof value === 'string' && /^\s*</.test(value)) throw new SpecError('unexpected_content');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SpecError('invalid_document');
    const result = value as ApiDocument;
    if (
        typeof result.openapi !== 'string' ||
        !/^3\.[01](?:\.|$)/.test(result.openapi) ||
        !result.paths ||
        typeof result.paths !== 'object' ||
        Array.isArray(result.paths)
    ) {
        throw new SpecError('invalid_document');
    }
    if (Buffer.byteLength(JSON.stringify(result)) > MAX_SPEC_BYTES) throw new SpecError('document_too_large');
    return result;
}

export async function loadBundledApiDocument(): Promise<ApiDocument> {
    const data = await readFile(new URL('../../docs/openapi/00-all.json', import.meta.url), 'utf8');
    if (Buffer.byteLength(data) > MAX_SPEC_BYTES) throw new Error('Bundled OpenAPI document exceeds the size limit');
    return document(JSON.parse(data));
}

/** Only the configured controller's documentation paths may be fetched, never schema reference URLs. */
function hasControlCharacters(value: string): boolean {
    return [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}

export function documentationPath(value: unknown): string {
    if (typeof value !== 'string' || !value || /^[a-z][a-z\d+.-]*:|^\/\//i.test(value) || /[?#\\]/.test(value) || hasControlCharacters(value)) {
        throw new Error('Invalid controller documentation path');
    }
    let decoded: string;
    try {
        decoded = decodeURIComponent(value);
    } catch {
        throw new Error('Invalid controller documentation path');
    }
    if (decoded.split('/').some((part) => part === '.' || part === '..') || decoded.includes('\\') || hasControlCharacters(decoded)) {
        throw new Error('Invalid controller documentation path');
    }
    const target = new URL(value, 'https://documentation.invalid/v3/api-docs/');
    if (target.origin !== 'https://documentation.invalid' || !/^\/v3\/api-docs(?:\/|$)/.test(target.pathname)) {
        throw new Error('Invalid controller documentation path');
    }
    return target.pathname;
}

function mergeUnique(target: Record<string, unknown>, values: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(values)) {
        if (Object.hasOwn(target, key) && JSON.stringify(target[key]) !== JSON.stringify(value)) {
            throw new SpecError('group_conflict');
        }
        target[key] = value;
    }
}

// A client timeout does not cancel the controller's expensive OpenAPI generation.
function stopProbing({ reason, httpStatus }: Pick<SpecAttempt, 'reason' | 'httpStatus'>): boolean {
    return (
        reason === 'timeout' ||
        reason === 'connection_error' ||
        reason === 'tls_error' ||
        httpStatus === 408 ||
        httpStatus === 429 ||
        (httpStatus !== undefined && httpStatus >= 500)
    );
}

async function liveDocument(fetcher: SpecFetcher, attempts: SpecAttempt[]): Promise<ApiDocument> {
    const requested = new Set<string>();
    async function read<T>(path: string, stage: SpecAttempt['stage'], validate: (value: unknown) => T, group?: number): Promise<T> {
        try {
            const key = decodeURIComponent(path);
            if (requested.has(key)) throw new SpecError('duplicate_document');
            requested.add(key);
            const value = validate(await fetcher(path));
            attempts.push({ stage, ...(group === undefined ? {} : { group }), status: 'ok' });
            return value;
        } catch (error) {
            attempts.push({ stage, ...(group === undefined ? {} : { group }), status: 'failed', ...failure(error) });
            throw error;
        }
    }
    try {
        return await read('/v3/api-docs/00%20All', 'combined', document);
    } catch (error) {
        if (stopProbing(failure(error))) throw error;
    }
    let config: unknown;
    try {
        config = await read('/v3/api-docs/swagger-config', 'configuration', (value) => {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SpecError('invalid_configuration');
            return value;
        });
    } catch (error) {
        if (stopProbing(failure(error))) throw error;
        config = undefined;
    }
    const urls = config && typeof config === 'object' ? (config as { urls?: unknown }).urls : undefined;
    if (Array.isArray(urls) && urls.length) {
        if (urls.length > MAX_GROUPS) {
            attempts.push({ stage: 'configuration', status: 'failed', reason: 'too_many_groups' });
            throw new SpecError('too_many_groups');
        }
        const groups = urls.map((item) => {
            if (!item || typeof item !== 'object') throw new SpecError('invalid_configuration');
            const group = item as { name?: unknown; url?: unknown };
            try {
                return { name: group.name, path: documentationPath(group.url) };
            } catch {
                attempts.push({ stage: 'configuration', status: 'failed', reason: 'unsafe_documentation_path' });
                throw new SpecError('unsafe_documentation_path');
            }
        });
        const all = groups.find((group) => typeof group.name === 'string' && /\ball\b/i.test(group.name));
        if (all) return await read(all.path, 'group', document, groups.indexOf(all));
        const merged: ApiDocument = { openapi: '3.0.1', info: {}, paths: Object.create(null), components: Object.create(null), tags: [] };
        let hasDialect = false;
        for (const [index, group] of groups.entries()) {
            // All advertised groups must load: a partial catalogue must not masquerade as complete.
            const part = await read(group.path, 'group', document, index);
            if (!hasDialect) {
                hasDialect = true;
                merged.openapi = part.openapi;
                if (part.jsonSchemaDialect !== undefined) merged.jsonSchemaDialect = part.jsonSchemaDialect;
            } else if (part.openapi !== merged.openapi || part.jsonSchemaDialect !== merged.jsonSchemaDialect) {
                attempts.push({ stage: 'group', group: index, status: 'failed', reason: 'group_conflict' });
                throw new SpecError('group_conflict');
            }
            const paths = merged.paths as Record<string, unknown>;
            for (const [path, item] of Object.entries(part.paths as Record<string, unknown>)) {
                if (!item || typeof item !== 'object' || Array.isArray(item)) throw new SpecError('invalid_document');
                if (Object.hasOwn(paths, path)) {
                    const existing = paths[path] as Record<string, unknown>;
                    // Shared parameters must have identical meaning for every merged verb.
                    if (JSON.stringify(existing.parameters) !== JSON.stringify((item as Record<string, unknown>).parameters)) {
                        throw new SpecError('group_conflict');
                    }
                    mergeUnique(existing, item as Record<string, unknown>);
                } else {
                    paths[path] = Object.assign(Object.create(null), item);
                }
            }
            const components = part.components;
            if (components && typeof components === 'object') {
                for (const [key, values] of Object.entries(components)) {
                    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new SpecError('invalid_document');
                    const target = merged.components as Record<string, unknown>;
                    target[key] ??= Object.create(null);
                    mergeUnique(target[key] as Record<string, unknown>, values as Record<string, unknown>);
                }
            }
            if (Array.isArray(part.tags)) (merged.tags as unknown[]).push(...part.tags);
            document(merged);
        }
        return merged;
    }
    return await read('/v3/api-docs', 'default', document);
}

/** Immutable snapshots survive concurrent reads; explicit refresh replaces the cache only after successful loading. */
export class CatalogLoader {
    private cached?: OperationCatalog;
    private pending?: { automatic: boolean; result: Promise<OperationCatalog> };
    private liveFailure?: CatalogLoadError;
    private readonly reports = new WeakMap<OperationCatalog, CatalogDiagnostics>();
    constructor(
        private readonly fetcher: SpecFetcher,
        public readonly mode: SpecMode = 'auto',
        private readonly bundled: () => Promise<ApiDocument> = loadBundledApiDocument,
        private readonly disk?: CatalogCache
    ) {}

    public get(): Promise<OperationCatalog> {
        // Recheck firmware before reusing controller-derived schemas, including for writes.
        if (this.cached && (this.mode !== 'auto' || !this.disk || this.cached.source === 'bundled')) return Promise.resolve(this.cached);
        if (this.pending) return this.pending.result;
        if (this.liveFailure && !this.disk) return Promise.reject(this.liveFailure);
        return this.start(false);
    }

    public refresh(): Promise<OperationCatalog> {
        // An overlapping local lookup cannot satisfy a confirmed live refresh.
        if (this.pending?.automatic) return this.pending.result.then(() => this.refresh());
        return this.pending?.result ?? this.start(true);
    }

    private start(refresh: boolean): Promise<OperationCatalog> {
        const result = this.load(refresh)
            .then((catalog) => {
                this.cached = catalog;
                this.liveFailure = undefined;
                return catalog;
            })
            .finally(() => {
                this.pending = undefined;
            });
        this.pending = { automatic: this.mode === 'auto' && !refresh, result };
        return result;
    }

    public peek(): OperationCatalog | undefined {
        return this.cached;
    }

    public diagnostics(catalog: OperationCatalog): CatalogDiagnostics | undefined {
        const report = this.reports.get(catalog);
        if (!report) return undefined;
        const result = structuredClone(report);
        if (result.retryAt && result.retryAt <= Date.now()) {
            delete result.retryAt;
            delete result.cooldownPersisted;
        }
        return result;
    }

    private async automatic(report: CatalogDiagnostics): Promise<OperationCatalog> {
        const current = this.cached;
        if (this.disk && current) {
            const version = await this.disk.version().catch(() => undefined);
            if (version && version === this.reports.get(current)?.controllerVersion) return current;
            report.cache = version ? 'version_changed' : 'version_unavailable';
        } else {
            const entry = await this.disk?.lookup();
            report.cache = entry?.state ?? 'miss';
            if (entry?.state === 'hit') {
                try {
                    const catalog = new OperationCatalog(document(entry.document), 'cached');
                    report.savedAt = entry.savedAt;
                    report.controllerVersion = entry.version;
                    return catalog;
                } catch {
                    report.cache = 'invalid';
                }
            }
        }
        return new OperationCatalog(document(await this.bundled()), 'bundled');
    }

    private async load(refresh: boolean): Promise<OperationCatalog> {
        const report: CatalogDiagnostics = { mode: this.mode, attemptedAt: Date.now(), completedAt: 0, attempts: [] };
        let catalog: OperationCatalog;
        if (this.mode === 'bundled') {
            catalog = new OperationCatalog(document(await this.bundled()), 'bundled');
        } else if (this.mode === 'auto' && !refresh) {
            catalog = await this.automatic(report);
            if (catalog === this.cached) return catalog;
            const retryAt = await this.disk?.cooldown(report.controllerVersion);
            if (retryAt) report.retryAt = retryAt;
        } else {
            const version = await this.disk?.version().catch((error: unknown) => {
                const reason = failure(error);
                report.attempts.push({ stage: 'metadata', status: 'failed', ...reason });
                if (stopProbing(reason)) throw new CatalogLoadError({ ...report, completedAt: Date.now(), cache: 'version_unavailable' });
                return undefined;
            });
            if (version) report.controllerVersion = version;
            else if (this.disk && this.mode === 'auto') {
                // Without a known build, auto could neither persist nor safely reuse the result.
                throw new CatalogLoadError({ ...report, completedAt: Date.now(), cache: 'version_unavailable' });
            }
            if (
                this.disk &&
                this.cached &&
                this.cached.source !== 'bundled' &&
                (!version || version !== this.reports.get(this.cached)?.controllerVersion)
            )
                this.cached = undefined;
            const retryAt = await this.disk?.cooldown(version);
            if (retryAt) throw new CatalogLoadError({ ...report, completedAt: Date.now(), retryAt });
            try {
                catalog = new OperationCatalog(await liveDocument(this.fetcher, report.attempts), 'live');
            } catch (error) {
                const reason = failure(error);
                if (!report.attempts.some((attempt) => attempt.status === 'failed' && attempt.reason === reason.reason))
                    report.attempts.push({ stage: 'group', status: 'failed', ...reason });
                if (this.disk) {
                    const marker = await this.disk.recordFailure(version);
                    report.retryAt = marker.retryAt;
                    report.cooldownPersisted = marker.persisted;
                }
                report.completedAt = Date.now();
                if (this.cached) {
                    const active = this.reports.get(this.cached);
                    if (active && report.retryAt) {
                        active.retryAt = report.retryAt;
                        active.cooldownPersisted = report.cooldownPersisted;
                    }
                }
                if (this.mode === 'live' || this.cached) {
                    const loadError = new CatalogLoadError(report);
                    if (stopProbing(reason)) this.liveFailure = loadError;
                    throw loadError;
                }
                const missingDocs = report.attempts.length === 3 && report.attempts.every((attempt) => attempt.httpStatus === 404);
                catalog = new OperationCatalog(
                    document(await this.bundled()),
                    'bundled',
                    missingDocs
                        ? 'Controller documentation returned HTTP 404. Set OMADA_API_SPEC=bundled to skip documentation requests on this controller.'
                        : 'Live controller specification unavailable or invalid'
                );
            }
            if (catalog.source === 'live' && this.disk) {
                if (!version) report.cache = 'version_unavailable';
                else if (await this.disk.save(version, catalog.document, catalog.loadedAt)) {
                    report.cache = 'stored';
                    report.savedAt = catalog.loadedAt;
                } else report.cache = 'unavailable';
            }
        }
        report.completedAt = Date.now();
        this.reports.set(catalog, report);
        return catalog;
    }
}
