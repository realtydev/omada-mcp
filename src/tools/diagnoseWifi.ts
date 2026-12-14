import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { wifiAuditOptionsSchema } from '../omadaClient/wifiAudit.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerDiagnoseWifiTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'diagnoseWifi',
        {
            description:
                'Audit Wi-Fi with dashboard data, AP radios and saved RF results. No scans. Reuse snapshot as baseline to compare radio configuration only.',
            inputSchema: wifiAuditOptionsSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('diagnoseWifi', async (options) => toToolResult(await client.diagnoseWifi(options)))
    );
}
