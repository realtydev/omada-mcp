# Switch-port changes

Single-port and batch tools read configured state, validate targets, preview changes, and verify the result after one mutation. MCP calls default to a preview; set `dryRun:false` explicitly to apply.

For `setSwitchPortName`:

```json
{
    "switchMac": "AA-BB-CC-DD-EE-FF",
    "port": 3,
    "name": "Office AP",
    "dryRun": true
}
```

PoE, profile, profile-override and administrative-status tools retain their setting arguments and accept optional `dryRun` and `allowDisruption` flags. Batches accept 1–32 unique physical port numbers. Every target is validated before any write.

## Preflight

Configured fields come from `getSwitch`; telemetry supplies additional PoE/stack/MLAG evidence when available. Live link state is distinct from configured administrative status. Stored `poeMode` alone does not prove PoE support: the observed non-PoE SG3210X-M2 also returned that field.

PoE operations require affirmative port support evidence and enabled profile override, even if the stored mode already matches. Enable and verify override separately when appropriate. The workflow never toggles overrides or power automatically. A blocked preview returns `canApply:false`; applying with blockers fails before writing.

Explicit LAG/uplink/stack/MLAG evidence blocks potentially disruptive edits unless `allowDisruption:true` is supplied. Renaming is not treated as a disruptive configuration change. The status endpoint remains unavailable for a known LAG port. This flag records caller intent, not human approval, and cannot override unsupported operations or PoE prerequisites.

Unknown evidence stays unknown. Port names, model guesses and link state are not used to declare a port safe. Some controllers omit uplink information, and site telemetry can omit entire switches.

## Outcomes

Results contain `dryRun`, `written`, `acknowledged`, `canApply`, warnings, and per-port changes/risks/blockers/verification. Verification identifies mismatched requested fields and unexpected changes.

- Previews never send mutations. Blocked previews do not claim verification.
- Verified no-ops send no mutation.
- A mutation is submitted once, including batch requests. Authentication retries cannot replay it. Profile assignment has one exception, described below.
- A lost response reports `written:"unknown"` and reconciles state with bounded reads. Inspect each port before deciding what to do next.
- `verificationScope:"configured_port_fields"` does not establish delivered PoE power or live connectivity. Profile edits can intentionally change inherited settings; verification cannot prove every profile effect.

A second snapshot detects selected configuration/risk drift before apply. A race after that read remains possible because no conditional-write contract is established.

## Profile assignment on controller 6.3

Controllers 6.3.0.45 and 6.3.0.112 reject the documented `/profile` endpoint with `-39855`, or `-33854` for profiles without VLAN configuration. Sending the port name to that endpoint does not help. After either rejection, `setSwitchPortProfile` and `updateSwitchPort` send one port `PATCH` and verify it by readback. Any other rejection or a lost response is never followed by a second request.

The `PATCH` carries the current port name and profile override state, because the controller requires the first and resets the second when omitted. The tools stop without changing the port if those values or the profile's VLAN mode cannot be read, or if the port is a known LAG member or mirroring port.

- If the profile has VLAN configuration, the port follows the profile's VLANs.
- If it does not, the port keeps its VLAN membership and the preview and result include a warning. The built-in `All`, `Default` and `Disable` profiles had no VLAN configuration on newly installed controllers, but did on an established one.
- `-39856` means the controller does not accept the current port name in this request, even though it stored that name. Parentheses, apostrophes, commas, ampersands and accented letters are known causes. Rename the port with `setSwitchPortName` first; the tools never rename it for you. Previews warn about these characters and about unknown profile IDs.

A live test on controller 6.3.0.45 with an online SG2210XMP-M2 v1.20 (firmware 1.20.7) assigned two profiles to one unused port, confirmed the VLAN membership reported by the controller after each, and restored the original profile and VLANs. No client was connected to the port. Controller 6.3.0.112 was tested with a simulated offline switch. In the simulated setups, both controller versions rejected the `profile-override` and `poe-mode` endpoints with `-1001`; those tools have no fallback yet.

## Tool scope

Single-port tools: `setSwitchPortName`, `setSwitchPortProfile`, `setSwitchPortProfileOverride`, `setSwitchPortPoe`, and `setSwitchPortStatus`.

Batch tools: `batchSetSwitchPortName`, `batchSetSwitchPortPoe`, `batchSetSwitchPortStatus`, and `batchSetSwitchPortProfile`. The last controls **profile override**, not profile assignment, preserving its existing API contract.

`updateSwitchPort` supports one `profileId` or `poe` setting per call, using a documented narrow endpoint with the profile fallback above. Speed, duplex, STP, isolation and combined updates lack a verified generic PATCH contract and are rejected before requests.

Discovery previews remain available. Actual discovered writes to these setting endpoints direct callers to the dedicated workflows. The read-only profile excludes mutations, including write previews. Guarded hardware previews use a full-profile server with the transport read-only guard installed.

Controller 6.3.0.45 validation passed a two-port name preview and a PoE no-op preview that correctly remained blocked with override disabled. A subsequent guarded live test renamed one confirmed unused port, verified the change, restored its original name and verified the original configuration. The guard allowed exactly those two label writes. Power, link status, profile, VLAN and radio settings were not changed. Lost-acknowledgement and mismatch behavior have controlled fixture coverage.
