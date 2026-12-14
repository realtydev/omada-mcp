import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { networkDiagnosisOptionsSchema } from '../omadaClient/networkDiagnosis.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';
export function registerDiagnoseNetworkTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'diagnoseNetwork',
        {
            description:
                'Check devices, clients, WAN, Wi-Fi, switch ports, VLANs, topology, LLDP, RF planning, controller health, incidents and alerts without active tests. Requires read access across devices, clients, wireless, switching, network and monitoring.',
            inputSchema: networkDiagnosisOptionsSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('diagnoseNetwork', async (args) => toToolResult(await client.diagnoseNetwork(args)))
    );
}
