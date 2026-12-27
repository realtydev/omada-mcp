import { createHash } from 'node:crypto';
import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import _addFormats, { type FormatsPlugin } from 'ajv-formats';

import type { RequestHandler } from '../omadaClient/request.js';
import { categoryForPath, type ToolAccessPolicy } from '../server/toolPolicy.js';
import type { DnsChangeReceipt } from '../utils/dns-change-schema.js';
import { explainGatewayAclListError } from '../utils/gateway-acl-error.js';
import { redactForLogs } from '../utils/redact.js';
import { backupReadSchema, backupSites, executeBackup, isManagedBackup } from './backup.js';
import type { ApiOperation, ApiParameter, OperationCatalog } from './catalog.js';
import { clientToSiteRequestSchema } from './clientToSiteVpn.js';
import { DDNS_PATH, DDNS_UPDATE_URL_PATH } from './edgeResources.js';
import { executeLanDnsWrite, isLanDnsWrite, LAN_DNS_PATH, type LanDnsWriteResult } from './lanDns.js';
import { executeManagedWrite, isManagedResourceWrite, managedResource, validateManagedInput } from './managedResources.js';
import {
    executeMdnsWrite,
    isMdnsWrite,
    MDNS_NETWORKS_PATH,
    MDNS_PATH,
    MDNS_PROFILES_PATH,
    validateMdnsInput,
    validateMdnsReferences,
} from './mdns.js';
import { validateWriteRequirements } from './requirements.js';
import { siteToSiteRequestSchema } from './siteToSiteVpn.js';
import { prepareTransfer } from './transfer.js';

type Schema = Record<string, unknown>;
type QueryValue = string | number | boolean | Array<string | number | boolean>;

export interface ExecuteApiOperationOptions {
    operationId: string;
    params?: Record<string, unknown>;
    body?: unknown;
    dryRun?: boolean;
    files?: Record<string, string | string[]>;
    downloadFile?: string;
}

export interface DiscoveryExecutionContext {
    omadacId: string;
    mspId?: string;
    transferDirectory?: string;
    maxTransferBytes?: number;
    siteId?: string;
    readOnly: boolean;
    accessPolicy?: ToolAccessPolicy;
    resolveTarget?: (operation: ApiOperation) => Promise<DiscoveryTarget>;
    /** Managed workflows compare and preserve original values; their reads are never returned to the client. */
    internalRead?: boolean;
}

export type DiscoveryTarget = Pick<Partial<DiscoveryExecutionContext>, 'omadacId' | 'siteId'> & { customerId?: string };

export interface DiscoveredExecutionResult {
    operationId: string;
    source: OperationCatalog['source'];
    loadedAt: number;
    dryRun: boolean;
    written: boolean | 'unknown';
    verified: boolean;
    request: { method: string; path: string; query: Record<string, QueryValue>; body?: unknown };
    result?: unknown;
    warning?: string;
    transfer?: unknown;
    verification?: LanDnsWriteResult['verification'];
    notVerifiedFields?: string[];
    rollbackReceipt?: DnsChangeReceipt;
    rollbackUnavailable?: string;
}

type InputValidator = (input: unknown) => { valid: boolean; errorMessage?: string };
const validators = new WeakMap<OperationCatalog, Map<string, InputValidator>>();
const addFormats = _addFormats as unknown as FormatsPlugin;
const DIALECTS_31 = new Set(['https://json-schema.org/draft/2020-12/schema', 'https://spec.openapis.org/oas/3.1/dialect/base']);
const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
const controllerParameters = new Set(['omadacId', 'mspId']);
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_REQUEST_BYTES = 1024 * 1024;

function object(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Reject non-JSON values and special object keys before validation or serialization. */
function assertJson(value: unknown, seen = new Set<unknown>(), depth = 0, budget = { nodes: 0 }): void {
    if (++budget.nodes > 20_000 || depth > 40) throw new Error('Operation input is too large or deeply nested.');
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
    if (typeof value === 'number' && Number.isFinite(value)) return;
    if (typeof value !== 'object' || seen.has(value)) throw new Error('Operation input must contain finite JSON values without cycles.');
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
        throw new Error('Operation input must contain plain JSON objects.');
    }
    seen.add(value);
    for (const [key, child] of Object.entries(value)) {
        if (forbiddenKeys.has(key)) throw new Error(`Operation input contains an unsupported property: ${key}.`);
        assertJson(child, seen, depth + 1, budget);
    }
    seen.delete(value);
}

function referencedSchema(document: Record<string, unknown>, reference: string): Schema {
    if (!reference.startsWith('#/components/schemas/') || reference.length > 2048)
        throw new Error('Only local OpenAPI component schema references are supported for execution.');
    let value: unknown = document;
    for (const segment of reference.slice(2).split('/')) {
        if (/~(?![01])/.test(segment)) throw new Error('Operation schema reference contains an invalid JSON pointer escape.');
        const key = segment.replace(/~1/g, '/').replace(/~0/g, '~');
        if (!object(value) || !Object.hasOwn(value, key)) throw new Error('Operation schema reference cannot be resolved.');
        value = value[key];
    }
    if (/^3\.1(?:\.|$)/.test(String(document.openapi)) && typeof value === 'boolean') return value ? {} : { not: {} };
    if (!object(value)) throw new Error('Operation schema reference cannot be resolved.');
    return value;
}

