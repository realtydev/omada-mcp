import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolProfile } from '../config.js';
import type { DiscoveryPolicy } from '../omadaClient/discovery.js';
import type { OmadaClient } from '../omadaClient/index.js';
import { mspCustomerScopeOf } from '../omadaClient/mspCustomers.js';
import { ToolAccessPolicy } from '../server/toolPolicy.js';
import { registerAdoptDeviceTool } from './adoptDevice.js';
import { registerBatchSetSwitchPortNameTool } from './batchSetSwitchPortName.js';
import { registerBatchSetSwitchPortPoeTool } from './batchSetSwitchPortPoe.js';
import { registerBatchSetSwitchPortProfileTool } from './batchSetSwitchPortProfile.js';
import { registerBatchSetSwitchPortStatusTool } from './batchSetSwitchPortStatus.js';
import { registerBlockClientTool } from './blockClient.js';
import { registerCreateDhcpReservationTool } from './createDhcpReservation.js';
import { registerCreateFirewallAclTool } from './createFirewallAcl.js';
import { registerCreateLanNetworkTool } from './createLanNetwork.js';
import { registerCreateLanProfileTool } from './createLanProfile.js';
import { registerCreatePortForwardTool } from './createPortForward.js';
import { registerCreateRouteTool } from './createRoute.js';
import type { ToolName } from './definitions.js';
import { registerDeleteDhcpReservationTool } from './deleteDhcpReservation.js';
import { registerDeleteFirewallAclTool } from './deleteFirewallAcl.js';
import { registerDeleteLanNetworkTool } from './deleteLanNetwork.js';
import { registerDeletePortForwardTool } from './deletePortForward.js';
import { registerDeleteRouteTool } from './deleteRoute.js';
import { registerDescribeApiOperationTool } from './describeApiOperation.js';
import { registerDiagnoseClientTool } from './diagnoseClient.js';
import { registerDiagnoseLogsTool } from './diagnoseLogs.js';
import { registerDiagnoseNetworkTool } from './diagnoseNetwork.js';
import { registerDiagnoseSecurityTool } from './diagnoseSecurity.js';
import { registerDiagnoseWanTool } from './diagnoseWan.js';
import { registerDiagnoseWifiTool } from './diagnoseWifi.js';
import { registerExecuteApiOperationTool } from './executeApiOperation.js';
import { registerGenericApiCallTool } from './genericApiCall.js';
import { registerGetApAfcStatusTool } from './getApAfcStatus.js';
import { registerGetApAvailableChannelsTool } from './getApAvailableChannels.js';
import { registerGetApRadiosTool } from './getApRadios.js';
import { registerGetApRfScanResultsTool } from './getApRfScanResults.js';
import { registerGetApSsidOverridesTool } from './getApSsidOverrides.js';
import { registerGetCableTestResultsTool } from './getCableTestResults.js';
import { registerGetClientTool } from './getClient.js';
import { registerGetClientApplicationTrafficTool } from './getClientApplicationTraffic.js';
import { registerGetClientHistoryTool } from './getClientHistory.js';
import { registerGetClientTimelineTool } from './getClientTimeline.js';
import { registerGetControllerCapabilitiesTool } from './getControllerCapabilities.js';
import { registerGetDeviceTool } from './getDevice.js';
import { registerGetFirewallSettingTool } from './getFirewallSetting.js';
import { registerGetFirmwareDetailsTool } from './getFirmwareDetails.js';
import { registerFirmwareOverview } from './getFirmwareOverview.js';
import { registerFleetSummary } from './getFleetSummary.js';
import { registerGetGatewayWanSpeedTestResultsTool } from './getGatewayWanSpeedTestResults.js';
import { registerGetGatewayWanStatusTool } from './getGatewayWanStatus.js';
import { registerHealthHistory } from './getHealthHistory.js';
import { registerGetInternetInfoTool } from './getInternetInfo.js';
import { registerGetIpsSettingTool } from './getIpsSetting.js';
import { registerGetLanNetworkListTool } from './getLanNetworkList.js';
import { registerGetLanProfileListTool } from './getLanProfileList.js';
import { registerDashboard } from './getNetworkDashboard.js';
import { registerNetworkReport } from './getNetworkReport.js';
import { registerGetPortForwardingStatusTool } from './getPortForwardingStatus.js';
import { registerGetRfPlanningStatusTool } from './getRfPlanningStatus.js';
import { registerGetServerInfoTool } from './getServerInfo.js';
import { registerGetSiteDashboardTool } from './getSiteDashboard.js';
import { registerGetSiteTopologyTool } from './getSiteTopology.js';
import { registerGetSsidDetailTool } from './getSsidDetail.js';
import { registerGetSsidListTool } from './getSsidList.js';
import { registerGetSwitchTool } from './getSwitch.js';
import { registerGetSwitchNetworksTool } from './getSwitchNetworks.js';
import { registerGetSwitchPortOverviewTool } from './getSwitchPortOverview.js';
import { registerGetSwitchStackDetailTool } from './getSwitchStackDetail.js';
import { registerGetThreatListTool } from './getThreatList.js';
import { registerGetTrafficHistoryTool } from './getTrafficHistory.js';
import { registerGetWifiHistoryTool } from './getWifiHistory.js';
import { registerGetWlanGroupListTool } from './getWlanGroupList.js';
import { registerListAlertsTool } from './listAlerts.js';
import { registerListBluetoothAdvertisingDevicesTool } from './listBluetoothAdvertisingDevices.js';
import { registerListClientsTool } from './listClients.js';
import { registerListClientsActivityTool } from './listClientsActivity.js';
import { registerListClientsPastConnectionsTool } from './listClientsPastConnections.js';
import { registerControllerAudit } from './listControllerAudit.js';
import { registerListDevicesTool } from './listDevices.js';
import { registerListDevicesStatsTool } from './listDevicesStats.js';
import { registerListDhcpReservationsTool } from './listDhcpReservations.js';
import { registerListDynamicDnsTool } from './listDynamicDns.js';
import { registerListEventsTool } from './listEvents.js';
import { registerListFirewallAclsTool } from './listFirewallAcls.js';
import { registerIncidents } from './listIncidents.js';
import { registerListIpGroupsTool } from './listIpGroups.js';
import { registerListLogsTool } from './listLogs.js';
import { registerListMostActiveClientsTool } from './listMostActiveClients.js';
import { registerListMspCustomersTool } from './listMspCustomers.js';
import { registerListRoutesTool } from './listRoutes.js';
import { registerListSitesTool } from './listSites.js';
import { registerListSwitchPortNetworksTool } from './listSwitchPortNetworks.js';
import { registerListSwitchPortsTool } from './listSwitchPorts.js';
import { registerListVpnConnectionsTool } from './listVpnConnections.js';
import { registerLocateDeviceTool } from './locateDevice.js';
import { registerApplyNetknifePlanTool, registerGetNetknifeStateTool, registerSetApRadioConfigTool } from './netknife.js';
import { registerRebootDeviceTool } from './rebootDevice.js';
import { registerReconnectClientTool } from './reconnectClient.js';
import { registerRefreshApiCatalogTool } from './refreshApiCatalog.js';
import { registerRollbackNetworkChangeTool } from './rollbackNetworkChange.js';
import { registerSearchApiOperationsTool } from './searchApiOperations.js';
import { registerSearchDevicesTool } from './searchDevices.js';
import { registerSetApLoadBalanceTool } from './setApLoadBalance.js';
import { registerSetApRadioTool } from './setApRadio.js';
import { registerSetClientApLockTool } from './setClientApLock.js';
import { registerSetDeviceLedTool } from './setDeviceLed.js';
import { registerSetGatewayWanConnectTool } from './setGatewayWanConnect.js';
import { registerSetIpsSettingTool } from './setIpsSetting.js';
import { registerSetLogNotificationsTool } from './setLogNotifications.js';
import { registerSetSiteLedTool } from './setSiteLed.js';
import { registerSetSsidEnableTool } from './setSsidEnable.js';
import { registerSetSwitchNetworksTool } from './setSwitchNetworks.js';
import { registerSetSwitchPortNameTool } from './setSwitchPortName.js';
import { registerSetSwitchPortPoeTool } from './setSwitchPortPoe.js';
import { registerSetSwitchPortProfileTool } from './setSwitchPortProfile.js';
import { registerSetSwitchPortProfileOverrideTool } from './setSwitchPortProfileOverride.js';
import { registerSetSwitchPortStatusTool } from './setSwitchPortStatus.js';
import { registerStartCableTestTool } from './startCableTest.js';
import { registerStartFirmwareUpgradeTool } from './startFirmwareUpgrade.js';
import { registerStartGatewayWanSpeedTest } from './startGatewayWanSpeedTest.js';
import { registerUnblockClientTool } from './unblockClient.js';
import { registerUpdateApSsidOverrideTool } from './updateApSsidOverride.js';
import { registerUpdateClientTool } from './updateClient.js';
import { registerUpdateDhcpReservationTool } from './updateDhcpReservation.js';
import { registerUpdateFirewallAclTool } from './updateFirewallAcl.js';
import { registerUpdateFirewallSettingTool } from './updateFirewallSetting.js';
import { registerUpdateLanNetworkTool } from './updateLanNetwork.js';
import { registerUpdateLanProfileTool } from './updateLanProfile.js';
import { registerUpdatePortForwardTool } from './updatePortForward.js';
import { registerUpdateRateLimitProfileTool } from './updateRateLimitProfile.js';
import { registerUpdateRouteTool } from './updateRoute.js';
import { registerUpdateSsidTool } from './updateSsid.js';
import { registerUpdateSwitchPortTool } from './updateSwitchPort.js';
import { registerUpdateWanPortSettingTool } from './updateWanPortSetting.js';

