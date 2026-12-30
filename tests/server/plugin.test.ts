import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('ships a matching read-only local plugin with no bundled credentials', () => {
    const read = (file: string) => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
    const pkg = JSON.parse(read('package.json'));
    const manifest = JSON.parse(read('.cursor-plugin/plugin.json'));
    expect(manifest.version).toBe(pkg.version);
    expect(read(manifest.logo)).toContain('<svg');
    expect(read('skills/omada-diagnostics/SKILL.md')).toContain('getHealthHistory');
    const { command, env } = JSON.parse(read('mcp.json')).mcpServers.omada;
    expect(pkg.bin[command]).toBe('./dist/index.js');
    expect(env).toEqual({
        OMADA_ENV_FILE: '${userHome}/.config/omada-mcp/omada.env',
        MCP_TOOL_PROFILE: 'read-only',
        MCP_CATALOG_MODE: 'compact',
        MCP_SERVER_USE_HTTP: 'false',
    });
});
