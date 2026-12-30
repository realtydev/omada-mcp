// A single ephemeral controller. Never import env.ts, load saved credentials or reuse a running container.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { Agent } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import axios from 'axios';
import { loadConfigFromEnv } from '../src/config.ts';
import { OmadaClient } from '../src/omadaClient/index.ts';
import { createServer } from '../src/server/common.ts';
import { initLogger } from '../src/utils/logger.ts';

initLogger('silent');
const version = '6.4.0.53';
const baseURL = 'https://127.0.0.1:18043';
const name = 'omada-test-' + randomUUID();
process.env.NO_PROXY = '127.0.0.1';
process.env.no_proxy = '127.0.0.1';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const secret = () => 'X!8a' + randomBytes(10).toString('hex');
const http = axios.create({ baseURL, proxy: false, maxRedirects: 0, httpsAgent: new Agent({ rejectUnauthorized: false }), timeout: 45000 });
http.defaults.headers.common['Omada-Request-Source'] = 'web-local';
const cookies = new Map();

async function controller(path, data) {
    const response = await http.request({ url: path, method: data ? 'POST' : 'GET', data });
    for (const header of response.headers['set-cookie'] ?? []) {
        const pair = header.split(';')[0];
        cookies.set(pair.split('=')[0], pair);
    }
    http.defaults.headers.common.Cookie = [...cookies.values()].join('; ');
    if (response.data.errorCode !== 0) throw new Error('Controller rejected ' + path + ' (' + response.data.errorCode + ')');
    return response.data.result;
}

async function seed(info) {
    assert.equal(info.controllerVer, version);
    assert.equal(info.configured, false);
    assert(!info.registeredRoot);
    const admin = { username: 'testoperator', password: secret() };
    await controller('/api/v2/anon/cloud/status', { enable: false });
    await controller('/api/v2/anon/local/register', admin);
    const login = await controller('/api/v2/login', admin);
    http.defaults.headers.common['Csrf-Token'] = login.token;
    const { siteId } = await controller('/api/v2/anon/cmd/wizardConfigForLocal', {
        orgName: 'Test Lab',
        language: 1,
        region: 'United States',
        timeZone: 'UTC',
        expImprove: false,
        username: 'labdevice',
        password: secret(),
        networkConfig: { devices: [], enable: true, ssidBand: 7, name: 'Lab', ssidName: 'Lab Wireless', ssidPassword: secret() },
    });
    const prefix = '/' + info.omadacId + '/api/v2';
    assert.equal((await controller(prefix + '/cloud/status')).enable, false);
    const { apiKey } = await controller(prefix + '/open-api/applications', {
        name: 'lab',
        mode: 2,
        permission: { sitePrivilege: 0 },
        apiKeyPermission: 1,
        expireTime: null,
        description: 'Local smoke test',
    });
    return loadConfigFromEnv({
        OMADA_BASE_URL: baseURL,
        OMADA_SITE_ID: siteId,
        OMADA_OMADAC_ID: info.omadacId,
        OMADA_AUTH_MODE: 'api-key',
        OMADA_OPENAPI_API_KEY: apiKey,
        OMADA_STRICT_SSL: 'false',
        OMADA_API_SPEC: 'bundled',
    });
}

async function exercise(config) {
    const server = createServer(new OmadaClient(config));
    const client = new Client({ name: 'controller-smoke', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    async function call(name, args = {}) {
        const result = await client.callTool({ name, arguments: args });
        if (result.isError) {
            const text = result.content[0]?.text ?? '';
            throw new Error(
                name +
                    ' failed ' +
                    (
                        text.match(
                            /HTTP \d{3}|errorCode: -?\d+|Invalid request parameters|No report card data returned|Controller did not return an incident page|Select one site|Select a unique report tab/gi
                        ) ?? []
                    ).join(', ')
            );
        }
        return JSON.parse(result.content[0].text);
    }
    try {
        await Promise.all([server.connect(a), client.connect(b)]);
        const site = (await call('listSites')).find((s) => s.siteId === config.siteId);
        assert(site?.name);
        assert.equal((await call('listDevices', { siteId: 'name:' + site.name })).length, 0);
        assert.equal((await call('getFleetSummary')).inventory[0].devices, 0);
        const [group] = await call('getWlanGroupList');
        const read = () => call('getSsidList', { wlanId: group.id ?? group.wlanId });
        const lookup = async () => (await read()).find((s) => s.name === 'Lab Wireless' || s.ssid === 'Lab Wireless');
        const ssid = await lookup();
        assert(ssid, 'Missing seeded SSID');
        assert.equal((await call('setSsidEnable', { ssidId: ssid.id ?? ssid.ssidId, enable: false })).dryRun, true);
        assert.deepEqual(await lookup(), ssid, 'Preview changed the SSID');
        assert.equal((await call('listDevices')).length, 0);
        assert(Array.isArray((await call('getHealthHistory', { hours: 48 })).scores));
        assert(Array.isArray((await call('listIncidents')).incidents));
        const { tabs } = await call('getNetworkReport');
        assert(Array.isArray(tabs));
        const tab = tabs.find((t) => t.cards.includes('overviewSummary'));
        assert(tab?.cards.includes('overviewSummary'), 'Missing report tab');
        const result = await call('getNetworkReport', { tab: tab.tabId ?? tab.name });
        assert(result.cards.overviewSummary, 'Missing overview card. Available keys: ' + Object.keys(result.cards).join(', '));
        assert(JSON.stringify(await call('searchApiOperations', { query: 'getAllTabs' })).includes('getAllTabs'));
        console.log('Controller integration passed', version, { tabs: tabs.length, readCards: Boolean(tab) });
    } finally {
        await client.close();
        await server.close();
    }
}

async function run() {
    let interrupted = false;
    const interrupt = () => {
        interrupted = true;
    };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    docker('network', 'create', '--subnet', '192.0.2.0/28', name);
    try {
        const container = spawn(
            'docker',
            [
                'run',
                '--rm',
                '--name',
                name,
                '--network',
                name,
                '--publish',
                '127.0.0.1:18043:8043',
                '--ulimit',
                'nofile=4096:8192',
                'mbentley/omada-controller:' + version,
            ],
            { stdio: ['ignore', 'ignore', 'inherit'] }
        );
        const limit = Date.now() + 300000;
        while (Date.now() < limit) {
            if (interrupted) throw new Error('Controller test interrupted.');
            if (container.exitCode !== null || container.signalCode) throw new Error('Test container exited before setup');
            await delay(2000);
            let info;
            try {
                if (docker('inspect', '--format', '{{.State.Running}}', name) !== 'true') continue;
                info = await controller('/api/info');
            } catch {
                continue;
            }
            return await exercise(await seed(info));
        }
        throw new Error('Timed out waiting for the test controller');
    } finally {
        try {
            if (docker('ps', '-aq', '--filter', 'name=^/' + name + '$')) docker('rm', '--force', '--volumes', name);
        } finally {
            docker('network', 'rm', name);
        }
    }
}
await run().catch((error) => {
    console.error(axios.isAxiosError(error) ? 'Controller setup failed: ' + (error.code ?? error.response?.status) : error.message);
    process.exitCode = 1;
});