function referenceName(reference: string): string {
    return `ref_${createHash('sha256').update(reference).digest('hex')}`;
}

function resolve(schema: Schema, document: Record<string, unknown>, seen = new Set<string>()): Schema {
    if (typeof schema.$ref !== 'string') return schema;
    if (seen.has(schema.$ref)) throw new Error('Circular schema cannot describe this parameter.');
    seen.add(schema.$ref);
    return resolve(referencedSchema(document, schema.$ref), document, seen);
}

function compileOperationPattern(pattern: string, flags: string): RegExp {
    try {
        return new RegExp(pattern, flags);
    } catch (error) {
        if (!flags.includes('u')) throw error;
        // Hex escapes keep vendor punctuation literal inside and outside character classes.
        const normalized = pattern.replace(/\\(.)/gs, (sequence, character: string) => {
            if (character < ' ' || character > '~' || /[a-z0-9]/i.test(character) || '^$\\.*+?()[]{}|/'.includes(character)) return sequence;
            return `\\x${character.charCodeAt(0).toString(16)}`;
        });
        if (normalized === pattern) throw error;
        return new RegExp(normalized, flags);
    }
}

const operationRegExp = Object.assign(compileOperationPattern, { code: `(${compileOperationPattern.toString()})` });

/** Keep local references intact and include only their reachable components. No remote resolution. */
function validationSchema(operation: ApiOperation, catalog: OperationCatalog): Schema {
    const components: Record<string, Schema> = Object.create(null);
    const processing = new Set<string>();
    let nodes = 0;
    const dialect31 = /^3\.1(?:\.|$)/.test(String(catalog.document.openapi));
    const multipart = operation.requestBody?.contentType.split(';')[0].trim().toLowerCase() === 'multipart/form-data';
    const count = (depth: number): void => {
        if (++nodes > 100_000 || depth > 100) throw new Error('Operation schema exceeds validation limits.');
    };
    // Examples, defaults, enum/const values and vendor annotations are JSON data, not schemas.
    const copyData = (value: unknown, depth: number): unknown => {
        count(depth);
        if (Array.isArray(value)) return value.map((entry) => copyData(entry, depth + 1));
        if (!object(value)) return value;
        // Literal instance values retain ordinary JSON object identity for const/enum comparison.
        const result: Schema = {};
        for (const [key, child] of Object.entries(value)) {
            Object.defineProperty(result, key, { value: copyData(child, depth + 1), enumerable: true, writable: true, configurable: true });
        }
        return result;
    };
    const schemaMaps = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies']);
    const schemaValues = new Set([
        'additionalProperties',
        'additionalItems',
        'unevaluatedProperties',
        'unevaluatedItems',
        'items',
        'contains',
        'propertyNames',
        'not',
        'if',
        'then',
        'else',
        'contentSchema',
    ]);
    const schemaArrays = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
    const copy = (value: unknown, depth = 0): unknown => {
        count(depth);
        if (typeof value === 'boolean') return value;
        if (!object(value)) throw new Error('Operation schema must be an object or boolean.');
        if (
            Object.hasOwn(value, '$id') ||
            (!dialect31 && Object.hasOwn(value, '$schema')) ||
            Object.hasOwn(value, '$vocabulary') ||
            Object.hasOwn(value, '$dynamicRef') ||
            Object.hasOwn(value, '$recursiveRef')
        ) {
            throw new Error('Operation uses an unsupported JSON Schema dialect or reference keyword.');
        }
        if (dialect31 && value.$schema !== undefined && !DIALECTS_31.has(String(value.$schema))) throw new Error('Unsupported JSON Schema dialect.');
        if (
            !dialect31 &&
            ['prefixItems', 'unevaluatedProperties', 'unevaluatedItems', 'dependentSchemas', 'dependentRequired'].some((key) =>
                Object.hasOwn(value, key)
            )
        ) {
            throw new Error('Operation uses JSON Schema keywords requiring OpenAPI 3.1.');
        }
        if (value.format === 'binary' && !multipart) throw new Error('Binary request fields require a supported multipart transfer.');
        if (Object.hasOwn(value, '$ref')) {
            if (typeof value.$ref !== 'string') throw new Error('Schema references must be strings.');
            const reference = value.$ref;
            const target = referencedSchema(catalog.document, reference);
            const name = referenceName(reference);
            if (!Object.hasOwn(components, name) && !processing.has(name)) {
                processing.add(name);
                components[name] = copy(target, depth + 1) as Schema;
                processing.delete(name);
            }
        }
        const result: Schema = Object.create(null);
        for (const [key, child] of Object.entries(value)) {
            if ((dialect31 && (key === '$schema' || key === 'nullable')) || (multipart && key === 'format' && child === 'binary')) continue;
            if (schemaMaps.has(key)) {
                if (!object(child)) throw new Error(`Schema keyword ${key} must be an object of schemas.`);
                const map: Schema = Object.create(null);
                for (const [name, entry] of Object.entries(child)) {
                    map[name] = key === 'dependencies' && Array.isArray(entry) ? copyData(entry, depth + 1) : copy(entry, depth + 1);
                }
                result[key] = map;
            } else if (schemaArrays.has(key) || (key === 'items' && Array.isArray(child))) {
                if (!Array.isArray(child)) throw new Error(`Schema keyword ${key} must be an array of schemas.`);
                result[key] = child.map((entry) => copy(entry, depth + 1));
            } else if (schemaValues.has(key)) result[key] = copy(child, depth + 1);
            else result[key] = copyData(child, depth + 1);
        }
        // This vendor Java-octal ASCII pattern has the same meaning with JSON Schema Unicode escapes.
        if (result.pattern === '^[\\041-\\0176]$|^[\\041-\\0176][\\040-\\0176]{0,126}[\\041-\\0176]$') {
            result.pattern = '^[\\x21-\\x7e]$|^[\\x21-\\x7e][\\x20-\\x7e]{0,126}[\\x21-\\x7e]$';
        }
        // The exact legacy class treats '-' literally; curated mDNS checks additionally enforce valid VLAN ranges.
        if (isMdnsWrite(operation) && result.pattern === '^[\\d|\\d-\\d]+(,[\\d|\\d-\\d]+)*$') {
            result.pattern = '^[0-9|\\-]+(,[0-9|\\-]+)*$';
        }
        // OC200 reads/writes confirm these exact vendor item lengths incorrectly repeat the array counts.
        if (isLanDnsWrite(operation) && object(result.properties) && result.properties.lanNetworkIds && result.properties.domain) {
            for (const [field, count, length] of [
                ['aliases', 7, 253],
                ['ipv6Addresses', 32, 45],
                ['dnsServers', 2, 45],
            ] as const) {
                const array = result.properties[field];
                if (
                    object(array) &&
                    array.type === 'array' &&
                    array.maxItems === count &&
                    object(array.items) &&
                    array.items.type === 'string' &&
                    array.items.maxLength === count &&
                    array.items.minLength === 0
                )
                    array.items.maxLength = length;
            }
        }
        if (typeof value.$ref === 'string') result.$ref = `#/components/schemas/${referenceName(value.$ref)}`;
        for (const bound of ['Minimum', 'Maximum']) {
            const exclusive = `exclusive${bound}`;
            if (!dialect31 && typeof result[exclusive] === 'boolean') {
                if (result[exclusive] === true) {
                    const ordinary = bound.toLowerCase();
                    if (typeof result[ordinary] !== 'number') throw new Error('Invalid exclusive bound in operation schema.');
                    result[exclusive] = result[ordinary];
                    delete result[ordinary];
                } else delete result[exclusive];
            }
        }
        return clientToSiteRequestSchema(operation, siteToSiteRequestSchema(operation, result));
    };
    const properties: Schema = Object.create(null);
    const required: string[] = [];
    for (const parameter of operation.parameters) {
        if (parameter.in !== 'query' && parameter.in !== 'path') continue;
        if (Object.hasOwn(properties, parameter.name)) throw new Error('Operation has ambiguous parameter names across locations.');
        properties[parameter.name] = copy(parameter.schema ?? { type: 'string' });
        if (parameter.required || parameter.in === 'path') required.push(parameter.name);
    }
    const rootProperties: Schema = { params: { type: 'object', properties, required, additionalProperties: false } };
    const rootRequired = ['params'];
    if (operation.requestBody) {
        rootProperties.body = copy(operation.requestBody.schema);
        if (operation.requestBody.required) rootRequired.push('body');
    }
    return {
        type: 'object',
        properties: rootProperties,
        required: rootRequired,
        additionalProperties: false,
        components: { schemas: components },
    };
}

