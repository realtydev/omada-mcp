import { z } from 'zod';

export const buildInfoOutput = z.strictObject({
    packageVersion: z.string(),
    gitCommit: z.string(),
    buildTime: z.string(),
    multiController: z.literal(true).optional(),
    mspCustomerRequired: z.literal(true).optional(),
});

export const mspCustomersOutput = z.strictObject({
    mspId: z.string(),
    defaultCustomerId: z.string().nullable(),
    restricted: z.boolean(),
    customers: z.array(z.strictObject({ customerId: z.string(), customerName: z.string(), isDefault: z.boolean() })),
});

const jsonObject = z.record(z.string(), z.unknown());
export const controllerAuditOutput = z.object({
    page: z.number(),
    totalRows: z.number().optional(),
    events: z.array(jsonObject),
});
export const fleetSummaryOutput = z.object({
    totalSites: z.number(),
    nextSite: z.number().optional(),
    inventory: z.array(jsonObject),
});

const source = {
    source: z.enum(['live', 'cached', 'bundled']),
    loadedAt: z.number(),
    fallbackReason: z.string().optional(),
    discoveryDiagnostics: jsonObject.optional(),
};
const operation = {
    operationId: z.string(),
    method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']),
    path: z.string(),
    deprecated: z.boolean(),
    unsupportedReason: z.string().optional(),
};
export const operationSearchOutput = z.object({
    ...source,
    total: z.number().int().nonnegative(),
    nextOffset: z.number().int().positive().optional(),
    operations: z.array(z.object({ ...operation, summary: z.string().optional(), tags: z.array(z.string()).optional() })),
});
export const operationDescriptionOutput = z.object({
    ...source,
    ...operation,
    summary: z.string(),
    tags: z.array(z.string()),
    description: z.string(),
    parameters: z.array(z.looseObject({ name: z.string(), in: z.string(), required: z.boolean(), schema: jsonObject.optional() })),
    requestBody: z.object({ required: z.boolean(), contentType: z.string(), schema: jsonObject }).optional(),
    responseContentType: z.string().optional(),
    responseSchema: jsonObject.optional(),
    schemaResolution: z.object({ complete: z.boolean(), warnings: z.array(z.string()) }),
});

const summary = {
    name: z.string(),
    description: z.string().optional(),
    annotations: z.looseObject({ readOnlyHint: z.boolean(), destructiveHint: z.boolean() }),
};
export const toolSearchOutput = z.strictObject({
    total: z.number().int().nonnegative(),
    truncated: z.boolean(),
    nextOffset: z.number().int().positive().optional(),
    tools: z.array(z.strictObject(summary)),
});
export const toolDescriptionOutput = z.strictObject({ ...summary, inputSchema: jsonObject, outputSchema: jsonObject.optional() });
export const serverCapabilitiesOutput = z.strictObject({
    version: z.string(),
    catalogMode: z.literal('compact'),
    enabledTools: z.number().int().nonnegative(),
    writesEnabled: z.boolean(),
    mutationDefault: z.literal('preview'),
});
