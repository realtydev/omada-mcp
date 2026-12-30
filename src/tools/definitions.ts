export const TOOL_CATEGORIES = [
    'system',
    'devices',
    'clients',
    'wireless',
    'switching',
    'network',
    'security',
    'monitoring',
    'maintenance',
    'recovery',
    'msp',
] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

export type ToolAccess = 'read' | 'write' | 'mixed';
export type ToolDomain = ToolCategory | 'discovery';

/** Public tools only. Resource-specific and multi-category checks stay in ToolAccessPolicy. */
export const toolDomains = {
    system: {
        getFleetSummary: 'read',
        listSites: 'read',
        getServerInfo: 'read',
        getControllerCapabilities: 'read',
    },
    devices: {
        listDevices: 'read',
        getDevice: 'read',
        searchDevices: 'read',
        listDevicesStats: 'read',
        adoptDevice: 'write',
        rebootDevice: 'write',
        setDeviceLed: 'write',
        locateDevice: 'write',
    },
    clients: {
        getClientApplicationTraffic: 'read',
        listClients: 'read',
        getClient: 'read',
        listMostActiveClients: 'read',
        listClientsActivity: 'read',
        listClientsPastConnections: 'read',
        getClientHistory: 'read',
        getClientTimeline: 'read',
        updateClient: 'write',
        setClientApLock: 'write',
        updateRateLimitProfile: 'write',
        rollbackNetworkChange: 'write',
        blockClient: 'write',
        unblockClient: 'write',
        reconnectClient: 'write',
    },
    wireless: {
        listBluetoothAdvertisingDevices: 'read',
        getNetknifeState: 'read',
        applyNetknifePlan: 'write',
        setApLoadBalance: 'write',
        setApRadioConfig: 'write',
        getRfPlanningStatus: 'read',
        getApSsidOverrides: 'read',
        updateApSsidOverride: 'write',
        getApRadios: 'read',
        getApRfScanResults: 'read',
        getApAfcStatus: 'read',
        getApAvailableChannels: 'read',
        getWlanGroupList: 'read',
        getSsidList: 'read',
        getSsidDetail: 'read',
        updateSsid: 'write',
        setSsidEnable: 'write',
        setApRadio: 'write',
        diagnoseWifi: 'read',
        getWifiHistory: 'read',
    },
    switching: {
        getSwitchPortOverview: 'read',
        getSwitch: 'read',
        listSwitchPorts: 'read',
        listSwitchPortNetworks: 'read',
        getSwitchStackDetail: 'read',
        getCableTestResults: 'read',
        getSwitchNetworks: 'read',
        updateSwitchPort: 'write',
        setSwitchNetworks: 'write',
        setSwitchPortProfile: 'write',
        setSwitchPortPoe: 'write',
        setSwitchPortName: 'write',
        setSwitchPortStatus: 'write',
        setSwitchPortProfileOverride: 'write',
        batchSetSwitchPortProfile: 'write',
        batchSetSwitchPortPoe: 'write',
        batchSetSwitchPortStatus: 'write',
        batchSetSwitchPortName: 'write',
        startCableTest: 'write',
        getLanProfileList: 'read',
        createLanProfile: 'write',
        updateLanProfile: 'write',
    },
    network: {
        startGatewayWanSpeedTest: 'write',
        getGatewayWanStatus: 'read',
        diagnoseWan: 'read',
        getInternetInfo: 'read',
        getLanNetworkList: 'read',
        getPortForwardingStatus: 'read',
        listDynamicDns: 'read',
        listDhcpReservations: 'read',
        createDhcpReservation: 'write',
        updateDhcpReservation: 'write',
        deleteDhcpReservation: 'write',
        createLanNetwork: 'write',
        updateLanNetwork: 'write',
        deleteLanNetwork: 'write',
        listRoutes: 'read',
        createRoute: 'write',
        updateRoute: 'write',
        deleteRoute: 'write',
        createPortForward: 'write',
        updatePortForward: 'write',
        deletePortForward: 'write',
        updateWanPortSetting: 'write',
        setGatewayWanConnect: 'write',
    },
    security: {
        diagnoseSecurity: 'read',
        getThreatList: 'read',
        getFirewallSetting: 'read',
        getIpsSetting: 'read',
        listFirewallAcls: 'read',
        listIpGroups: 'read',
        updateFirewallSetting: 'write',
        setIpsSetting: 'write',
        createFirewallAcl: 'write',
        updateFirewallAcl: 'write',
        deleteFirewallAcl: 'write',
        listVpnConnections: 'read',
    },
    monitoring: {
        getHealthHistory: 'read',
        listIncidents: 'read',
        getNetworkReport: 'read',
        listControllerAudit: 'read',
        getSiteTopology: 'read',
        getSiteDashboard: 'read',
        getTrafficHistory: 'read',
        diagnoseClient: 'read',
        diagnoseLogs: 'read',
        getGatewayWanSpeedTestResults: 'read',
        listAlerts: 'read',
        listEvents: 'read',
        listLogs: 'read',
        setLogNotifications: 'write',
        diagnoseNetwork: 'read',
        getNetworkDashboard: 'read',
    },
    maintenance: {
        getFirmwareOverview: 'read',
        getFirmwareDetails: 'read',
        startFirmwareUpgrade: 'write',
        setSiteLed: 'write',
    },
    recovery: {},
    msp: {
        listMspCustomers: 'read',
    },
    discovery: {
        searchApiOperations: 'read',
        describeApiOperation: 'read',
        refreshApiCatalog: 'read',
        executeApiOperation: 'mixed',
        genericApiCall: 'mixed',
    },
} as const satisfies Record<ToolDomain, Record<string, ToolAccess>>;

export type ToolName = { [K in ToolDomain]: keyof (typeof toolDomains)[K] }[ToolDomain];

const customerlessTools = new Set<string>([
    'listMspCustomers',
    'getServerInfo',
    'searchApiOperations',
    'describeApiOperation',
    'refreshApiCatalog',
] satisfies ToolName[]);

interface ToolDefinition {
    customerScoped: boolean;
    domain: ToolDomain;
    access: ToolAccess;
}

const definitions = new Map<string, ToolDefinition>();
for (const domain of Object.keys(toolDomains) as ToolDomain[]) {
    for (const [name, access] of Object.entries(toolDomains[domain])) {
        if (definitions.has(name)) throw new Error(`Duplicate tool definition: ${name}`);
        definitions.set(name, { domain, access, customerScoped: !customerlessTools.has(name) });
    }
}

export function toolDefinition(name: string): Readonly<ToolDefinition> | undefined {
    return definitions.get(name);
}
