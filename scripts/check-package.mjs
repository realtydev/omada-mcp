// Exercise the shipped archive and both executable links without contacting a controller.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { atomicJson, installStdio, probe, statePath, writeLauncher } from '../dist/runtime/core.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await mkdtemp(join(tmpdir(), 'omada-package-'));
const execute = promisify(execFile);
const env = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ''}` };
try {
    const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const packed = await execute('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', temporary], { cwd: root, env });
    const [manifest] = JSON.parse(packed.stdout);
    const contents = new Set(manifest.files.map((file) => file.path));
    for (const path of ['docs/monitoring.md', 'docs/tool-reference.md', 'docs/wan-guard.md', '.nvmrc', 'SECURITY.md', 'CONTRIBUTING.md']) {
        assert.ok(contents.has(path), `Missing ${path} from the archive`);
    }
    const expectedTools = (await readdir(join(root, 'src/tools'), { recursive: true }))
        .filter((path) => path.endsWith('.ts'))
        .map((path) => 'dist/tools/' + path.replaceAll('\\', '/').replace(/\.ts$/, '.js'))
        .sort();
    const packedTools = manifest.files
        .map((file) => file.path)
        .filter((path) => path.startsWith('dist/tools/') && path.endsWith('.js'))
        .sort();
    assert.deepEqual(packedTools, expectedTools, 'Missing or stale tool modules in the archive. Rebuild from a clean dist directory.');
    const archive = join(temporary, manifest.filename);
    const home = join(temporary, 'runtime');
    const selection = await installStdio(home, metadata.version, archive);
    // Start the installed binary with the quick-start files as shipped, without a managed launcher.
    const examples = join(dirname(selection.entry), '..', 'examples');
    const template = join(examples, 'omada.env.example');
    const sample = JSON.parse(await readFile(join(examples, 'mcp.json'), 'utf8')).mcpServers.omada;
    const docker = JSON.parse(await readFile(join(examples, 'mcp.docker.json'), 'utf8')).mcpServers.omada;
    assert.equal(docker.command, 'docker');
    assert.deepEqual(docker.args.slice(0, -1), [
        'run',
        '--rm',
        '-i',
        '--mount',
        `type=bind,src=${sample.env.OMADA_ENV_FILE},dst=/run/omada.env,readonly`,
        '-e',
        'OMADA_ENV_FILE=/run/omada.env',
    ]);
    assert.equal(docker.args.at(-1), `ghcr.io/realtydev/omada-mcp:${metadata.version}`);
    assert.equal(sample.command, 'omada-mcp');
    const quickStart = new Client({ name: 'quick-start-check', version: '1' });
    const sampleTransport = new StdioClientTransport({
        command: join(home, 'versions', metadata.version, 'node_modules/.bin', sample.command),
        cwd: temporary,
        env: { PATH: env.PATH, ...sample.env, OMADA_ENV_FILE: template },
        stderr: 'pipe',
    });
    sampleTransport.stderr.on('data', () => undefined);
    try {
        await quickStart.connect(sampleTransport, { timeout: 8000 });
        const { tools } = await quickStart.listTools();
        assert.ok(tools.some((tool) => tool.name === 'listSites'));
        assert.ok(tools.some((tool) => tool.name === 'listDevices'));
        assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint === true));
        const build = await quickStart.callTool({ name: 'getServerInfo', arguments: {} });
        assert.equal(build.structuredContent.packageVersion, metadata.version);
    } finally {
        await quickStart.close();
    }
    const credentials = join(temporary, 'test.env');
    await writeFile(
        credentials,
        'OMADA_BASE_URL=https://controller.example.com\nOMADA_OMADAC_ID=test-controller\nOMADA_CLIENT_ID=test-client\nOMADA_CLIENT_SECRET=test-secret\nMCP_SERVER_USE_HTTP=true\nOMADA_API_SPEC=bundled\n',
        { mode: 0o600 }
    );
    const state = { mode: 'stdio', current: selection, envFile: credentials };
    const info = await probe(state);
    assert.equal(info.packageVersion, metadata.version);
    await assert.rejects(probe(state, { ...selection, gitCommit: '0'.repeat(40) }), /Cannot verify/);
    await atomicJson(statePath(home, 'stdio'), state);
    const launcher = await writeLauncher(home);
    const { configureClient } = await import(pathToFileURL(join(dirname(selection.entry), 'runtime/clients.js')).href);
    for (const name of ['cursor', 'claude-desktop']) {
        const configPath = join(temporary, `${name}.json`);
        const original = '{\n  "mcpServers": {"other": {"command": "other"}}\n}\n';
        await writeFile(configPath, original, { mode: 0o600 });
        const configured = await configureClient(home, state, name, { configPath });
        assert.equal(configured.changed, true);
        assert.equal(configured.refresh.status, 'action-required');
        assert.equal(await readFile(configured.backupPath, 'utf8'), original);
        const entries = JSON.parse(await readFile(configPath, 'utf8')).mcpServers;
        assert.equal(entries.other.command, 'other');
        assert.equal(entries.omada.command, process.execPath);
        assert.deepEqual(entries.omada.args, [launcher]);
        assert.equal(entries.omada.env, undefined);
        assert.equal((await configureClient(home, state, name, { configPath })).changed, false);
    }
    // A hostile cwd dotenv must not turn the stdio launcher into an HTTP server.
    await writeFile(join(home, '.env.local'), 'MCP_SERVER_USE_HTTP=true\nOMADA_CLIENT_SECRET=wrong\n');
    const client = new Client({ name: 'package-check', version: '1.0.0' });
    const transport = new StdioClientTransport({ command: process.execPath, args: [launcher], cwd: home, stderr: 'pipe' });
    transport.stderr.on('data', () => undefined);
    try {
        await client.connect(transport, { timeout: 8000 });
        const listing = await client.listTools();
        assert.ok(listing.tools.find((tool) => tool.name === 'getServerInfo')?.outputSchema);
        const response = await client.callTool({ name: 'getServerInfo', arguments: {} });
        assert.notEqual(response.isError, true);
        assert.deepEqual(response.structuredContent, JSON.parse(response.content[0].text));
        assert.equal(response.structuredContent.packageVersion, metadata.version);
        const discovery = await client.callTool({ name: 'searchApiOperations', arguments: { query: 'clients', limit: 2 } });
        assert.notEqual(discovery.isError, true);
        const catalogue = JSON.parse(discovery.content[0].text);
        assert.equal(catalogue.source, 'bundled');
        assert.ok(catalogue.operations.length > 0);
        assert.ok(catalogue.operations.length <= 2);
    } finally {
        await client.close();
    }
    for (const bin of ['omada-mcp', 'omada-runtime']) {
        const path = join(home, 'versions', metadata.version, 'node_modules/.bin', bin);
        assert.ok((await readFile(path, 'utf8')).startsWith('#!/usr/bin/env node'));
    }
    const help = await execute(join(home, 'versions', metadata.version, 'node_modules/.bin/omada-runtime'), ['--help'], { env });
    assert.match(help.stdout, /setup stdio/);
    const cli = join(home, 'versions', metadata.version, 'node_modules/.bin/omada-runtime');
    const html = join(temporary, 'studio.html');
    const invalid = join(temporary, 'invalid.env');
    const report = join(temporary, 'support.json');
    await writeFile(invalid, 'OMADA_CLIENT_SECRET=private-test-value\n', { mode: 0o600 });
    await execute(cli, ['support', '--env-file', invalid, '--out', report], { env });
    assert.doesNotMatch(await readFile(report, 'utf8'), /private-test-value/);
    await assert.rejects(execute(cli, ['support', '--env-file', invalid, '--out', report], { env }), /EEXIST/);
    await assert.rejects(execute(cli, ['wizard', '--env-file', invalid, '--check-only'], { env }), /Controller check failed/);
    const offline = await execute(cli, ['demo', '--html', html], { env });
    assert.equal(JSON.parse(offline.stdout).demo, true);
    assert.match(await readFile(html, 'utf8'), /Busiest Wi-Fi channels/);
    const demo = new Client({ name: 'demo-package-check', version: '1' });
    try {
        await demo.connect(new StdioClientTransport({ command: cli, args: ['demo', '--stdio', '--fleet'], stderr: 'pipe' }));
        assert.equal((await demo.listPrompts()).prompts.length, 7);
        const view = await demo.readResource({ uri: 'ui://omada/network.html' });
        assert.match(view.contents[0].text, /ui\/initialize/);
        const result = await demo.callTool({ name: 'getNetworkDashboard', arguments: { controller: 'Home' } });
        assert.equal(result.structuredContent.findings[0].code, 'weak-signal');
        const comparison = await demo.callTool({ name: 'compareControllers', arguments: {} });
        assert.equal(JSON.parse(comparison.content[0].text).controllers[0].controller, 'Warehouse');
    } finally {
        await demo.close();
    }
    const dockerHelp = await execute(join(home, 'versions', metadata.version, 'node_modules/.bin/omada-runtime'), ['setup', 'docker', '--help'], {
        env,
    });
    assert.match(dockerHelp.stdout, /--compose-file/);
    const direct = new Client({ name: 'bin-check', version: '1.0.0' });
    const directTransport = new StdioClientTransport({
        command: join(home, 'versions', metadata.version, 'node_modules/.bin/omada-mcp'),
        cwd: temporary,
        env: {
            PATH: env.PATH,
            OMADA_ENV_FILE: credentials,
            MCP_SERVER_USE_HTTP: 'false',
            MCP_TOOL_PROFILE: 'read-only',
            MCP_CATALOG_MODE: 'compact',
        },
        stderr: 'pipe',
    });
    directTransport.stderr.on('data', () => undefined);
    try {
        await direct.connect(directTransport, { timeout: 8000 });
        assert.match(direct.getInstructions(), /read-only/);
        const { tools } = await direct.listTools();
        assert.deepEqual(
            tools.map((tool) => tool.name),
            ['searchTools', 'describeTool', 'getServerCapabilities', 'callTool']
        );
        assert.ok(tools.every((tool) => tool.annotations.readOnlyHint === true && tool.annotations.destructiveHint === false));
        const invoke = (name, args = {}) => direct.callTool({ name: 'callTool', arguments: { name, arguments: args } });
        const build = await invoke('getServerInfo');
        assert.equal(build.structuredContent.packageVersion, metadata.version);
        assert.equal(build.structuredContent.gitCommit, info.gitCommit);
        const hidden = await direct.callTool({ name: 'searchTools', arguments: { query: 'rebootDevice' } });
        assert.equal(hidden.structuredContent.total, 0);
        assert.equal((await invoke('rebootDevice', { deviceMac: 'AA-BB-CC-DD-EE-FF', dryRun: false })).isError, true);
        const page = await invoke('searchApiOperations', { limit: 2, detail: 'concise' });
        assert.equal(page.structuredContent.source, 'bundled');
        assert.equal(page.structuredContent.nextOffset, 2);
        assert.equal(page.structuredContent.operations.length, 2);
        assert.ok(page.structuredContent.operations.every((op) => op.method === 'GET' && !('tags' in op)));
        const description = await invoke('describeApiOperation', { operationId: page.structuredContent.operations[0].operationId });
        assert.equal(description.structuredContent.method, 'GET');
        assert.deepEqual(description.structuredContent, JSON.parse(description.content[0].text));
    } finally {
        await direct.close();
    }
    process.stdout.write(`Verified ${manifest.filename} ${manifest.integrity}\n`);
    process.stdout.write(
        `Package archive, executable bins, client setup, standard and compact read-only discovery, getServerInfo and stable stdio launcher passed (${info.packageVersion}/${info.gitCommit}).\n`
    );
} finally {
    await rm(temporary, { recursive: true, force: true });
}
