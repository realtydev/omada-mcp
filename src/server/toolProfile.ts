import type { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AnySchema, ZodRawShapeCompat } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import { normalizeObjectSchema } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { ToolProfile } from '../config.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { MISSING_MSP_CUSTOMER, type MspCustomerScope } from '../omadaClient/mspCustomers.js';
import { toolDefinition } from '../tools/definitions.js';
import { redactForLogs } from '../utils/redact.js';
import { type ToolExtra, toToolResult } from './common.js';
import type { ToolCatalog } from './toolCatalog.js';
import { ToolAccessPolicy } from './toolPolicy.js';

/** Apply exposure policy only while registering tools; the returned MCP server remains untouched. */
export function toolRegistrationServer(
    server: McpServer,
    profile: ToolProfile,
    policy = new ToolAccessPolicy(profile),
    catalog?: ToolCatalog,
    customerScope?: MspCustomerScope,
    client?: OmadaClient
): McpServer {
    return new Proxy(server, {
        get(target, property) {
            if (property === 'registerTool') {
                return <OutputArgs extends ZodRawShapeCompat | AnySchema, InputArgs extends undefined | ZodRawShapeCompat | AnySchema = undefined>(
                    name: string,
                    config: {
                        title?: string;
                        description?: string;
                        inputSchema?: InputArgs;
                        outputSchema?: OutputArgs;
                        annotations?: ToolAnnotations;
                        _meta?: Record<string, unknown>;
                    },
                    handler: ToolCallback<InputArgs>
                ) => {
                    const metadata = toolDefinition(name);
                    const destructive = config.annotations?.destructiveHint === true;
                    if (metadata?.access === 'read' && destructive) throw new Error(`Conflicting tool access: ${name}`);
                    if (metadata?.access === 'mixed' && destructive !== policy.permitsWrites)
                        throw new Error(`Conflicting mixed tool access: ${name}`);
                    const mutating = metadata?.access === 'mixed' ? policy.permitsWrites : metadata?.access === 'write' || destructive;
                    // Preserve fail-closed handling for ad hoc registrations outside the typed catalog.
                    if (policy.readOnly && (mutating || (!metadata && !/^(get|list|search|diagnose)[A-Z]/.test(name)))) return undefined;
                    if (!policy.allowsTool(name, mutating)) return undefined;
                    // All repository tools use Zod 4 objects or raw shapes; preserve object refinements.
                    const original =
                        config.inputSchema instanceof z.ZodObject ? config.inputSchema : z.object((config.inputSchema ?? {}) as z.ZodRawShape);
                    const write = mutating && name !== 'executeApiOperation';
                    const nativePreview = Object.hasOwn(original.shape, 'dryRun');
                    const discoveryExecution = name === 'executeApiOperation';
                    const customerScoped = customerScope !== undefined && metadata?.customerScoped !== false;
                    const customerId = z
                        .string({ error: MISSING_MSP_CUSTOMER })
                        .trim()
                        .min(1)
                        .max(128)
                        .describe(discoveryExecution ? 'MSP customer ID or name. Omit for MSP-wide operations.' : 'MSP customer ID or exact name.');
                    const scoped = customerScoped
                        ? original.safeExtend({
                              customerId: discoveryExecution || customerScope.defaultCustomerId ? customerId.optional() : customerId,
                          })
                        : original;
                    const siteLookup = metadata?.access === 'read' && Object.hasOwn(original.shape, 'siteId') && name !== 'getControllerCapabilities';
                    const inputSchema = write
                        ? scoped.safeExtend({ dryRun: z.boolean().default(true).describe('Preview. Set false to apply.') }).strict()
                        : scoped;
                    const definition = {
                        ...config,
                        inputSchema,
                        annotations: { ...config.annotations, readOnlyHint: !mutating, destructiveHint: mutating },
                    };
                    const invoke = async (args: Record<string, unknown>, extra: ToolExtra) => {
                        policy.assertTool(name, args, mutating);
                        if (name === 'genericApiCall') {
                            const request = args as { method: string; path: string; version?: string; queryParams?: Record<string, unknown> };
                            policy.assertGeneric(request.method, request.path, request.version ?? 'v1', request.queryParams);
                        }
                        const mutation = write && (name !== 'genericApiCall' || args.method !== 'GET');
                        if (mutation && !nativePreview && args.dryRun !== false) {
                            return toToolResult({
                                dryRun: true,
                                written: false,
                                verified: false,
                                tool: name,
                                arguments: redactForLogs(args),
                                warning:
                                    'Schema-only preview. No controller request or preflight was performed; controller acceptance and device support are unverified.',
                            });
                        }
                        const forwarded = { ...args };
                        if (write && !nativePreview) delete forwarded.dryRun;
                        const invokeHandler = async () => {
                            const named = typeof args.siteId === 'string' && args.siteId.startsWith('name:');
                            if (named) {
                                if (!siteLookup || !policy.allowsTool('listSites') || !client?.readSite)
                                    throw new Error('This operation requires an explicit site ID.');
                                const siteName = String(args.siteId).slice(5).trim();
                                if (!siteName || siteName.length > 128) throw new Error('Provide an exact site name.');
                                forwarded.siteId = await client.readSite(siteName);
                            } else if (siteLookup && !args.siteId && !customerScoped && policy.allowsTool('listSites') && client?.readSite) {
                                forwarded.siteId = await client.readSite();
                            }
                            return await Reflect.apply(handler, undefined, [forwarded, extra]);
                        };
                        if (!customerScoped || discoveryExecution) return await invokeHandler();
                        delete forwarded.customerId;
                        return await customerScope.run(
                            typeof args.customerId === 'string' ? args.customerId : undefined,
                            invokeHandler,
                            Object.hasOwn(original.shape, 'siteId') && !args.siteId,
                            siteLookup && policy.allowsTool('listSites')
                        );
                    };
                    if (catalog) {
                        catalog.set(name, {
                            ...definition,
                            outputSchema: config.outputSchema ? normalizeObjectSchema(config.outputSchema) : undefined,
                            handler: invoke,
                        });
                        return undefined;
                    }
                    return target.registerTool(name, definition, invoke);
                };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}
