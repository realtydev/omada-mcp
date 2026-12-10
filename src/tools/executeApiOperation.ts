import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { DiscoveryPolicy } from '../omadaClient/discovery.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { toToolResult, wrapToolHandler } from '../server/common.js';

const executeApiOperationSchema = z
    .object({
        operationId: z.string().trim().min(1).max(256).describe('An operationId returned by searchApiOperations'),
        params: z
            .record(z.string(), z.unknown())
            .optional()
            .describe('Documented path and query parameters; controller ID is supplied automatically'),
        body: z.unknown().optional().describe('JSON body or non-file multipart fields matching describeApiOperation'),
        files: z
            .record(z.string(), z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(8)]))
            .optional()
            .describe('Multipart file fields mapped to filenames inside the configured transfer directory'),
        downloadFile: z
            .string()
            .min(1)
            .max(200)
            .optional()
            .describe('Save a GET file response to a new filename inside the configured transfer directory; never overwrites'),
        dryRun: z
            .boolean()
            .optional()
            .describe('Writes default to a validated preview. Set false explicitly to send a write; read-only mode blocks writes.'),
    })
    .strict();

export function registerExecuteApiOperationTool(server: McpServer, client: OmadaClient, options: DiscoveryPolicy = {}): void {
    const readOnly = options.readOnly === true;
    server.registerTool(
        'executeApiOperation',
        {
            description:
                'Validate and execute a discovered JSON or file-transfer Open API operation using the existing controller authentication and TLS checks. ' +
                'Inspect its schema first. Writes default to dry-run previews. Managed LAN DNS, mDNS, dynamic DNS, one-to-one NAT, SSID/WLAN lifecycle, policy routes, PoE schedules, v1 WireGuard, v2 site-to-site and WireGuard/OpenVPN client-to-site VPNs and controller-side backups include bounded verification; secrets and automatic remote-site provisioning remain unverified. Shared deleteVpnV2 requires an unambiguous supported VPN target and removal of attached users/clients. Other discovered writes remain unverified. ' +
                (readOnly ? 'This server permits GET operations only.' : 'Prefer a dedicated tool when it provides previews or verification.'),
            inputSchema: executeApiOperationSchema,
            annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, ...(readOnly ? { idempotentHint: true } : {}) },
        },
        wrapToolHandler('executeApiOperation', async (args) => toToolResult(await client.executeApiOperation(args, { ...options, readOnly })))
    );
}
