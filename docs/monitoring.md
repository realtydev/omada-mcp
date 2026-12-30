# Monitoring sites and investigating incidents

## Find a site, client or device

Use `siteId` for an exact ID. For site reads pass `siteId` with a `name:` prefix for an exact name, ignoring case. Omitting it uses the configured default or the sole visible site. Name resolution requires system read access and stays within the selected MSP customer. Multiple matches require an explicit ID. Changes still use IDs.

For a connected laptop, try `getClient` with `{"clientId":"192.0.2.10","siteId":"name:Office"}`. For a known offline client use its MAC. `getDevice` also accepts names, IPs, IDs and MACs. Filter the connected list with `listClients` and `{"ssid":"Office","maxRssi":-70}` to find weak signals. The `query` argument matches a substring of the name, hostname, ID, IP or MAC.

## Follow an incident

1. Call `getHealthHistory` with `{"view":"wifi","hours":72}`. Other views are `site`, `clients`, `client`, `ap`, `switch` and `gateway`. The last four require a full `mac`. Windows span 1–168 hours and end at the optional `end` timestamp in epoch milliseconds. Daily slices cap scores at 512 per day. Individual detail uses the last 24 hours. A zero is a score. An empty timeline, failed slice or missing score leaves the collection incomplete.
2. Call `listIncidents` over the same period. Site results include statistics, distribution and rankings when an anomaly code is available. Use `page` to request additional pages of 100. Filter site results with `category` or `anomalyCode`. Use a string such as `"01001001"` to preserve leading zeros. Pass a device or client `mac` for its incident history, or an `incidentId` for one record. Historical incidents alone cannot establish a current outage.
3. Call `getNetworkReport` to list tabs, then pass `tab` with the exact name or ID and optionally `topK` of 5, 10 or 20. Cards use controller time in seconds. These tools use specific query-only POST operations for cards and rankings. Arbitrary POST calls remain unavailable under the read-only profile.

Use `getFleetSummary` for up to 20 sites at once. Pass `nextSite` as `firstSite` for the next group. A site with an unavailable inventory or more than 1,000 devices is marked unavailable. The tool requires both system and device reads. `listControllerAudit` needs system and monitoring reads and returns metadata without before/after configuration. `getFirmwareOverview` needs maintenance read access and reports up to 50 inventory, task and log entries per list. The older inventory endpoint uses the stable firmware channel.

## Measure a WAN link

For passive checks, use `diagnoseWan` and `getGatewayWanSpeedTestResults`. An active speed test uses bandwidth and can affect other users. It requires network read/write and monitoring read access. It is excluded from read-only mode.

1. Preview `startGatewayWanSpeedTest` with `{"gatewayMac":"AA-BB-CC-DD-EE-FF"}`. Check the site, gateway, and available physical and virtual WAN identifiers. When port names match uniquely, `physicalLinks` maps each identifier to its gateway port number.
2. Choose exactly one `portUuid` or `virtualWanId`. Get approval for the selected link before adding `"dryRun":false`. The tool checks the current port list again. Site-wide fallback inventory must identify the selected gateway.
3. The default waits through progress states 4 and 2 and checks recent port history for a matching result. Set `wait:false` to return after acceptance. A start with `verified:false` does not confirm a measurement. If a start times out or results are unavailable, check the gateway before attempting another test.

## Controller differences

Saved WAN results and VPN statistics support alternate path spellings. Selected queries supply the version header internally. A missing route may select an older contract. An empty report tab response also triggers a compatibility lookup. A permission refusal stops that lookup. Error hints use the bundled permission descriptions where available. Verify the role on the controller before changing privileges.

## Cursor plugin

Install the release executable as described in the [quick start](../README.md#quick-start). Put your private controller environment file at `~/.config/omada-mcp/omada.env`. The repository root is a single Cursor plugin with a manifest, MCP configuration and a troubleshooting skill. The plugin starts `omada-mcp` from PATH in compact read-only mode over stdio. Use either the plugin or the manual MCP entry to avoid a duplicate connection.
