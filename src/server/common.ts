import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { CallToolResult, ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { EnvironmentConfig } from '../config.js';
import { PACKAGE_VERSION } from '../generated/buildInfo.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { mspCustomerScopeOf } from '../omadaClient/mspCustomers.js';
import { registerDashboardView } from '../tools/getNetworkDashboard.js';
import { registerAllTools } from '../tools/index.js';
import { logger } from '../utils/logger.js';
import { redactForLogs } from '../utils/redact.js';
import { redactToolOutput } from '../utils/toolSecrets.js';
import { type Member, type MemberOptions, mergeControllers } from './fleet.js';
import { enableHistory } from './history.js';
import { enableReadOptions, limitReport } from './readOptions.js';
import { registerCompactTools, type ToolCatalog } from './toolCatalog.js';
import { ToolAccessPolicy } from './toolPolicy.js';
import { toolRegistrationServer } from './toolProfile.js';
import { registerWorkflows } from './workflows.js';

export const siteInputSchema = z.object({
    siteId: z.string().min(1).optional(),
});

export const clientIdSchema = siteInputSchema.extend({
    clientId: z.string().min(1, 'clientId (MAC or client identifier) is required'),
});

export const deviceIdSchema = siteInputSchema.extend({
    deviceId: z.string().min(1, 'deviceId (MAC or device identifier) is required'),
});

export const customRequestSchema = z.object({
    method: z.string().default('GET'),
    url: z.string().min(1, 'A controller API path is required'),
    params: z.record(z.string(), z.unknown()).optional(),
    data: z.unknown().optional(),
    siteId: z.string().min(1).optional(),
});

export const stackIdSchema = siteInputSchema.extend({
    stackId: z.string().min(1, 'stackId is required'),
});

export function toToolResult(value: unknown): CallToolResult {
    return textResult(redactToolOutput(value));
}

function textResult(value: unknown): CallToolResult {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);

    return {
        content: text ? [{ type: 'text' as const, text }] : [],
    };
}

// Keep the existing JSON text for clients that do not consume structuredContent.
// Advertised output schemas are validated by the SDK or the compact dispatcher.
export function structuredResult(value: unknown): CallToolResult {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object for structured tool output.');
    const safe = redactToolOutput(value) as Record<string, unknown>;
    return { ...textResult(safe), structuredContent: safe };
}

export function safeSerialize(value: unknown): string {
    try {
        return JSON.stringify(redactForLogs(value));
    } catch {
        return '[unserializable]';
    }
}

function summarizeSuccess(method: string, result: unknown): Record<string, unknown> | undefined {
    if (!result || typeof result !== 'object') {
        return undefined;
    }

    const payload = result as Record<string, unknown>;

    switch (method) {
        case 'initialize': {
            const protocolVersion = payload['protocolVersion'];
            return typeof protocolVersion === 'string' ? { protocolVersion } : undefined;
        }
        case 'tools/list': {
            const tools = Array.isArray(payload['tools']) ? payload['tools'] : undefined;
            return tools ? { toolCount: tools.length } : undefined;
        }
        case 'tools/call': {
            const name = payload['name'];
            if (typeof name === 'string') {
                return { tool: name };
            }
            break;
        }
        default:
            break;
    }

    return undefined;
}

export type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

export function wrapToolHandler<Args>(
    name: string,
    handler: (args: Args, extra: ToolExtra) => Promise<CallToolResult>
): (args: Args, extra: ToolExtra) => Promise<CallToolResult> {
    return async (args: Args, extra: ToolExtra): Promise<CallToolResult> => {
        const sessionId = extra.sessionId ?? 'unknown-session';
        logger.info('Tool invoked', { tool: name, sessionId, args: safeSerialize(args) });

        try {
            const result = await handler(args, extra);
            logger.info('Tool completed', { tool: name, sessionId });
            return result;
        } catch (error) {
            logger.error('Tool failed', {
                tool: name,
                sessionId,
                error: error instanceof Error ? error.message : String(error),
            });
            throw error;
        }
    };
}

function setupServerLogging(server: McpServer): void {
    const protocol = server.server;
    type RequestSchema = Parameters<typeof protocol.setRequestHandler>[0];
    type RequestCallback = Parameters<typeof protocol.setRequestHandler>[1];

    const originalSetRequestHandler = protocol.setRequestHandler.bind(protocol);
    protocol.setRequestHandler = function patchedSetRequestHandler(schema: RequestSchema, handler: RequestCallback) {
        const method = (schema as { shape: { method: { value: string } } }).shape.method.value;
        const wrapped: RequestCallback = async (request, extra) => {
            const sessionId = extra.sessionId ?? 'unknown-session';
            const logFields: Record<string, unknown> = { method, sessionId };
            if ('params' in request) {
                logFields.params = safeSerialize((request as { params: unknown }).params);
            }
            logger.info('MCP request received', logFields);

            try {
                const result = await handler(request, extra);
                const summary = summarizeSuccess(method, result);
                logger.info('MCP request handled', summary ? { method, sessionId, ...summary } : { method, sessionId });
                return result;
            } catch (error) {
                logger.error('MCP request failed', {
                    method,
                    sessionId,
                    error: error instanceof Error ? error.message : String(error),
                });
                throw error;
            }
        };

        return originalSetRequestHandler(schema, wrapped);
    };

    server.server.oninitialized = () => {
        interface ServerWithCapabilities {
            getCapabilities?: () => unknown;
        }
        const capabilities = (server.server as unknown as ServerWithCapabilities).getCapabilities?.();
        if (capabilities) {
            logger.info('Server initialization completed', { capabilities });
        } else {
            logger.info('Server initialization completed');
        }
    };

    server.server.onclose = () => {
        logger.warn('Server connection closed');
    };

    // biome-ignore lint/suspicious/noExplicitAny: MCP SDK doesn't provide types for error handler
    server.server.onerror = (error: any) => {
        logger.error('Server error', { error });
    };

    // biome-ignore lint/suspicious/noExplicitAny: MCP SDK doesn't provide types for request handler
    // biome-ignore lint/suspicious/useAwait: Handler signature requires async even without await
    server.server.fallbackRequestHandler = async (request: any, extra: any) => {
        const sessionId = extra.sessionId ?? 'unknown-session';
        logger.warn('Unhandled request received', {
            method: request.method,
            sessionId,
            params: safeSerialize(request.params),
        });
        throw new Error(`Unhandled request: ${request.method}`);
    };

    // biome-ignore lint/suspicious/noExplicitAny: MCP SDK doesn't provide types for notification handler
    // biome-ignore lint/suspicious/useAwait: Handler signature requires async even without await
    server.server.fallbackNotificationHandler = async (notification: any) => {
        logger.warn('Unhandled notification received', {
            method: notification.method,
            params: safeSerialize(notification.params),
        });
    };
}

