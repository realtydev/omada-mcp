import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parse } from 'dotenv';
import { loadConfigFromEnv } from '../config.js';
import { PACKAGE_VERSION } from '../generated/buildInfo.js';
import { loadCaCertificates } from '../omadaClient/httpOptions.js';
import { createConfiguredOmadaClient, mspCustomerScopeOf } from '../omadaClient/mspCustomers.js';
import { initLogger } from '../utils/logger.js';
import { CLIENTS, type ManagedClient } from './clients.js';
import { readEnv } from './core.js';

type Ask = (label: string, hidden?: boolean) => Promise<string>;
function terminal() {
    if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Open an interactive terminal or use wizard --check-only --env-file PATH.');
    let hidden = false;
    const output = new Writable({
        write(chunk, _enc, done) {
            if (!hidden) process.stderr.write(chunk);
            done();
        },
    });
    const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
    const ask: Ask = async (label, secret = false) => {
        process.stderr.write(label + ' ');
        hidden = secret;
        try {
            return await rl.question('');
        } finally {
            if (hidden) process.stderr.write('\n');
            hidden = false;
        }
    };
    return { ask, close: () => rl.close() };
}
export async function collectCredentials(ask: Ask) {
    const mode = (await ask('Authentication [oauth/web/api-key, default oauth]')).trim() || 'oauth';
    if (mode !== 'oauth' && mode !== 'web' && mode !== 'api-key') throw new Error('Choose oauth, web or api-key.');
    const env: Record<string, string> = {
        OMADA_AUTH_MODE: mode,
        OMADA_BASE_URL: (await ask('Controller HTTPS URL')).trim(),
        OMADA_OMADAC_ID: (await ask('Omada controller ID')).trim(),
    };
    if (mode === 'api-key') {
        env.OMADA_OPENAPI_API_KEY = await ask('Open API key (hidden)', true);
    } else if (mode === 'oauth') {
        env.OMADA_CLIENT_ID = (await ask('Client ID')).trim();
        env.OMADA_CLIENT_SECRET = await ask('Client secret (hidden)', true);
    } else {
        env.OMADA_WEB_USERNAME = (await ask('Web username')).trim();
        env.OMADA_WEB_PASSWORD = await ask('Web password (hidden)', true);
    }
    const ca = (await ask('Private CA certificate path [optional]')).trim();
    if (ca) env.OMADA_CA_FILE = resolve(ca);
    const site = (await ask('Site ID [optional for a single site]')).trim();
    if (site) env.OMADA_SITE_ID = site;
    env.MCP_TOOL_PROFILE = (await ask('Profile [read-only recommended, or full for approved changes]')).trim() || 'read-only';
    if (!['read-only', 'full'].includes(env.MCP_TOOL_PROFILE)) throw new Error('Choose read-only or full.');
    return env;
}
export function serializeCredentials(env: Record<string, string>) {
    const body =
        Object.entries(env)
            .map(([key, value]) => {
                const quote = ["'", '"', '`'].find((q) => !value.includes(q));
                if (!quote || /[\r\n\0]/.test(value)) throw new Error('Supply this credential in an existing --env-file.');
                return key + '=' + quote + value + quote;
            })
            .join('\n') + '\n';
    const parsed = parse(body);
    if (Object.entries(env).some(([k, v]) => parsed[k] !== v)) throw new Error('Credential quoting failed. Use an existing --env-file.');
    return body;
}