function validate(operation: ApiOperation, catalog: OperationCatalog, input: Record<string, unknown>): void {
    let byOperation = validators.get(catalog);
    if (!byOperation) {
        byOperation = new Map();
        validators.set(catalog, byOperation);
    }
    let validator = byOperation.get(operation.operationId);
    if (!validator) {
        try {
            const schema = validationSchema(operation, catalog);
            const dialect31 = /^3\.1(?:\.|$)/.test(String(catalog.document.openapi));
            const Validator = dialect31 ? Ajv2020 : Ajv;
            const ajv = new Validator({
                strict: false,
                allErrors: true,
                validateFormats: true,
                validateSchema: dialect31,
                code: { regExp: operationRegExp },
            });
            addFormats(ajv);
            const compiled = ajv.compile(schema);
            validator = (value) => ({ valid: compiled(value) === true, errorMessage: ajv.errorsText(compiled.errors) });
        } catch (error) {
            throw new Error(`Operation cannot be validated safely: ${error instanceof Error ? error.message : 'invalid schema'}`);
        }
        byOperation.set(operation.operationId, validator);
    }
    // Validation models JSON wire values, not JavaScript prototype identity.
    const outcome = validator(JSON.parse(JSON.stringify(input)));
    if (!outcome.valid) throw new Error(`Invalid operation input: ${outcome.errorMessage ?? 'schema validation failed'}`);
}