function controllerCatalog(server: McpServer, client: OmadaClient, options: MemberOptions, access: ToolAccessPolicy) {
    const profile = access.readOnly ? 'read-only' : 'full';
    const catalog: ToolCatalog = new Map();
    const customerScope = mspCustomerScopeOf(client);
    registerAllTools(toolRegistrationServer(server, profile, access, catalog, customerScope, client), client, profile, access);
    if (options.availableTools) for (const name of catalog.keys()) if (!options.availableTools.has(name)) catalog.delete(name);
    enableReadOptions(catalog, options.responseMaxBytes);
    enableHistory(catalog, client, access, options);
    for (const name of [
        'getNetworkDashboard',
        'getChangeHistory',
        'listChangeHistory',
        'getFleetSummary',
        'getNetworkReport',
        'getFirmwareOverview',
        'listControllerAudit',
    ])
        limitReport(catalog, name, options.responseMaxBytes);
    return catalog;
}

export function createServer(
    client: OmadaClient,
    options: MemberOptions & Pick<EnvironmentConfig, 'catalogMode'> & { controllers?: Member[] } = {}
): McpServer {
    const compact = options.catalogMode === 'compact';
    const customerScope = mspCustomerScopeOf(client);
    const host = new ToolAccessPolicy(options.toolProfile, options.toolCategories);
    const effective = (api: OmadaClient, settings: MemberOptions) => {
        const policyClient: { getToolAccessPolicy?: () => ToolAccessPolicy } = api;
        const configured = policyClient.getToolAccessPolicy?.() ?? new ToolAccessPolicy(settings.toolProfile, settings.toolCategories);
        return configured.intersect(host);
    };
    const access = effective(client, options);
    const members = options.controllers;
    const instructions = [
        options.availableTools && 'Demo session. Only fictional controller state is available.',
        'Prefer dedicated diagnostics. For site reads with system access, use siteId like name:Office. Use IDs for writes.',
        'For large reads, select sections with include and row or report keys with fields. If maxBytes truncates results, lower maxResults and page with offset.',
        compact && 'Find enabled tools with searchTools, inspect arguments with describeTool, then use callTool with the exact tool name.',
        'For API operations use searchApiOperations, describeApiOperation, then executeApiOperation. An operation ID is not a tool name or proof of hardware support.',
        members &&
            'Use listControllers first. Always specify controller for a site or device call. Check available controller names in each tool schema.',
        (members ? members.some((m) => effective(m.client, m.options).permitsWrites) : access.permitsWrites)
            ? 'Preview changes first. Only send dryRun:false with explicit approval. Distinguish previews and unverified writes from verified changes.'
            : 'This session is read-only. API discovery permits GET only.',
        customerScope &&
            (customerScope.defaultCustomerId
                ? 'Use customerId to override the default MSP customer.'
                : 'Supply customerId for customer-scoped calls.'),
        customerScope && access.allowsTool('listMspCustomers') && 'Use listMspCustomers to resolve permitted customers.',
    ]
        .filter(Boolean)
        .join(' ');
    const server = new McpServer({ name: 'omada-mcp', version: PACKAGE_VERSION }, { instructions });
    setupServerLogging(server);
    const catalog = members
        ? mergeControllers(
              members.map((m) => {
                  const budget = Math.min(m.options.responseMaxBytes ?? Infinity, options.responseMaxBytes ?? Infinity);
                  return {
                      ...m,
                      catalog: controllerCatalog(
                          server,
                          m.client,
                          { ...m.options, controllerAlias: m.name, responseMaxBytes: Number.isFinite(budget) ? budget : undefined },
                          effective(m.client, m.options)
                      ),
                  };
              })
          )
        : controllerCatalog(server, client, options, access);
    if (members) limitReport(catalog, 'compareControllers', options.responseMaxBytes);
    if (catalog.has('getNetworkDashboard')) registerDashboardView(server);
    registerWorkflows(server, catalog, compact);
    if (compact) registerCompactTools(server, catalog);
    else for (const [name, { handler, ...config }] of catalog) server.registerTool(name, config, handler);

    return server;
}

export { setupServerLogging };
