import type { AxiosRequestConfig } from 'axios';

const MASK = '[redacted]';

// Match credential fields, not nearby metadata such as passwordType, pskSetting,
// clientId, publicKey, privateKeyFileName or an event's key. A DDNS updateUrl can embed a token.
const secretSuffix =
    /(?:password|passwd|pwd|passphrase|passcode|imbpass|psk|presharedkey|secret|secretkey|token|accesstokeniotserver|privatekey|securitykey|simplekey|md5key|apikey|devicekey|communitystring|authcode|authorization|cookie|credential|updateurl)s?$/i;
export function isCredentialField(key: string): boolean {
    return secretSuffix.test(key.replace(/[^a-z0-9]/gi, ''));
}

function embeddedJson(value: string): unknown {
    if (/^\s*[[{]/.test(value)) {
        try {
            return JSON.parse(value);
        } catch {
            // An ordinary string can also start with a bracket.
        }
    }
    return undefined;
}

/** Make a client-facing copy. Internal read/modify/write operations need the original values. */
export function redactToolOutput(value: unknown): unknown {
    const ancestors = new WeakSet<object>();
    function copy(item: unknown, sensitive = false, depth = 0, field = ''): unknown {
        if (depth > 100) throw new Error('Tool result exceeds the supported nesting depth');
        if (typeof item === 'string') {
            if ((sensitive && item) || /-----BEGIN (?:\w+ )?PRIVATE KEY-----/.test(item)) return MASK;
            const json = embeddedJson(item);
            if (json === undefined) return item;
            const safe = JSON.stringify(copy(json, false, depth + 1));
            return safe === JSON.stringify(json) ? item : safe;
        }
        if (!item || typeof item !== 'object') return item;
        if (ancestors.has(item)) return '[circular]';
        ancestors.add(item);
        try {
            if ('toJSON' in item && typeof item.toJSON === 'function') return copy(item.toJSON(), sensitive, depth + 1);
            if (Array.isArray(item)) return item.map((entry) => copy(entry, sensitive, depth + 1, field));
            const result: Record<string, unknown> = Object.create(null);
            for (const [key, entry] of Object.entries(item)) {
                // Preserve type metadata in schema descriptions and the capabilities enum.
                const descriptor =
                    field === 'properties' &&
                    typeof entry === 'object' &&
                    entry !== null &&
                    ['type', 'anyOf', 'oneOf', 'allOf', '$ref', 'enum'].some((keyword) => Object.hasOwn(entry, keyword));
                const availability =
                    field === 'ssidEvidence' &&
                    key === 'securityKey' &&
                    typeof entry === 'string' &&
                    /^(present|hidden|missing|not_applicable|unknown)$/.test(entry);
                result[key] = copy(entry, sensitive || (isCredentialField(key) && !descriptor && !availability), depth + 1, key);
            }
            return result;
        } finally {
            ancestors.delete(item);
        }
    }
    return copy(value);
}

/** Reject replayed tool masks and controller-masked credentials before authentication or I/O. */
export function assertSafeWrite({ method = 'GET', data, params }: AxiosRequestConfig): void {
    if (/^(GET|HEAD)$/i.test(method)) return;
    function check(value: unknown, sensitive = false, depth = 0): void {
        if (depth > 100) throw new Error('Write exceeds the supported nesting depth');
        if (typeof value === 'string') {
            const text = value.trim();
            if (text.toLowerCase() === MASK || (sensitive && /^\*+$/.test(text))) {
                throw new Error('Request not sent. Remove masked fields or supply their original values instead of redacted placeholders.');
            }
            const json = embeddedJson(value);
            if (json !== undefined) check(json, sensitive, depth + 1);
            return;
        }
        if (!value || typeof value !== 'object' || value instanceof ArrayBuffer || ArrayBuffer.isView(value) || value instanceof Blob) return;
        const entries = value instanceof FormData || value instanceof URLSearchParams ? value.entries() : Object.entries(value);
        for (const [key, entry] of entries) check(entry, sensitive || isCredentialField(key), depth + 1);
    }
    check(data);
    check(params);
}