function hasControl(value: string): boolean {
    return Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}

function safeSegment(value: unknown): string {
    if ((typeof value !== 'string' && typeof value !== 'number') || value === '' || value === '.' || value === '..') {
        throw new Error('Path parameters must be non-empty strings or numbers, not traversal segments.');
    }
    const text = String(value);
    if (/[%/\\?#]/.test(text) || hasControl(text)) throw new Error('Path parameters must not contain URL separators, escapes or control characters.');
    return encodeURIComponent(text);
}

function defaultPageSize(parameter: ApiParameter, catalog: OperationCatalog): number {
    const schema = resolve(parameter.schema ?? {}, catalog.document);
    const maximum = typeof schema.maximum === 'number' ? Math.floor(schema.maximum) : 100;
    const minimum = typeof schema.minimum === 'number' ? Math.ceil(schema.minimum) : 1;
    if (Array.isArray(schema.enum)) {
        const allowed = schema.enum.filter(
            (value): value is number => Number.isInteger(value) && value >= minimum && value <= Math.min(100, maximum)
        );
        if (!allowed.length) throw new Error('Operation has no safely bounded default page size; supply pageSize explicitly.');
        return Math.max(...allowed);
    }
    const value = Math.min(100, maximum);
    if (value < minimum || value < 1) throw new Error('Operation has no safely bounded default page size; supply pageSize explicitly.');
    return value;
}

function primitive(value: unknown): value is string | number | boolean {
    return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

function queryParameters(operation: ApiOperation, params: Record<string, unknown>, catalog: OperationCatalog): Record<string, QueryValue> {
    const query: Record<string, QueryValue> = Object.create(null);
    const put = (key: string, value: QueryValue) => {
        if (forbiddenKeys.has(key) || hasControl(key)) throw new Error('Unsupported query parameter name.');
        if (Object.hasOwn(query, key)) throw new Error(`Query parameter serialization collides at ${key}.`);
        query[key] = value;
    };
    const flatten = (value: unknown, schema: Schema, prefix: string, deepObject: boolean) => {
        if (primitive(value)) return put(prefix, value);
        if (Array.isArray(value) && value.every(primitive)) return put(prefix, value);
        if (!object(value)) throw new Error(`Cannot serialize query parameter ${prefix || '(object)'} without losing its value.`);
        const resolved = resolve(schema, catalog.document);
        const properties = object(resolved.properties) ? resolved.properties : {};
        for (const [key, child] of Object.entries(value)) {
            if (!Object.hasOwn(properties, key) || !object(properties[key])) throw new Error(`Query object contains an undocumented field: ${key}.`);
            const name = prefix ? (deepObject ? `${prefix}[${key}]` : `${prefix}.${key}`) : key;
            flatten(child, properties[key], name, deepObject);
        }
    };
    for (const parameter of operation.parameters) {
        if (parameter.in !== 'query' || !Object.hasOwn(params, parameter.name)) continue;
        const value = params[parameter.name];
        const schema = resolve(parameter.schema ?? {}, catalog.document);
        const style = parameter.style ?? 'form';
        if (object(value)) {
            if (style !== 'form' && style !== 'deepObject') throw new Error(`Unsupported object query serialization for ${parameter.name}.`);
            if (style === 'form' && parameter.explode === false) throw new Error(`Non-exploded query objects are not supported: ${parameter.name}.`);
            flatten(value, schema, style === 'deepObject' ? parameter.name : '', style === 'deepObject');
        } else if (Array.isArray(value)) {
            if (!value.every(primitive)) throw new Error(`Query arrays must contain scalar values: ${parameter.name}.`);
            if (!['form', 'spaceDelimited', 'pipeDelimited'].includes(style))
                throw new Error(`Unsupported array query serialization for ${parameter.name}.`);
            if (style !== 'form' || parameter.explode === false)
                put(parameter.name, value.join(style === 'spaceDelimited' ? ' ' : style === 'pipeDelimited' ? '|' : ','));
            else put(parameter.name, value);
        } else if (primitive(value)) {
            if (style !== 'form') throw new Error(`Unsupported scalar query serialization for ${parameter.name}.`);
            put(parameter.name, value);
        } else throw new Error(`Cannot serialize query parameter ${parameter.name} without losing its value.`);
    }
    return query;
}

function rejectUnknownBodyFields(schema: Schema, body: unknown, catalog: OperationCatalog): void {
    if (!object(body)) return;
    // In 3.1 a reference and its siblings are conjunctive schemas; AJV enforces their published composition.
    if (/^3\.1(?:\.|$)/.test(String(catalog.document.openapi)) && typeof schema.$ref === 'string' && Object.keys(schema).length > 1) return;
    const resolved = resolve(schema, catalog.document);
    // Explicit maps and composed schemas keep their published JSON Schema rules.
    if (resolved.additionalProperties !== undefined || resolved.allOf || resolved.anyOf || resolved.oneOf || !object(resolved.properties)) return;
    const unknown = Object.keys(body).find((key) => !Object.hasOwn(resolved.properties as object, key));
    if (unknown) throw new Error(`Request body contains an undocumented field: ${unknown}.`);
}

function preferredWriteTool(operation: ApiOperation, body: unknown): string | undefined {
    if (operation.method === 'GET') return undefined;
    if (/\/sites\/\{[^}]+\}\/clients\/\{[^}]+\}\/lock-to-ap$/.test(operation.path)) return 'setClientApLock';
    if (/\/sites\/\{[^}]+\}\/clients\/config$/.test(operation.path) && object(body) && Object.hasOwn(body, 'lockToAp')) return 'setClientApLock';
    if (isManagedResourceWrite(operation.method, operation.path) && !managedResource(operation))
        return 'the canonical managed resource operation through executeApiOperation (site-to-site and client-to-site VPNs use v2)';
    if (operation.method === 'PATCH' && /\/aps\/\{[^}]+\}\/override$/.test(operation.path)) return 'updateApSsidOverride';
    if (/\/aps\/\{[^}]+\}\/radio-config$/.test(operation.path)) return 'setApRadio';
    if (/\/site\/log-notification$/.test(operation.path)) return 'setLogNotifications';
    if (operation.method === 'PUT' && /\/rate-limit-profile\/\{[^}]+\}$/.test(operation.path)) return 'updateRateLimitProfile';
    if (
        /\/sites\/\{[^}]+\}\/wireless-network\/(?:wlans\/\{[^}]+\}\/ssids\/\{[^}]+\}\/update-basic-config|ssids\/\{[^}]+\}\/basic-config)$/.test(
            operation.path
        )
    )
        return 'updateSsid';
    const switchPort =
        /\/sites\/\{[^}]+\}\/switches\/\{[^}]+\}\/(ports\/\{[^}]+\}|multi-ports)\/(profile|poe-mode|name|status|profile-override)$/.exec(
            operation.path
        );
    if (switchPort && operation.method === 'PUT') {
        const single: Record<string, string> = {
            profile: 'setSwitchPortProfile',
            'poe-mode': 'setSwitchPortPoe',
            name: 'setSwitchPortName',
            status: 'setSwitchPortStatus',
            'profile-override': 'setSwitchPortProfileOverride',
        };
        const batch: Record<string, string> = {
            'poe-mode': 'batchSetSwitchPortPoe',
            name: 'batchSetSwitchPortName',
            status: 'batchSetSwitchPortStatus',
            'profile-override': 'batchSetSwitchPortProfile',
        };
        return (switchPort[1] === 'multi-ports' ? batch : single)[switchPort[2]];
    }
    if (operation.method === 'PATCH' && /\/sites\/\{[^}]+\}\/switches\/\{[^}]+\}\/ports\/\{[^}]+\}$/.test(operation.path)) {
        return 'updateSwitchPort';
    }
    if (operation.method === 'PATCH' && /\/sites\/\{[^}]+\}\/switches\/(?:\{[^}]+\}\/)?multi-ports\/config$/.test(operation.path))
        return 'the guarded switch port tools';
    if (operation.method === 'POST' && /\/setting\/service\/dhcp\/user-list\/reservation$/.test(operation.path)) return 'createDhcpReservation';
    if (/\/setting\/service\/dhcp(?:\/\{[^}]+\})?$/.test(operation.path)) {
        if (operation.method === 'POST') return 'createDhcpReservation';
        if (operation.method === 'DELETE') return 'deleteDhcpReservation';
        return 'updateDhcpReservation';
    }
    return undefined;
}

