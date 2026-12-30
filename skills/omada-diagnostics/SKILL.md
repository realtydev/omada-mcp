---

name: omada-diagnostics
description: Investigate slow Wi-Fi, client disconnects, WAN issues and controller incidents on a TP-Link Omada network with the read-only Omada MCP server.
---

Start with `getServerCapabilities`. Use `searchTools`, `describeTool` and `callTool` in compact mode. If the server exposes dedicated tools, call them directly.

1. Resolve the requested site with `listSites`. Ask for a choice if multiple sites match. In MSP mode restrict requests to the chosen customer.
2. For one client, use `getClient` with its exact name, IP or MAC. Pass the resolved MAC to `diagnoseClient`. For a site-wide issue, start with a summary from `diagnoseNetwork`.
3. Compare `getHealthHistory` and `listIncidents` over the same time window. Check Wi-Fi and WAN evidence separately. For controller reports, list tabs with `getNetworkReport` and select the relevant tab ID.
4. State which evidence is missing, stale or incomplete. Give the observation time and the next useful check. Keep credentials, private identifiers and raw audit payloads out of shared reports.

Stay read-only. Do not launch active bandwidth tests, scans or configuration changes during diagnosis.
