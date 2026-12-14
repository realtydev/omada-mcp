import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { OmadaClient } from '../omadaClient/index.js';
import { networkChangeReceiptSchema } from '../omadaClient/networkChange.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerRollbackNetworkChangeTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'rollbackNetworkChange',
        {
            description:
                'Restore a verified LAN DNS, mDNS, rate-limit, DHCP, AP radio or secret-free SSID change. Pass the original rollbackReceipt unchanged. Requires authorization and rejects drift. Verifies after one write.',
            inputSchema: z.object({ receipt: networkChangeReceiptSchema, dryRun: z.boolean().optional().default(true) }).strict(),
            annotations: { destructiveHint: true },
        },
        wrapToolHandler('rollbackNetworkChange', async ({ receipt, dryRun }) => toToolResult(await client.rollbackNetworkChange(receipt, dryRun)))
    );
}
