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
- A mutation is submitted once, including batch requests. Authentication retries cannot replay it. Controller 6.3 needs one exception, described below.
- A lost response reports `written:"unknown"` and reconciles state with bounded reads. Inspect each port before deciding what to do next.
- `verificationScope:"configured_port_fields"` does not establish delivered PoE power or live connectivity. Profile edits can intentionally change inherited settings; verification cannot prove every profile effect.

A second snapshot detects selected configuration/risk drift before apply. A race after that read remains possible because no conditional-write contract is established.

## Profile assignment

Profile assignments also return, for each port:

- `profile`: the names of the current and requested profiles.
- `vlans`: the native, tagged and untagged VLANs `before` the change, those `expected` from the profile, and those reported `after` it. If they do not match, `vlans.status` and `verification.status` are both `mismatch`, even when the profile ID changed.

`expected` is omitted when it cannot be worked out completely, for example for a profile without a native network, such as `Disable`, or with a voice network. The result then shows `after` with status `unknown`. A profile without VLAN configuration keeps the port's VLANs, and the preview says so. Whether the built-in `All`, `Default` and `Disable` profiles have VLAN configuration varies between controllers, so read the preview. Where `All` has none, assigning it does not restore a port's earlier VLANs. Assign a profile that carries those VLANs first.

An unknown profile ID blocks the preview and lists the available profiles.

## Controller 6.3

Controllers 6.3.0.45 and 6.3.0.112 reject three documented endpoints:

| Endpoint                             | Rejection                                                     |
| ------------------------------------ | ------------------------------------------------------------- |
| `profile`                            | `-39855`, or `-33854` for profiles without VLAN configuration |
| `profile-override`, single and batch | `-1001`                                                       |
| `poe-mode`, single and batch         | `-1001`                                                       |

After one of these rejections, the tools send one `PATCH` to `multi-ports/config` for the same ports and verify it by readback. Any other rejection or a lost response is never followed by a second request.

The controller resets profile override when a profile assignment omits it, and reports success without changing PoE when the override flag is missing, so the tools send the current value. They stop without changing anything if that value or the profile's VLAN mode cannot be read, or if a target is a known LAG member or mirroring port.

Disabling override resets settings such as port isolation and LLDP-MED to the profile's values, but left PoE as it was set in testing. The preview warns about this.

These writes were tested on both controller versions with a simulated offline SG2210XMP-M2, using substituted PoE support telemetry. A live test on controller 6.3.0.45 with an online SG2210XMP-M2 v1.20 (firmware 1.20.7) then changed the profile, override and PoE setting of one unused port, including through the batch tools with that port as the only target. Each result was verified by readback and the original settings were restored. The reporter of [#97](https://github.com/realtydev/omada-mcp/issues/97) confirmed the single-port tools on controller 6.3.0.112 with an SG2210XMP-M2 v1.0 (firmware 1.0.27). No device was connected in either test, so client traffic and delivered PoE power were not tested. Batch changes to several ports have only been tested on the simulated switch.

## Tool scope

Single-port tools: `setSwitchPortName`, `setSwitchPortProfile`, `setSwitchPortProfileOverride`, `setSwitchPortPoe`, and `setSwitchPortStatus`.

Batch tools: `batchSetSwitchPortName`, `batchSetSwitchPortPoe`, `batchSetSwitchPortStatus`, and `batchSetSwitchPortProfile`. The last controls **profile override**, not profile assignment, preserving its existing API contract.

`updateSwitchPort` supports one `profileId` or `poe` setting per call, using a documented narrow endpoint with the controller 6.3 fallback above. Speed, duplex, STP, isolation and combined updates lack a verified generic PATCH contract and are rejected before requests.

Discovery previews remain available. Actual discovered writes to these setting endpoints direct callers to the dedicated workflows. The read-only profile excludes mutations, including write previews. Guarded hardware previews use a full-profile server with the transport read-only guard installed.

Controller 6.3.0.45 validation passed a two-port name preview and a PoE no-op preview that correctly remained blocked with override disabled. A subsequent guarded live test renamed one confirmed unused port, verified the change, restored its original name and verified the original configuration. The guard allowed exactly those two label writes. Power, link status, profile, VLAN and radio settings were not changed. Lost-acknowledgement and mismatch behavior have controlled fixture coverage.
