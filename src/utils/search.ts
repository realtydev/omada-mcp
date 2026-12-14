const SEARCH_ALIASES = [
    ['wifi', 'wireless', 'wlan', 'wlans', 'ssid', 'ssids'],
    ['router', 'routers', 'gateway', 'gateways'],
    ['restart', 'reboot'],
    ['ap', 'aps', 'eap', 'eaps'],
    ['client', 'clients', 'station', 'stations'],
    ['device', 'devices'],
    ['switch', 'switches'],
    ['port', 'ports'],
    ['network', 'networks'],
    ['route', 'routes'],
    ['peer', 'peers'],
    ['profile', 'profiles'],
    ['reservation', 'reservations'],
];

export function searchTerms(value: string): string[] {
    return value
        .replace(/wi[\s-]+fi/gi, 'wifi')
        .replace(/access[\s-]+points?/gi, 'ap')
        .replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
}

export function searchVariants(term: string): string[] {
    return SEARCH_ALIASES.find((group) => group.includes(term)) ?? [term];
}
