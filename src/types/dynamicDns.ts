export interface DynamicDnsEntry {
    id: string;
    provider?: string;
    domainName?: string;
    /** Controller state, or a recognized provider reply such as `OK` when there is no known state code. Other replies read `unrecognized response`. */
    status?: string;
    ip?: string;
    /** The controller's timestamp for this status (ISO 8601), not when the provider was last updated. */
    lastReported?: string;
    interfacePortId?: string;
}