// Build the shareable object from fixed enums and counts only. Never serialize a controller error, config or tool result.
export async function inspectSetup(env: Record<string, string>, diagnose = false, factory = createConfiguredOmadaClient) {
    const base = { packageVersion: PACKAGE_VERSION, node: process.versions.node, platform: process.platform };
    if (env.OMADA_CONTROLLERS_FILE) return { ...base, status: 'Check each controller env file separately.' };
    let config;
    try {
        config = loadConfigFromEnv(env);
        const url = new URL(config.baseUrl);
        if (!config.strictSsl || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error();
        if (config.caFile) {
            if (!isAbsolute(config.caFile)) throw new Error();
            loadCaCertificates(config.caFile);
        }
    } catch {
        return { ...base, status: 'Check required credentials, HTTPS, strict TLS and the absolute CA path.' };
    }
    const settings = {
        ...base,
        authentication: config.authMode,
        customCa: Boolean(config.caFile),
        profile: config.toolProfile,
        scoped: Boolean(config.toolCategories),
        catalogMode: config.catalogMode,
        recommendedProfile: 'read-only',
    };
    try {
        const client = factory({ ...config, toolProfile: 'read-only' });
        const scope = mspCustomerScopeOf(client);
        if (scope && !scope.defaultCustomerId) {
            const { customers } = await scope.listCustomers();
            return { ...settings, status: 'connected', customers: customers.length, diagnosis: 'Select an MSP customer in the MCP client.' };
        }
        const sites = await client.listSites();
        const capabilities = await client.getControllerCapabilities().catch(() => undefined);
        const info = {
            ...settings,
            status: 'connected',
            sites: sites.length,
            controller: capabilities?.controller.status ?? 'unavailable',
            mode: capabilities?.controller.status === 'ok' ? capabilities.controller.mode : 'unknown',
            catalog: capabilities?.catalog.status === 'ok' ? capabilities.catalog.source : 'unavailable',
            documentedOperations: capabilities?.catalog.status === 'ok' ? capabilities.catalog.operations.total : undefined,
        };
        const siteId = config.siteId ?? (sites.length === 1 ? sites[0].siteId : undefined);
        if (config.siteId && !sites.some((s) => s.siteId === config.siteId)) return { ...info, status: 'Check OMADA_SITE_ID and site permissions.' };
        if (!diagnose) return info;
        if (!siteId) return { ...info, diagnosis: 'Select a site with OMADA_SITE_ID or in the MCP client.' };
        const report = await client.diagnoseNetwork({ siteId }).catch(() => undefined);
        if (!report) return { ...info, diagnosis: 'Unavailable. Check diagnostic read permissions.' };
        return {
            ...info,
            diagnosis: report.collectionComplete ? 'complete' : 'partial',
            findings: report.observations.length,
            devices: report.summary.managedDevices,
            clients: report.summary.clients,
        };
    } catch {
        return { ...settings, status: 'Connection failed. Check TLS trust, credentials, endpoint and site-list access.' };
    }
}

export async function support(file: string, out: string) {
    initLogger('silent', 'plain', true);
    const report = await inspectSetup(await readEnv(file));
    await writeFile(resolve(out), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    process.stdout.write('Saved the local support report. Review it before sharing.\n');
}
export interface WizardOptions {
    home: string;
    envFile?: string;
    package?: string;
    client?: ManagedClient[];
    checkOnly?: boolean;
}
export async function wizard(options: WizardOptions, install: (values: WizardOptions) => Promise<void>) {
    initLogger('silent', 'plain', true);
    const io = options.checkOnly && options.envFile ? undefined : terminal();
    try {
        const file = options.envFile ?? (await io!.ask('Existing env file [Enter to create one]')).trim();
        const env = file ? await readEnv(file) : await collectCredentials(io!.ask);
        const report = await inspectSetup(env, true);
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
        if (report.status !== 'connected') throw new Error('Controller check failed. No setup changes made.');
        if (options.checkOnly) return;
        const selected =
            options.client ??
            (await io!.ask('Clients to configure [codex, cursor, claude-desktop or Enter for none]')).split(/[, ]+/).filter(Boolean);
        if (!selected.every((value) => CLIENTS.includes(value as ManagedClient))) throw new Error('Choose codex, cursor or claude-desktop.');
        if ((await io!.ask('Install this stdio version with the displayed profile and selected clients? [y/N]')).trim().toLowerCase() !== 'y') return;
        const envFile = file ? resolve(file) : join(resolve(options.home), 'controller.env');
        if (!file) {
            await mkdir(resolve(options.home), { recursive: true, mode: 0o700 });
            await writeFile(envFile, serializeCredentials(env), { mode: 0o600, flag: 'wx' });
        }
        await install({ ...options, envFile, client: selected as ManagedClient[] });
    } finally {
        io?.close();
    }
}
