import { type ToolName, toolDomains } from '../tools/definitions.js';
import { searchTerms, searchVariants } from '../utils/search.js';
import type { ToolCatalog } from './toolCatalog.js';

// Task phrases aid discovery only. They never become executable aliases.
const phrases: Partial<Record<ToolName, string>> = {
    getHealthHistory: 'site health timeline scores trend',
    listIncidents: 'anomaly ranking overview distribution',
    getNetworkReport: 'report tabs cards',
    getFleetSummary: 'cross site inventory device counts',
    getFirmwareOverview: 'firmware tasks logs',
    listControllerAudit: 'global audit events',
    startGatewayWanSpeedTest: 'run bandwidth speed test',
    getGatewayWanSpeedTestResults: 'saved bandwidth results',
    diagnoseWifi: 'slow wifi poor signal interference troubleshooting',
    diagnoseSecurity: 'wireless security rogue access points',
    diagnoseWan: 'slow internet offline outage',
    diagnoseClient: 'client disconnects cannot connect',
    getSsidList: 'guest network wifi networks',
    getSiteDashboard: 'poe power budget',
    getSwitchPortOverview: 'poe port status',
    executeApiOperation:
        'open api discovery multipart uploads downloads lan dns mdns dynamic dns nat ssid wlan policy routes poe schedules wireguard openvpn site to site client vpn backups',
    getIpsSetting: 'intrusion detection prevention threat protection',
    setIpsSetting: 'intrusion detection prevention threat protection',
    getServerInfo: 'package git commit version',
    setApRadio: 'access point transmit power channel width',
    updateSsid: 'wireless network password 802.11r',
};
const registeredNames = new Set(Object.values(toolDomains).flatMap((domain) => Object.keys(domain).map((name) => name.toLowerCase())));

/** Only index the effective catalog. Hidden exact names must not fall back to raw API tools. */
export function createToolSearch(catalog: ToolCatalog) {
    const entries = Array.from(catalog, ([name, tool]) => ({
        name,
        tool,
        title: searchTerms(name),
        keywords: searchTerms(phrases[name as ToolName] ?? ''),
        description: searchTerms(tool.description ?? ''),
        text: (name + ' ' + (tool.description ?? '')).toLowerCase(),
    }));
    return (query: string) => {
        const exact = query.trim().toLowerCase();
        if (registeredNames.has(exact)) return entries.filter((entry) => entry.name.toLowerCase() === exact);
        const terms = searchTerms(query).map((term) => ({ term, variants: searchVariants(term) }));
        if (exact && !terms.length) return [];
        const scores = entries.map((entry) => {
            let score = 0;
            for (const { term, variants } of terms) {
                if (entry.keywords.includes(term)) score += 14;
                else if (entry.title.includes(term)) score += 12;
                else if (variants.some((v) => entry.title.includes(v))) score += 8;
                else if (entry.description.includes(term)) score += 5;
                else if (variants.some((v) => entry.description.includes(v) || entry.keywords.includes(v))) score += 3;
                else if (entry.text.includes(term)) score++;
                else return { entry, score: -1 };
            }
            return { entry, score };
        });
        return scores
            .filter((item) => item.score >= 0)
            .sort(
                (a, b) =>
                    b.score - a.score ||
                    Number(a.entry.tool.annotations?.destructiveHint) - Number(b.entry.tool.annotations?.destructiveHint) ||
                    a.entry.name.localeCompare(b.entry.name, 'en')
            )
            .map((item) => item.entry);
    };
}
