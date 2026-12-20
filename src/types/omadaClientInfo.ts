export interface OmadaClientInfo {
    id?: string;
    mac: string;
    name?: string;
    hostName?: string;
    deviceType?: string;
    ssid?: string;
    ip?: string;
    siteId?: string;
    ipSetting?: { useFixedAddr: boolean; netId?: string; ip?: string };
    rateLimit?: Record<string, unknown>;
    clientLockToApSetting?: Record<string, unknown>;
    [key: string]: unknown;
}
