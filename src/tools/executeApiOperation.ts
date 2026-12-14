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
        dryRun: z.boolean().optional().describe('Preview writes by default. False applies permitted changes.'),
    })
    .strict();

export function registerExecuteApiOperationTool(server: McpServer, client: OmadaClient, options: DiscoveryPolicy = {}): void {
    const readOnly = options.readOnly === true;
    server.registerTool(
        'executeApiOperation',
        {
            description:
                'Inspect the operation schema first, then run a validated JSON or file transfer request. ' +
                (readOnly
                    ? 'This server permits GET operations only.'
                    : 'Prefer dedicated tools. Check verification. Secrets and automatic remote provisioning stay unverified. For deleteVpnV2, resolve one supported target and detach users and clients first.'),
            inputSchema: executeApiOperationSchema,
            annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, ...(readOnly ? { idempotentHint: true } : {}) },
        },
        wrapToolHandler('executeApiOperation', async (args) => toToolResult(await client.executeApiOperation(args, { ...options, readOnly })))
    );
}
