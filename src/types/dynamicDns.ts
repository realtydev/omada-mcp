export interface DynamicDnsEntry {
    id: string;
    provider?: string;
    domainName?: string;
    /** Normalized state, or the provider's own response text when the controller reports no state code. */
    status?: string;
    ip?: string;
    /** When the controller last received this status (ISO 8601), not when the provider was last updated. */
    lastReported?: string;
    interfacePortId?: string;
}
