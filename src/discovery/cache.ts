import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { ApiDocument } from './catalog.js';

export const COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024 + 4096;

function hash(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function privateEntry(stat: Awaited<ReturnType<typeof lstat>>): boolean {
    return process.platform === 'win32' || (stat.uid === process.getuid?.() && (Number(stat.mode) & 0o077) === 0);
}

interface FailureMarker {
    retryAt: number;
    version?: string;
}

export type CacheState = 'miss' | 'hit' | 'invalid' | 'version_changed' | 'version_unavailable' | 'stored' | 'unavailable';
type Lookup = { state: 'hit'; document: unknown; savedAt: number; version: string } | { state: Exclude<CacheState, 'hit'> };

/** One private, replaceable snapshot per controller. Never store credentials or raw controller identifiers. */
export class CatalogCache {
    private readonly key: string;
    private readonly directory: string;
    private memoryFailure?: FailureMarker;

    constructor(
        identity: readonly unknown[],
        public readonly version: () => Promise<string | undefined>,
        root = process.env.XDG_CACHE_HOME
    ) {
        this.key = hash(identity);
        this.directory = join(root && isAbsolute(root) ? root : join(homedir(), '.cache'), 'omada-mcp');
    }

    private path(kind: 'catalog' | 'failure'): string {
        return join(this.directory, this.key + '.' + kind + '.json');
    }

    private async checkDirectory(): Promise<void> {
        const stats = await lstat(this.directory);
        if (!stats.isDirectory() || !privateEntry(stats)) throw new Error('Unsafe cache directory');
    }

    private async read(kind: 'catalog' | 'failure'): Promise<Record<string, unknown> | undefined> {
        try {
            await this.checkDirectory();
            const path = this.path(kind);
            const stats = await lstat(path);
            if (!stats.isFile() || !privateEntry(stats)) throw new Error('Unsafe cache file');
            const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                const current = await file.stat();
                if (!current.isFile() || !privateEntry(current) || current.size > (kind === 'catalog' ? MAX_ENTRY_BYTES : 1024))
                    throw new Error('Invalid cache file');
                const entry = JSON.parse(await file.readFile('utf8'));
                if (entry?.key !== this.key) throw new Error('Unexpected controller');
                return entry;
            } finally {
                await file.close();
            }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
        }
    }

    private async write(kind: 'catalog' | 'failure', data: object): Promise<boolean> {
        const path = this.path(kind);
        const temporary = path + '.' + randomUUID() + '.tmp';
        try {
            await mkdir(this.directory, { recursive: true, mode: 0o700 });
            await this.checkDirectory();
            await writeFile(temporary, JSON.stringify({ key: this.key, ...data }), { mode: 0o600, flag: 'wx' });
            await rename(temporary, path);
            return true;
        } catch {
            await rm(temporary, { force: true }).catch(() => undefined);
            return false;
        }
    }

    public async lookup(): Promise<Lookup> {
        try {
            const entry = await this.read('catalog');
            if (!entry) return { state: 'miss' };
            const { savedAt, document, digest } = entry;
            if (
                typeof savedAt !== 'number' ||
                !Number.isSafeInteger(savedAt) ||
                savedAt <= 0 ||
                savedAt > Date.now() ||
                digest !== hash([this.key, entry.version, savedAt, document])
            )
                return { state: 'invalid' };
            const version = await this.version().catch(() => undefined);
            if (!version) return { state: 'version_unavailable' };
            if (entry.version !== version) return { state: 'version_changed' };
            return { state: 'hit', document, savedAt, version };
        } catch {
            return { state: 'invalid' };
        }
    }

    public async save(version: string, document: ApiDocument, savedAt: number): Promise<boolean> {
        return await this.write('catalog', { version, savedAt, document, digest: hash([this.key, version, savedAt, document]) });
    }

    public async recordFailure(version?: string): Promise<FailureMarker & { persisted: boolean }> {
        const marker = { version, retryAt: Date.now() + COOLDOWN_MS };
        this.memoryFailure = marker;
        return { ...marker, persisted: await this.write('failure', marker) };
    }

    public async cooldown(version?: string): Promise<number | undefined> {
        const marker = this.memoryFailure ?? (await this.read('failure').catch(() => undefined));
        if (
            !marker ||
            typeof marker.retryAt !== 'number' ||
            !Number.isSafeInteger(marker.retryAt) ||
            marker.retryAt <= Date.now() ||
            marker.retryAt > Date.now() + COOLDOWN_MS
        )
            return undefined;
        if (version && marker.version && marker.version !== version) return undefined;
        return marker.retryAt;
    }
}
