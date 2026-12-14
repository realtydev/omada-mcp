import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { securityDiagnosticOptionsSchema } from '../omadaClient/securityDiagnostics.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

export function registerDiagnoseSecurityTool(server: McpServer, client: OmadaClient): void {
    server.registerTool(
        'diagnoseSecurity',
        {
            description:
                'Check saved rogue AP and WIDS snapshots plus unarchived threats (epoch seconds, default and maximum 24h). Reads the first page per source without scanning. Empty results cannot establish safety.',
            inputSchema: securityDiagnosticOptionsSchema,
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        },
        wrapToolHandler('diagnoseSecurity', async (args) => toToolResult(await client.diagnoseSecurity(args)))
    );
}