/** Execute only a declared operation; this is not an arbitrary HTTP request interface. */
export async function executeDiscoveredOperation(
    catalog: OperationCatalog,
    request: RequestHandler,
    options: ExecuteApiOperationOptions,
    context: DiscoveryExecutionContext
): Promise<DiscoveredExecutionResult> {
    if (typeof options.operationId !== 'string' || !options.operationId.trim()) throw new Error('operationId is required.');
    const operation = catalog.get(options.operationId);
    if (!operation) throw new Error('Unknown or ambiguous operationId. Search and describe the operation first.');
    const mutation = operation.method !== 'GET';
    const readOnly = context.readOnly || context.accessPolicy?.readOnly === true;
    if (readOnly && (options.files !== undefined || options.downloadFile !== undefined))
        throw new Error('Read-only profile blocks file transfers, including local downloads.');
    if (readOnly && mutation) throw new Error('Read-only profile blocks mutating API operations, including previews.');
    if (categoryForPath(operation.path) === 'recovery' && !context.accessPolicy?.allowsOperation(operation.method, operation.path))
        throw new Error('Restore operations require an explicit recovery category permission.');
    context.accessPolicy?.assertOperation(operation.method, operation.path);
    if (typeof catalog.document.openapi !== 'string' || !/^3\.[01](?:\.|$)/.test(catalog.document.openapi))
        throw new Error('Execution supports OpenAPI 3.0 and 3.1 only.');
    if (
        /^3\.1(?:\.|$)/.test(catalog.document.openapi) &&
        catalog.document.jsonSchemaDialect !== undefined &&
        !DIALECTS_31.has(String(catalog.document.jsonSchemaDialect))
    ) {
        throw new Error('Unsupported OpenAPI 3.1 JSON Schema dialect.');
    }
    if (operation.unsupportedReason) throw new Error(`Operation execution is unsupported: ${operation.unsupportedReason}`);
    if (
        !/^\/openapi\/v[12]\/(?:\{omadacId\}|msp\/\{mspId\})(?:\/[A-Za-z0-9_{}.-]+)*$/.test(operation.path) ||
        /(?:^|\/)\.{1,2}(?:\/|$)/.test(operation.path)
    ) {
        throw new Error('Operation path must be a public controller Open API path without traversal or URL overrides.');
    }
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(operation.method)) throw new Error('Unsupported operation method.');
    if (operation.parameters.some((parameter) => parameter.required && !['path', 'query'].includes(parameter.in))) {
        throw new Error('Operations requiring custom headers or cookies cannot be executed through discovery.');
    }
    if (operation.parameters.some((parameter) => parameter.in === 'path' && parameter.style !== undefined && parameter.style !== 'simple')) {
        throw new Error('Only simple path parameter serialization is supported.');
    }
    if (operation.responseSchema && resolve(operation.responseSchema, catalog.document).format === 'binary' && options.downloadFile === undefined) {
        throw new Error('Binary downloads require an explicit downloadFile and configured transfer directory.');
    }
    if (
        options.downloadFile === undefined &&
        operation.responseContentType &&
        operation.responseContentType !== '*/*' &&
        !/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(operation.responseContentType.trim())
    ) {
        throw new Error('Only JSON responses are supported; binary downloads and exports require a dedicated tool.');
    }
    const contentType = operation.requestBody?.contentType.trim();
    if (
        contentType &&
        contentType.toLowerCase() !== 'multipart/form-data' &&
        !/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(contentType)
    ) {
        throw new Error('Only JSON request bodies are supported; use a dedicated tool for multipart, binary or form operations.');
    }
    if (
        operation.method === 'GET' &&
        (options.body !== undefined || options.files !== undefined || contentType?.toLowerCase() === 'multipart/form-data')
    )
        throw new Error('GET operations cannot carry request bodies or uploaded files.');
    if (options.dryRun !== undefined && typeof options.dryRun !== 'boolean') throw new Error('dryRun must be a boolean.');
    if (options.params !== undefined && !object(options.params)) throw new Error('params must be an object.');
    if (options.params !== undefined) assertJson(options.params);
    if (options.files !== undefined && !object(options.files)) throw new Error('files must be an object of declared fields and filenames.');
    if (options.files !== undefined) assertJson(options.files);
    if (options.body !== undefined) assertJson(options.body);
    const params: Record<string, unknown> = Object.assign(Object.create(null), options.params ?? {});
    const permitted = new Set(
        operation.parameters.filter((parameter) => parameter.in === 'path' || parameter.in === 'query').map((parameter) => parameter.name)
    );
    for (const name of Object.keys(params)) {
        if (controllerParameters.has(name)) throw new Error('Controller identifiers are supplied by server configuration and cannot be overridden.');
        if (!permitted.has(name)) throw new Error(`Unknown operation parameter: ${name}.`);
    }
    if (context.resolveTarget) {
        const { customerId, ...target } = await context.resolveTarget(operation);
        // Managed workflow reads reuse this validated controller and site context.
        context = { ...context, ...target, resolveTarget: undefined };
        if (customerId !== undefined) params.customerId = customerId;
    }
    for (const parameter of operation.parameters) {
        if (parameter.name === 'mspId') {
            if (!context.mspId) throw new Error('This operation requires a configured OMADA_MSP_ID; controller IDs are not MSP IDs.');
            params.mspId = context.mspId;
        } else if (parameter.name === 'omadacId') params.omadacId = context.omadacId;
        else if (parameter.name === 'siteId' && params.siteId === undefined && context.siteId !== undefined) params.siteId = context.siteId;
        else if (parameter.in === 'query' && parameter.required && !Object.hasOwn(params, parameter.name)) {
            if (parameter.name === 'page') params.page = 1;
            if (parameter.name === 'pageSize') params.pageSize = defaultPageSize(parameter, catalog);
        }
    }
    const transfer = await prepareTransfer(operation, catalog, options, context);
    const validationBody = transfer?.validationBody ?? options.body;
    const input: Record<string, unknown> = { params };
    if (validationBody !== undefined) input.body = validationBody;
    if (Buffer.byteLength(JSON.stringify(input)) > MAX_REQUEST_BYTES) throw new Error('Operation input exceeds the 1 MiB execution limit.');
    validate(operation, catalog, input);
    if (operation.requestBody && validationBody !== undefined) rejectUnknownBodyFields(operation.requestBody.schema, validationBody, catalog);
    validateWriteRequirements(operation, validationBody, operation.requestBody ? resolve(operation.requestBody.schema, catalog.document) : undefined);
    const path = operation.path.replace(/\{([^}]+)\}/g, (_match, name: string) => safeSegment(params[name]));
    if (/[{}]/.test(path)) throw new Error('Operation path contains malformed template parameters.');
    const query = queryParameters(operation, params, catalog);
    const dryRun = options.dryRun ?? mutation;
    const resource = managedResource(operation);
    if (resource) validateManagedInput(resource.kind, operation.method, options.body, params.siteId);
    if (isManagedBackup(operation)) backupSites(operation, options.body);
    if (isMdnsWrite(operation)) validateMdnsInput(operation.method, options.body);
    const preferredTool = preferredWriteTool(operation, options.body);
    const unsupportedStackWrite =
        mutation &&
        /\/sites\/\{[^}]+\}\/stacks?\/\{[^}]+\}\/(?:ports\/(?:\{[^}]+\}|config)|multi-ports\/config|lags\/\{[^}]+\})$/.test(operation.path)
            ? 'Stack port and LAG configuration writes are unsupported until guarded stack identity and read-back verification are available. Use the controller interface for this change.'
            : undefined;
    const metadata = { operationId: operation.operationId, source: catalog.source, loadedAt: catalog.loadedAt, verified: false as const };
    if (dryRun) {
        return {
            ...metadata,
            dryRun: true,
            written: false,
            request: { method: operation.method, path, query, ...(options.body === undefined ? {} : { body: redactForLogs(options.body) }) },
            ...(transfer?.preview === undefined ? {} : { transfer: transfer.preview }),
            ...(resource?.kind === 'poe-schedule'
                ? {
                      warning:
                          'PoE schedule changes can interrupt power. This schema-only preview does not inspect devices or time ranges; controller scheduling uses the referenced profile and site clock.',
                  }
                : {}),
            ...(unsupportedStackWrite
                ? { warning: unsupportedStackWrite }
                : preferredTool
                  ? { warning: `Actual writes use ${preferredTool} to preserve its preflight and read-back checks.` }
                  : {}),
        };
    }
    if (unsupportedStackWrite) throw new Error(unsupportedStackWrite);
    if (preferredTool) throw new Error(`Use ${preferredTool} for this write to preserve its preflight and read-back verification.`);
    if (resource || isManagedBackup(operation)) {
        if (transfer || Object.keys(query).length) throw new Error('Managed workflows require JSON without transfer or query overrides');
        const read = async (readPath: string, values: Record<string, unknown> = {}) => {
            const entry = catalog.operations.find((candidate) => candidate.method === 'GET' && candidate.path === readPath);
            if (!entry || entry.unsupportedReason) throw new Error('A required workflow read operation is unavailable in this catalog');
            const supplied = { ...params, ...values };
            const readParams = Object.fromEntries(
                entry.parameters
                    .filter(
                        (parameter) =>
                            ['path', 'query'].includes(parameter.in) &&
                            !controllerParameters.has(parameter.name) &&
                            supplied[parameter.name] !== undefined
                    )
                    .map((parameter) => [parameter.name, supplied[parameter.name]])
            );
            const response = await executeDiscoveredOperation(
                catalog,
                request,
                { operationId: entry.operationId, params: readParams },
                { ...context, internalRead: true }
            );
            return response.result;
        };
        if (resource) {
            const requestSchema = operation.requestBody ? resolve(operation.requestBody.schema, catalog.document) : undefined;
            // Deletion also needs the create contract to compare sibling configuration without volatile metadata.
            const create = catalog.operations.find((entry) => entry.method === 'POST' && entry.path === resource.listPath);
            const createSchema = create?.requestBody ? resolve(create.requestBody.schema, catalog.document) : undefined;
            const properties = (requestSchema ?? createSchema)?.properties;
            if (!object(properties)) throw new Error('Managed resource write schema is unavailable');
            const result = await executeManagedWrite({
                request,
                operation,
                path,
                params,
                body: options.body,
                resource,
                fields: Object.keys(properties),
                read,
                validateBody: (body) => {
                    validate(operation, catalog, { params, body });
                    if (operation.requestBody) rejectUnknownBodyFields(operation.requestBody.schema, body, catalog);
                    validateWriteRequirements(operation, body, requestSchema);
                },
            });
            return { ...metadata, ...result, dryRun: false, request: { method: operation.method, path, query } };
        }
        const result = await executeBackup(request, operation, path, options.body, read);
        return { ...metadata, ...result, dryRun: false, request: { method: operation.method, path, query } };
    }
    if (isLanDnsWrite(operation) || isMdnsWrite(operation)) {
        const mdns = isMdnsWrite(operation);
        const label = mdns ? 'mDNS' : 'LAN DNS';
        if (transfer || Object.keys(query).length)
            throw new Error(`${label} read-back supports JSON configuration without transfer or query overrides`);
        const readOperation = catalog.operations.find((entry) => entry.method === 'GET' && entry.path === (mdns ? MDNS_PATH : LAN_DNS_PATH));
        if (!readOperation || readOperation.unsupportedReason)
            throw new Error(`${label} read-back requires a supported list operation in this catalog`);
        context.accessPolicy?.assertOperation('GET', readOperation.path);
        const readPage = async (page: number): Promise<unknown> => {
            const result = await executeDiscoveredOperation(
                catalog,
                request,
                {
                    operationId: readOperation.operationId,
                    params: { siteId: params.siteId, page, pageSize: 100 },
                },
                context
            );
            return result.result;
        };
        const validateBody = (body: Record<string, unknown>) => {
            if (Buffer.byteLength(JSON.stringify({ params, body })) > MAX_REQUEST_BYTES)
                throw new Error(`Preserved ${label} configuration exceeds the 1 MiB execution limit`);
            validate(operation, catalog, { params, body });
            if (operation.requestBody) rejectUnknownBodyFields(operation.requestBody.schema, body, catalog);
            validateWriteRequirements(operation, body, operation.requestBody ? resolve(operation.requestBody.schema, catalog.document) : undefined);
        };
        const scope = { controllerId: context.omadacId, siteId: String(params.siteId) };
        const readReference = async (referencePath: string, page?: number): Promise<unknown> => {
            const reference = catalog.operations.find((entry) => entry.method === 'GET' && entry.path === referencePath);
            if (!reference || reference.unsupportedReason) throw new Error('mDNS reference list operation is unavailable in this catalog');
            const response = await executeDiscoveredOperation(
                catalog,
                request,
                {
                    operationId: reference.operationId,
                    params: { siteId: params.siteId, ...(page === undefined ? {} : { page, pageSize: 100 }) },
                },
                context
            );
            return response.result;
        };
        const result = mdns
            ? await executeMdnsWrite(request, operation.method, path, params.mdnsId, options.body, readPage, validateBody, { scope }, (desired) =>
                  validateMdnsReferences(
                      desired,
                      () => readReference(MDNS_PROFILES_PATH),
                      (page) => readReference(MDNS_NETWORKS_PATH, page)
                  )
              )
            : await executeLanDnsWrite(request, operation.method, path, params.dnsId, options.body, readPage, validateBody, { scope });
        if (result.rollbackReceipt?.before) {
            try {
                const restore = catalog.operations.find((entry) => entry.method === 'POST' && entry.path === (mdns ? MDNS_PATH : LAN_DNS_PATH));
                if (!restore || restore.unsupportedReason) throw new Error('Restoration contract is unavailable');
                const restoreParams = Object.fromEntries(
                    restore.parameters.filter((entry) => entry.in === 'path').map((entry) => [entry.name, params[entry.name]])
                );
                const before = result.rollbackReceipt.before;
                validate(restore, catalog, { params: restoreParams, body: before });
                if (restore.requestBody) rejectUnknownBodyFields(restore.requestBody.schema, before, catalog);
                validateWriteRequirements(restore, before, restore.requestBody ? resolve(restore.requestBody.schema, catalog.document) : undefined);
                if (mdns) validateMdnsInput('POST', before);
            } catch {
                delete result.rollbackReceipt;
                result.rollbackUnavailable = 'Prior configuration cannot be restored through the supported create contract.';
            }
        }
        return { ...metadata, ...result, dryRun: false, request: { method: operation.method, path, query } };
    }
    try {
        const response = await request.request<unknown>({
            method: operation.method,
            url: path,
            params: query,
            paramsSerializer: { indexes: null },
            maxContentLength: MAX_RESPONSE_BYTES,
            maxBodyLength: MAX_REQUEST_BYTES,
            ...(transfer?.request ?? (options.body === undefined ? {} : { data: options.body, headers: { 'Content-Type': contentType } })),
        });
        let result: unknown;
        const backupSchema = backupReadSchema(operation);
        if (transfer?.finalize) result = await transfer.finalize(response);
        else if (backupSchema && object(response) && !Object.hasOwn(response, 'errorCode')) result = backupSchema.parse(response);
        else {
            if (!object(response) || !Number.isInteger(response.errorCode))
                throw new Error('Controller returned an invalid Open API response envelope.');
            result = request.ensureSuccess(response as { errorCode: number; msg?: string; result: unknown });
        }
        if (operation.method === 'GET' && operation.path === DDNS_PATH && !context.internalRead) result = redactForLogs(result);
        // This endpoint returns the URL as a bare string, so there is no field name to match.
        if (operation.method === 'GET' && operation.path === DDNS_UPDATE_URL_PATH && result) result = '[redacted]';
        return {
            ...metadata,
            dryRun: false,
            written: mutation,
            request: { method: operation.method, path, query },
            result,
            ...(mutation
                ? {
                      warning:
                          'Controller accepted the request; discovery does not perform read-back verification. Prefer a dedicated tool when available.',
                  }
                : {}),
        };
    } catch (error) {
        if (operation.method === 'GET' && operation.path === '/openapi/v1/{omadacId}/sites/{siteId}/acls/osg-acls') {
            const explained = explainGatewayAclListError(error);
            if (explained !== error) throw explained;
        }
        const message = error instanceof Error ? error.message : 'Controller request failed.';
        throw new Error(mutation ? `${message} The write may have applied; inspect controller state before retrying.` : message, { cause: error });
    }
}
