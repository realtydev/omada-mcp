# Wi-Fi audit workflow

`diagnoseWifi` combines site Wi-Fi dashboard evidence, AP radio configuration/metrics and saved RF results. It is read-only: no scans, optimization, or configuration changes are started.

```json
{
    "siteId": "your-site-id",
    "maxAps": 10
}
```

The configured site is used if `siteId` is omitted. AP selection is deterministic by normalized MAC, with a default limit of 10 and maximum of 25. Inventory pagination is capped at 2,000 records and receives cancellation when the 30-second collection budget expires. Oversized or incomplete inventory fails explicitly. Other in-flight read methods can finish within their existing client timeouts; the audit starts no new method calls after its budget.

## Read the evidence

The report contains inventory scope, dashboard evidence, per-AP radio/RF sections, observations, a portable `snapshot`, and optional `comparison`.

- Missing, malformed and failed reads remain explicit; absence does not mean zero or healthy.
- Saved RF status and timestamps are checked across reported bands. The oldest reported timestamp drives the 24-hour freshness policy, while absent/future/invalid time evidence remains unknown or partial. A running scan is reported without starting another one.
- Radio collection time is distinct from telemetry measurement time. Retrieval does not prove source freshness.
- Channel index/width are controller codes; power and utilization retain stated units. Dashboard traffic and retry/drop values stay controller-native where units are not established.
- Observations link to collected evidence. Disabled radios may be intentional. No universal score, root cause or performance improvement is inferred.

`collectionComplete:false` can be normal when no RF scan has been saved. It describes evidence coverage, not network health or an MCP execution failure.

## Save and compare a baseline

Save the returned `snapshot` in your client or local files. To compare, pass that exact object as `baseline` to a later call using the same site and `maxAps`:

```text
first = diagnoseWifi({siteId, maxAps: 10})
later = diagnoseWifi({siteId, maxAps: 10, baseline: first.snapshot})
```

The server does not write baseline files. Inputs are bounded and schema-validated. Comparison requires matching controller/site, AP inventory fingerprint, selected AP identities, collection limit, radio bands and summarized field availability. Both snapshots must be complete for the summarized radio configuration, and a future baseline is rejected as non-comparable.

The summarized fields are enablement, channel index, channel-width code, power level and power in dBm. `snapshot.complete` concerns those fields and inventory scope; it does not establish RF coverage, telemetry freshness or complete controller configuration. A comparable result lists configuration changes only. No changes means those summarized fields matched, not that performance improved or the network is healthy.

## Scoped access

The tool belongs to the `wireless` read category and is available in the global read-only profile. A composite audit uses internal inventory/dashboard dependencies while returning its defined Wi-Fi evidence. See [scoped tool profiles](scoped-tools.md) for the command-level permission model.

Controller 6.3.0.45 validation collected three APs twice and compared complete radio-configuration snapshots with no changes. Saved RF evidence was unavailable on all three APs, so the report correctly retained `collectionComplete:false` while allowing the configuration comparison.

## NetKnife radio and RSSI plans

1. Use `getNetknifeState` to export `netknife-omada/1` state for the configured site or an explicit `siteId`. The export includes AP identity, configured radio settings, allowed channels and widths, and RSSI settings where the controller returns them. The optional `siteName` sets the label in the export.
2. Validate a local plan offline with `yarn tsx scripts/validate-netknife-plan.ts plan.json`. The same parser handles JSON passed to `applyNetknifePlan`. Plans accept up to 128 APs and 1 MiB of JSON.
3. Call `applyNetknifePlan` with the plan and optional `siteId` to preview. MAC addresses take priority over names, and names must uniquely identify an AP in the selected site. The tool checks allowed channels and widths, reports stale current-state evidence, and flags assignments of three or more enabled APs to the same channel. A missing field or `null` leaves a setting alone.
4. Apply a reviewed plan with `dryRun:false`. The tool returns the pre-change state and per-AP results. An AP outside the selected site or with a stale plan baseline is skipped. `force:true` accepts a stale plan baseline. Changes detected after live preflight still block the affected operation. `stopOnError:true` is the default and stops subsequent writes after a failure. Writes already applied retain their outcomes and any radio rollback receipts.

Use `setApLoadBalance` to preview or set the RSSI threshold and max-client limit of one AP band. Supply `rssiEnable` or `maxClientsEnable` separately from the corresponding value. The tool preserves other observed band settings and verifies both flags and values. It sends no PATCH for a no-op. RSSI thresholds may disconnect weak-signal clients. The single-AP tool follows the documented −95 to 0 dBm range. The NetKnife plan format uses −95 to −40 dBm.

Use `setApRadioConfig` for a single AP radio when you have a Wi-Fi channel number, width in MHz, or a named transmit-power mode. It uses the same capability and drift checks as a NetKnife plan. `setApRadio` keeps its controller channel-index interface.

These tools use the `wireless` scope. `getNetknifeState` is available with read access. `setApLoadBalance`, `setApRadioConfig`, and `applyNetknifePlan` require write access. Configuration changes and read-back failure handling are covered by protocol fixtures. Live GET requests confirmed AP load-balancing fields on EAP773(US) v2.0 and EAP772-Outdoor(US) v1.0 with firmware 1.5.5 on Controller 6.3.0.45. Controller writes on these models remain unverified.

The [NetKnife exchange format](https://github.com/xmaxzzz/NetKnife/blob/HEAD/docs/OMADA-EXCHANGE.md) defines the state and plan documents shared with compatible planners.