type Registrar = (server: McpServer, client: OmadaClient, discovery: DiscoveryPolicy, policy: ToolAccessPolicy) => void;

// Keep the wire order stable, including for clients that cache the initial list.
const registrars: Record<ToolName, Registrar> = {
    refreshApiCatalog: registerRefreshApiCatalogTool,
    searchApiOperations: registerSearchApiOperationsTool,
    describeApiOperation: registerDescribeApiOperationTool,
    executeApiOperation: registerExecuteApiOperationTool,
    getTrafficHistory: registerGetTrafficHistoryTool,
    getWifiHistory: registerGetWifiHistoryTool,
    diagnoseWan: registerDiagnoseWanTool,
    updateRateLimitProfile: registerUpdateRateLimitProfileTool,
    rollbackNetworkChange: registerRollbackNetworkChangeTool,
    getApSsidOverrides: registerGetApSsidOverridesTool,
    getRfPlanningStatus: registerGetRfPlanningStatusTool,
    getSwitchPortOverview: registerGetSwitchPortOverviewTool,
    diagnoseNetwork: registerDiagnoseNetworkTool,
    getNetworkDashboard: registerDashboard,
    diagnoseSecurity: registerDiagnoseSecurityTool,
    updateApSsidOverride: registerUpdateApSsidOverrideTool,
    getControllerCapabilities: registerGetControllerCapabilitiesTool,
    diagnoseClient: registerDiagnoseClientTool,
    diagnoseLogs: registerDiagnoseLogsTool,
    diagnoseWifi: registerDiagnoseWifiTool,
    listDhcpReservations: registerListDhcpReservationsTool,
    getSiteTopology: registerGetSiteTopologyTool,
    getSiteDashboard: registerGetSiteDashboardTool,
    getHealthHistory: registerHealthHistory,
    listIncidents: registerIncidents,
    getNetworkReport: registerNetworkReport,
    getFirmwareOverview: registerFirmwareOverview,
    listControllerAudit: registerControllerAudit,
    getFleetSummary: registerFleetSummary,
    startGatewayWanSpeedTest: registerStartGatewayWanSpeedTest,
    listVpnConnections: registerListVpnConnectionsTool,
    getGatewayWanSpeedTestResults: registerGetGatewayWanSpeedTestResultsTool,
    listMspCustomers: registerListMspCustomersTool,
    listSites: registerListSitesTool,
    listDevices: registerListDevicesTool,
    listClients: registerListClientsTool,
    getDevice: registerGetDeviceTool,
    getApRadios: registerGetApRadiosTool,
    listBluetoothAdvertisingDevices: registerListBluetoothAdvertisingDevicesTool,
    getApRfScanResults: registerGetApRfScanResultsTool,
    getApAfcStatus: registerGetApAfcStatusTool,
    getApAvailableChannels: registerGetApAvailableChannelsTool,
    getClientHistory: registerGetClientHistoryTool,
    getClientTimeline: registerGetClientTimelineTool,
    getClientApplicationTraffic: registerGetClientApplicationTrafficTool,
    getSwitchStackDetail: registerGetSwitchStackDetailTool,
    getClient: registerGetClientTool,
    searchDevices: registerSearchDevicesTool,
    listDevicesStats: registerListDevicesStatsTool,
    listMostActiveClients: registerListMostActiveClientsTool,
    listClientsActivity: registerListClientsActivityTool,
    listClientsPastConnections: registerListClientsPastConnectionsTool,
    getThreatList: registerGetThreatListTool,
    getInternetInfo: registerGetInternetInfoTool,
    getPortForwardingStatus: registerGetPortForwardingStatusTool,
    getLanNetworkList: registerGetLanNetworkListTool,
    getLanProfileList: registerGetLanProfileListTool,
    getWlanGroupList: registerGetWlanGroupListTool,
    getSsidList: registerGetSsidListTool,
    getSsidDetail: registerGetSsidDetailTool,
    getFirewallSetting: registerGetFirewallSettingTool,
    getIpsSetting: registerGetIpsSettingTool,
    getFirmwareDetails: registerGetFirmwareDetailsTool,
    getGatewayWanStatus: registerGetGatewayWanStatusTool,
    listAlerts: registerListAlertsTool,
    listEvents: registerListEventsTool,
    listLogs: registerListLogsTool,
    listFirewallAcls: registerListFirewallAclsTool,
    listIpGroups: registerListIpGroupsTool,
    listDynamicDns: registerListDynamicDnsTool,
    listRoutes: registerListRoutesTool,
    getSwitch: registerGetSwitchTool,
    listSwitchPorts: registerListSwitchPortsTool,
    listSwitchPortNetworks: registerListSwitchPortNetworksTool,
    getCableTestResults: registerGetCableTestResultsTool,
    getSwitchNetworks: registerGetSwitchNetworksTool,
    createDhcpReservation: registerCreateDhcpReservationTool,
    updateDhcpReservation: registerUpdateDhcpReservationTool,
    deleteDhcpReservation: registerDeleteDhcpReservationTool,
    createLanNetwork: registerCreateLanNetworkTool,
    updateLanNetwork: registerUpdateLanNetworkTool,
    deleteLanNetwork: registerDeleteLanNetworkTool,
    createLanProfile: registerCreateLanProfileTool,
    updateLanProfile: registerUpdateLanProfileTool,
    updateFirewallSetting: registerUpdateFirewallSettingTool,
    setIpsSetting: registerSetIpsSettingTool,
    createFirewallAcl: registerCreateFirewallAclTool,
    updateFirewallAcl: registerUpdateFirewallAclTool,
    deleteFirewallAcl: registerDeleteFirewallAclTool,
    updateSsid: registerUpdateSsidTool,
    setSsidEnable: registerSetSsidEnableTool,
    updateSwitchPort: registerUpdateSwitchPortTool,
    updateClient: registerUpdateClientTool,
    setClientApLock: registerSetClientApLockTool,
    setSwitchNetworks: registerSetSwitchNetworksTool,
    createRoute: registerCreateRouteTool,
    updateRoute: registerUpdateRouteTool,
    deleteRoute: registerDeleteRouteTool,
    createPortForward: registerCreatePortForwardTool,
    updatePortForward: registerUpdatePortForwardTool,
    deletePortForward: registerDeletePortForwardTool,
    updateWanPortSetting: registerUpdateWanPortSettingTool,
    setSwitchPortProfile: registerSetSwitchPortProfileTool,
    setSwitchPortPoe: registerSetSwitchPortPoeTool,
    setSwitchPortName: registerSetSwitchPortNameTool,
    setSwitchPortStatus: registerSetSwitchPortStatusTool,
    setSwitchPortProfileOverride: registerSetSwitchPortProfileOverrideTool,
    batchSetSwitchPortProfile: registerBatchSetSwitchPortProfileTool,
    batchSetSwitchPortPoe: registerBatchSetSwitchPortPoeTool,
    batchSetSwitchPortStatus: registerBatchSetSwitchPortStatusTool,
    batchSetSwitchPortName: registerBatchSetSwitchPortNameTool,
    startCableTest: registerStartCableTestTool,
    rebootDevice: registerRebootDeviceTool,
    adoptDevice: registerAdoptDeviceTool,
    blockClient: registerBlockClientTool,
    unblockClient: registerUnblockClientTool,
    reconnectClient: registerReconnectClientTool,
    setDeviceLed: registerSetDeviceLedTool,
    locateDevice: registerLocateDeviceTool,
    setSiteLed: registerSetSiteLedTool,
    setApRadio: registerSetApRadioTool,
    setApLoadBalance: registerSetApLoadBalanceTool,
    setApRadioConfig: registerSetApRadioConfigTool,
    getNetknifeState: registerGetNetknifeStateTool,
    applyNetknifePlan: registerApplyNetknifePlanTool,
    setLogNotifications: registerSetLogNotificationsTool,
    startFirmwareUpgrade: registerStartFirmwareUpgradeTool,
    setGatewayWanConnect: registerSetGatewayWanConnectTool,
    genericApiCall: (server, client, _discovery, policy) => registerGenericApiCallTool(server, client, policy),
    getServerInfo: registerGetServerInfoTool,
};

export function registerAllTools(
    server: McpServer,
    client: OmadaClient,
    profile: ToolProfile = 'full',
    policy = new ToolAccessPolicy(profile)
): void {
    const discoveryPolicy = { readOnly: policy.readOnly || !policy.permitsWrites, ...(policy.unrestricted ? {} : { accessPolicy: policy }) };
    for (const [name, register] of Object.entries(registrars)) {
        if (name === 'listMspCustomers' && !mspCustomerScopeOf(client)) continue;
        register(server, client, discoveryPolicy, policy);
    }
}
