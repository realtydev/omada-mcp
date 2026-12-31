# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `listDynamicDns` reports each Dynamic DNS entry's provider, domain, update status, IP and the controller's timestamp for that status. It uses the internal web API and leaves out usernames, passwords and update URLs.

## [1.5.0] - 2026-12-30

### Added

- Read up to seven days of health scores with `getHealthHistory`. Investigate historical events with `listIncidents` and read controller report tabs and cards with `getNetworkReport`.
- Check device counts across sites with `getFleetSummary`, firmware tasks with `getFirmwareOverview` and controller-wide audit metadata with `listControllerAudit`.
- Find connected clients and devices by exact name or IP address. Site reads can select a name with `siteId: "name:Office"` or infer the only visible site. Filter `listClients` by query, SSID or signal.
- Preview and start a single-link test with `startGatewayWanSpeedTest`. It consumes WAN bandwidth and requires an explicit target and approval. The saved-results tool remains passive.
- A read-only Cursor plugin and a troubleshooting skill. Contributors can run MCP integration tests against a disposable Docker controller.

### Changed

- Permission errors include role guidance when available. VPN status and WAN result reads support additional controller path spellings.
- The standard catalog exposes 128 tools, including 72 in read-only mode. Compact mode keeps four entry points.

## [1.4.1] - 2026-12-28

### Security

- Omada MCP now hides custom dynamic DNS update URLs in tool results, write previews, errors and logs. Managed updates preserve the configured URL when you omit it. Thanks to @JimmyMultani for reporting and fixing this issue.
- Restart the MCP server after upgrading. If a provider credential may have appeared in earlier logs or transcripts, rotate it with your provider and update your DDNS configuration. The upgrade leaves existing logs and transcripts unchanged.

## [1.4.0] - 2026-12-27

**Upgrade note** — `createPortForward` now requires permission to read the site's rules before it can create one. If that read fails, the tool stops before sending a write. After creation, check `verification.status` before using the returned ID. Both creation and update reject empty rules and rules containing only controller metadata.

### Added

- `createPortForward` returns `ruleId` and `rule` when exactly one new rule matches the requested settings. If the controller accepts the write but verification is inconclusive, the result includes `written: true` and a warning. Check all pages of `getPortForwardingStatus` for the same site and type `User` before retrying ([#105](https://github.com/realtydev/omada-mcp/pull/105), thanks @JimmyMultani).

### Changed

- Shorter tool and parameter descriptions reduce the size of the standard MCP catalogs. Tool names, counts and write preview defaults are unchanged.
- `listSites`, `listDevices` and `getDevice` clarify that `sitePublicIp` and `publicIp` can be LAN addresses. Use `getGatewayWanStatus` for the WAN address, which can also be private ([#106](https://github.com/realtydev/omada-mcp/pull/106), thanks @JimmyMultani).
- The runtime archive includes the WAN failover guide, security policy and contribution instructions. Release checks verify the tag, package version, changelog and installation examples before publication.

### Fixed

- In `OMADA_AUTH_MODE=web`, Open API requests with authentication retries enabled now renew the session and retry once when Fusion returns HTTP 200 with `errorCode` `-1200`. Previously, requests could fail until the server restarted ([#104](https://github.com/realtydev/omada-mcp/pull/104), thanks @bullitt186).

## [1.3.0] - 2026-12-24

**Upgrade note** — An unknown LAN profile ID now blocks a profile assignment before anything is sent. A profile assignment can also report `mismatch` when the profile changed but the port's VLANs did not follow it. Earlier versions reported that as verified.

### Added

- Profile assignments show profile names and the port's VLANs before and after the change. A port whose VLANs did not follow the profile is reported as a mismatch instead of verified.
- Previews block unknown LAN profile IDs and list the available profiles. They also warn when VLAN membership will not change or cannot be predicted, and when disabling profile override will reset port settings.

### Fixed

- `setSwitchPortProfile` and `updateSwitchPort` can assign LAN profiles on controller 6.3, which rejected them with `-39855` or `-33854`. The port name and profile override are preserved, and the port follows the profile's VLANs when the profile has VLAN configuration ([#97](https://github.com/realtydev/omada-mcp/issues/97)).
- Profile override and PoE changes, single and batch, work on controller 6.3, which rejected them with `-1001` ([#98](https://github.com/realtydev/omada-mcp/issues/98)).

### Security

- Updated the transitive dependency `hono` to 4.13.28, which resolves the low-severity advisory [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m).

## [1.2.0] - 2026-12-21

**Upgrade note** — Leave `OMADA_API_SPEC` unset or set it to `auto` for discovery without automatic documentation scans. Keep `bundled` to disable live refresh entirely. If you explicitly selected `live`, the first lookup still requests documentation and can exhaust controller memory after a restart.

### Added

- Discovery can reuse a saved controller catalog across sessions. It checks the firmware before reuse and falls back to the packaged catalog if the build changed or cannot be verified. Search and description results explain the catalog source and cache status.
- Failed documentation scans pause retries for 24 hours or until a firmware change is verified. Docker users can persist `/home/node/.cache` to keep snapshots and cooldowns across container replacements.

### Changed

- `refreshApiCatalog({})` now returns a memory warning in `auto` and `live` modes. Pass `{"confirmLive":true}` only after the operator approves a live scan. Bundled refreshes stay offline.

### Fixed

- Discovery stops after timeouts and server errors, avoids duplicate documentation requests and shares overlapping refreshes ([#93](https://github.com/realtydev/omada-mcp/issues/93)).
- `getClientTimeline` preserves null event attributes such as `clientIp` on controller 6.4. A missing IP no longer causes the entire timeline to fail validation.

## [1.1.0] - 2026-12-20

**Upgrade note for switch users** — `setSwitchNetworks` now requires `data.applyList` entries with `id`, `vlan` and boolean `status`. Use `getSwitchNetworks` for the current values. Changes preview by default, protect management VLANs and include a readback after applying.

### Added

- `getClientTimeline` reads a client's connect, disconnect, roam, block and auth events from the per-client timeline. Use it when recent activity is missing from `listEvents` or `getClientHistory` on controller 6.x.
- `listSwitchPortNetworks` shows native, tagged and untagged VLAN membership for switch ports and link aggregation groups.
- Controllers supporting static keys can use `OMADA_AUTH_MODE=api-key` with `OMADA_OPENAPI_API_KEY`. OAuth remains the default.
- Release images include per-platform SPDX SBOMs and SLSA provenance. The workflow signs and verifies the multi-platform digest with Cosign before creating the GitHub release.

### Changed

- `getClient` reads the controller's detail record by MAC, including known offline clients. ID lookup still uses the connected client list.
- Open API GET requests can retry once on a controller rate-limit response (`-7132`).

### Security

- Tool output masks recognized credentials in JSON text and structured results. Writes reject redacted placeholders.
- Updated `ws` to 8.23.2.

## [1.0.2] - 2026-12-15

### Fixed

- Docker and Node.js now parse quoted credentials the same way when you use the [updated Docker example](https://github.com/realtydev/omada-mcp/blob/v1.0.2/examples/mcp.docker.json). If topology fails while inventory works, switch from `--env-file` to the read-only file mount shown in the example.
- Omada MCP reports unreadable credential files at startup and accepts `MCP_SERVER_LOG_LEVEL=silent`.
- Client traffic reports can match names across up to 5,000 application definitions. An empty traffic response is marked `no_records` so it cannot be confused with zero usage.
- The dashboard distinguishes missing health scores and unavailable RF scans. The channel table shows measured rows, including real zero values.
- Wireless intrusion detection reports permission denials explicitly. Controllers without live API documentation now get guidance on using the bundled catalog.

## [1.0.1] - 2026-12-14

### Changed

- Connect directly over stdio with the [Node.js](https://github.com/realtydev/omada-mcp/blob/v1.0.1/examples/mcp.json) or [Docker](https://github.com/realtydev/omada-mcp/blob/v1.0.1/examples/mcp.docker.json) example and a [private credentials file](https://github.com/realtydev/omada-mcp/blob/v1.0.1/examples/omada.env.example). The examples start read-only. Existing profiles and write previews are unchanged.
- Reduced the default 119-tool listing from 176,043 to 142,641 bytes by shortening descriptions and sharing repeated rollback definitions. Run `yarn build` and `yarn benchmark` to measure the SDK responses offline.
- Stdio skips the HTTP server module. HTTP loads ngrok only when starting a configured tunnel.

## [1.0.0] - 2026-12-14

### Explore and manage your network

- Explore a fictional controller with `omada-runtime demo`, a standalone HTML report or an offline MCP session. Use `wizard` to check credentials, TLS and capabilities before setup. Save a local, sanitized report with `support`.
- Investigate problems with seven read-only prompts and an interactive network dashboard. Select diagnostic sections, page through inventories and limit response sizes. Long reads support progress and cancellation.
- Opt into private change history, configuration snapshots, readable comparisons and drift-checked restoration from verified records.
- Connect independent controllers using separate credentials and policies. Compare WAN performance, disconnected devices and firmware coverage.
- Search tools by task, inspect structured results and route calls to permitted MSP customers. The standard catalog includes 119 tools, with 64 available in read-only mode before category filtering.

### Getting started

Install the runtime with Node 24 or newer and try the offline demo.

```bash
npm install -g --ignore-scripts https://github.com/realtydev/omada-mcp/releases/download/v1.0.0/realtydev-omada-mcp-1.0.0.tgz
omada-runtime demo --html studio.html
```

Existing single-controller settings and write previews still work. Reconnect your MCP client after upgrading and check `getServerInfo`. See the [1.0 migration guide](https://github.com/realtydev/omada-mcp/blob/v1.0.0/docs/1.0.md) and [tool reference](https://github.com/realtydev/omada-mcp/blob/v1.0.0/docs/tool-reference.md).

## [0.19.0]

### Protocol and package checks (0.19)

- Exercise Streamable HTTP negotiation, initialization, tool calls and session teardown with real SDK clients. Validate the installed package in standard and compact read-only sessions.
- Check generated documentation, permissions, schemas and search results across profiles and MSP routing in CI.

### Catalog organization (0.18)

- Group typed tool definitions by domain and publish a generated [tool reference](docs/tool-reference.md).
- Add output schemas and structured content to build information, MSP customer listings, API search and description, and compact discovery tools. Existing JSON text remains available.

### Discovery (0.17)

- Rank compact tool searches by exact names, task phrases and network vocabulary. Page through tool and API results with `offset` and `nextOffset`. Request `detail:"concise"` for shorter results.
- Supply startup guidance for the active catalog, permissions and customer routing. Advertise explicit read and write hints in both catalog modes.

### Added

- Opt-in MSP customer routing: set `OMADA_MSP_CUSTOMERS` to exact customer IDs or explicitly to `all`. Unset preserves legacy behavior; invalid scopes or a default outside the ID list stop startup. Customer-scoped tools accept a `customerId` (ID or name) and a read-only `listMspCustomers` tool lists permitted customers. All customers share one MSP login and token. Verified read-only against a v5.15.24.19 MSP controller. See [MSP controllers](docs/msp.md).

### Changed

- When MSP customer routing is enabled, web logins use the same MSP principal as OAuth. Legacy logins are unchanged without opt-in.

## [0.16.0] - 2026-12-10

### DDNS and one-to-one NAT migration

Move DDNS and one-to-one NAT writes from `genericApiCall` to `executeApiOperation`. For DDNS, use `createDdns`, `modifyDdns`, or `deleteDdns`. For one-to-one NAT, use `createOtoNat`, `modifyOtoNat`, or `deleteOtoNat`. Supply `ddnsId` or `otonatId` in `params` for updates and deletes.

Writes preview by default. Apply with `dryRun:false` and `network:rw`. DDNS creates and updates require an explicit, unmasked password. One-to-one NAT creates and updates require static IPv4 on every selected WAN port. See the [managed workflows guide](https://github.com/realtydev/omada-mcp/blob/v0.16.0/docs/managed-workflows.md#dynamic-dns-and-one-to-one-nat).

### Added

- `listBluetoothAdvertisingDevices` reads the paginated inventory of site devices that support Bluetooth advertising (iBeacon).
- Managed dynamic DNS and one-to-one NAT create, update, and delete operations use preview defaults, preflight checks, and bounded configuration readback.
- Guarded AP load-balancing writes for per-band maximum client counts and RSSI thresholds, with previews, no-op handling, and sibling-field read-back verification.
- `setApRadioConfig` accepts Wi-Fi channel numbers, widths in MHz, and named transmit-power modes with capability checks and the existing AP radio writer.
- NetKnife state export, offline plan validation, and guarded plan previews and application for AP radio and RSSI settings.

### Fixed

- Stateful requests without a session ID are rejected before allocating a transport, except when initializing a session.
- Generic gateway ACL list failures include guidance for diagnosing a controller conversion error caused by a missing rule state mode.
- AP radio changes preserve fixed frequencies without echoing the existing channel index, preserve Auto channel selection, and handle the first radio on split 5 GHz APs. Fixed-channel changes can populate an empty range from the AP's advertised frequencies.
- Updated transitive dependencies to resolve a dependency audit finding.

### Documentation

- Recorded live read-only results for Bluetooth advertising inventory, DDNS capabilities, and one-to-one NAT WAN eligibility.

## [0.15.1] - 2026-11-19

### Fixed

- Discovered OpenAPI operations retry redundant punctuation escapes in Unicode regexes. Valid `updateSiteEntity` and `createDhcpReservation` dry runs now pass, and malformed patterns still fail validation. ([#68](https://github.com/realtydev/omada-mcp/issues/68))

## [0.15.0] - 2026-11-16

### Added

- Guarded v2 WireGuard/OpenVPN client-to-site server/client configuration and deletion, reusing shared VPN inventories, WAN/LAN checks and mutation verification. Shared deletion now qualifies all three VPN families and refuses ambiguous IDs or attached users/clients; imported configuration contents remain unverified.

- Guarded nondeprecated v2 site-to-site VPN workflows for manual WireGuard/IPSec and automatic provisioning, reusing discovery with protocol-specific validation, detail readback, capability/reference checks and explicit nested-key/remote-site verification limits.

- Guarded WireGuard interface/peer create, update and delete through existing discovery, with explicit secret handling, reference/conflict checks, bounded readback and raw-call bypass protection for the deprecated v1 endpoints.

- Guarded PoE schedule create/update/delete through existing API discovery, with time-range and PoE-port reference checks, active-port conflict checks, site binding, drift refusal and exact target-map readback.

- Guarded `setClientApLock` previews, sets and removes a wireless client AP lock using documented client detail and eligible-AP evidence; readback verifies configuration after one mutation.

- Opt-in compact catalog with four search, describe, capability and dispatch tools that reuse existing handlers and permission checks. Runtime probes support both catalog modes.
- Guarded SSID/WLAN lifecycle and policy-route workflows through API discovery, with inventory checks, preservation, drift refusal and bounded readback.
- Controller-side backup workflows verify newly observed files and keep recovery permission separate from ordinary maintenance.

### Changed

- All mutating MCP tools preview by default; automation must pass `dryRun:false` explicitly to apply. Older actions without native preflight return clearly labelled schema-only previews. Low-level client defaults remain unchanged.
- Controller/site restore operations require explicit `recovery` permission; `full` and `all:rw` alone do not authorize restoration.

## [0.14.1] - 2026-11-16

### Fixed

- Empty per-client application-traffic responses now explain the possible OC200 hardware-controller analytics limitation and suggest checking aggregate application data, without inferring a controller model, zero usage or unsupported API.
- Regression coverage distinguishes empty responses from real zero counters, filtered records and source failures, and protects DNS verification when a controller silently drops CNAME custom TTL fields.

### Documentation

- Documented live aggregate DPI evidence, the remaining per-client hardware qualification limit, and safe DNS resolution checks covering `.test`/`.lan` behavior, CNAME TTL, LAN scope and cleanup.

## [0.14.0] - 2026-11-16

### Added

- Verified canonical mDNS and LAN DNS create/update/delete through existing API discovery, with preserving updates, bounded complete evidence, conflicts, preflight drift checks, no-op detection and read-back after one mutation.
- Eligible caller-held DNS rollback receipts extend the existing rollback workflow, with controller/site/resource checks, drift refusal and verified restoration.
- Per-client application-traffic reads combine explicitly selected client/window evidence, DPI availability and bounded application metadata. Missing counters and disabled DPI remain explicit; undocumented units are not converted to rates or totals.

### Fixed

- LAN DNS request dependencies retain custom TTL and schema-specific AP power-saving validation from the preceding verified-DNS change.

## [0.13.0] - 2026-11-16

### Added

- Read-only wireless security diagnosis combines saved rogue-AP detections, WIDS and site-local threats, with bounded collection, source-level failures and explicit missing evidence.
- Existing network/client diagnoses gain native health/incident and LLDP evidence. Controller scores retain their meaning, neighbor identities require qualification, and unavailable sources do not erase other sections.

### Changed

- Refreshed the bundled discovery catalog from TP-Link's public specification: 2,450 operations, with schema provenance and compatibility limits documented. A catalog entry does not establish hardware support; unsupported API versions and existing mutation safeguards remain enforced.

### Fixed

- New DHCP reservation, SSID-basic and multi-port endpoint aliases cannot bypass existing verified workflows. Unqualified stack port/LAG configuration writes are refused while preserving previews.
- Discovered v1 site writes validate curated DDNS, LAN DNS, LAN-profile, voucher and AP power-saving dependencies before previews or mutations. The exact vendor DDNS ASCII regex is translated without relaxing credential restrictions.

## [0.12.0] - 2026-11-16

### Added

- Opt-in dashboard PoE port detail and reported headroom, plus source-labelled power evidence in existing switch-port overviews. Missing readings, unsupported ports, duplicate identities and truncated joins remain explicit.

- `diagnoseNetwork` composes bounded read-only inventory, WAN/Wi-Fi, switch coverage, inherited VLANs, topology and incident evidence, with qualified channel-overlap candidates, explicit signal policy and matching historical loop recovery. Operating channels now accept the controller’s channel/frequency format.
- AP SSID reads now distinguish native override fields, inherited WLAN VLAN settings and resolved configured tagging by stable SSID ID, leaving missing or advanced evidence unknown.
- Managed-switch port coverage joins public configuration and guarded web telemetry, includes non-PoE switches, separates administrative/link state and adds an explicit coverage report without changing the legacy array shape.
- Read-only RF planning reports combine configuration, native status, successful-deployment evidence, bounded history and optional per-device/radio detail, with explicit partial-failure and tool-scope handling.
- Typed per-AP SSID override reads and updates with redacted previews, internal configuration evidence, sibling preservation, preflight drift refusal and bounded read-back verification.

### Fixed

- Internal web-API reads recover one rejected session on a proven login redirect or bounded login form without following redirects, changing the configured TLS origin or leaking response bodies. Timeout and matching-session invalidation remain bounded.
- Internal mutations clear rejected sessions but never automatically replay after authentication failure or ambiguous responses; callers must inspect current state before an explicit retry.

## [0.11.0] - 2026-11-09

### Added

- `refreshApiCatalog` atomically refreshes discovery snapshots and reports sanitized HTTP, timeout, TLS, document and group failures. Concurrent refreshes coalesce; failed live-only refreshes retain the previous catalogue.
- Bounded diagnostic snapshots and scope-matched baseline comparisons for traffic, RF and WAN evidence, without inferred traffic totals or undocumented metric arithmetic.
- Verified rollback receipts for DHCP create/update/delete, AP radio settings and complete secret-free open/enterprise SSID basic settings. Resource-specific permissions, drift checks, row identity checks and bounded verification preserve existing rate-limit receipts.
- Read-only `yarn smoke:compatibility` qualification with explicit unavailable environments and safe numeric error observations. MSP/OpenAPI 3.1 and web-session protocol fixtures do not imply real hardware qualification.

### Fixed

- DHCP reconciliation handles redacted transport failures without replaying mutations. Lost acknowledgements remain `written:"unknown"` even when read-back verifies the desired state.
- Diagnostic baseline aggregate point and byte limits are enforced before nested input parsing.

## [0.10.1] - 2026-11-09

### Fixed

- Codex runtime refresh uses WebSocket framing over the existing control socket instead of sending JSONL through a raw byte relay. Added per-invocation `--codex-socket`, bounded failure reasons, real socket fixtures and optional installed-Codex acceptance coverage.

- Portal upload example includes the required picture type, validated with a live dry run.

## [0.10.0] - 2026-11-09

### Added

- Partial typed SSID configuration with preservation, redacted previews, no-op detection and read-back verification; discovery sends actual basic-config writes to the dedicated workflow.
- Discovery search recognizes network synonyms and camel-case terms while retaining exact-ID ranking and execution filters.
- Semantic bundled-API comparison with `yarn api:refresh --source <file-or-https-url>`, including referenced-schema changes, source hashes and explicit atomic adoption.
- Bounded traffic-history, RF and WAN diagnostic workflows with timestamped evidence, explicit missing metrics and truncation.
- Partial rate-limit profile updates with read-back verification and controller-scoped rollback receipts; rollback rejects drift and verifies restoration.
- Explicit MSP route scope and separate optional OAuth principal configuration.
- OpenAPI 3.1 execution with JSON Schema 2020 validation while preserving OpenAPI 3.0 behavior.
- Bounded multipart uploads and binary downloads under an operator-controlled transfer directory, with default write previews, exclusive file creation and integrity metadata.
- `diagnoseWifi` collects bounded dashboard, radio and saved-RF evidence with explicit coverage/freshness and portable, scope-matched configuration snapshots.
- Optional `MCP_TOOL_CATEGORIES` read/write scopes consistently restrict dedicated tools, discovery and generic API dispatch while intersecting the existing read-only profile.
- `getControllerCapabilities` reports controller version/mode, configured surfaces, shared catalog evidence and optional missing-field checks for one SSID, separating documentation from verified hardware support.
- Switch-port previews, target/prerequisite checks, explicit disruption-risk handling and per-port configuration verification across single and batch tools. Uncertain mutations are reconciled without replay.

### Fixed

- Request-scoped redaction masks credentials echoed in controller error messages as well as sensitive payload fields.
- Public/internal controller request pacing, bounded transient-read retries, permission-aware authentication renewal and a short rejected-credential cooldown.
- Bootstrap/configuration errors stay on stderr before transport logging is initialized. Timeout and port settings reject trailing junk, fractions and out-of-range values.
- Controller 6.3 traffic/channel/WAN health shapes and rate-limit profile ID aliases are handled without inventing missing evidence.
- Binary API authentication errors retain bounded renewal, and logs describe binary/multipart payloads without enumerating file contents.
- Wi-Fi inventory pagination accepts record bounds and cancellation instead of continuing collection after its audit deadline.
- Generic switch port PATCH calls are replaced by documented profile/PoE setters; unsupported settings are rejected before requests.
- Controller error envelopes retain safe numeric rejection codes for capability classification.

## [0.9.0] - 2026-11-08

### Added

- Execa-backed runtime commands with bounded output, process cleanup and redacted errors.
- Automatic runtime setup for Codex, Cursor and Claude Desktop, with native client configuration mappings, private backups and explicit replacement of conflicting Omada entries.
- Registered-client refresh after verified updates and rollbacks, a reconnect command, supported Codex reload requests and optional graceful desktop restarts on macOS. Refresh results identify remaining manual actions separately from runtime readiness.
- Automatic API discovery with `searchApiOperations`, `describeApiOperation`, and `executeApiOperation`, alongside existing tools. Live controller documentation is preferred; `OMADA_API_SPEC` selects automatic fallback, live-only or bundled mode.
- Bounded schema descriptions and validated JSON execution, with independent read-only enforcement, default write previews, single-page results and explicit unverified-write status. Radio, DHCP and log-notification mutations retain their dedicated tools' safeguards.
- Packaged API snapshot and repeatable `yarn smoke:discovery` read-only hardware checks.

### Fixed

- Tool and request logs redact nested credentials, private keys and sensitive query values.
- GET requests missing the MCP event-stream Accept header return the existing HTTP 406 response with one clear warning, without allocating a transport or emitting duplicate error stacks.

## [0.8.0] - 2026-11-08

### Added

- `OMADA_CA_FILE` trusts a private PEM certificate bundle while retaining certificate and hostname verification.
- `getSiteDashboard` collects bounded Wi-Fi, traffic, retry/drop, switch and PoE summaries, with explicit partial results.
- `locateDevice` blinks a single device; `setSiteLed` explicitly controls LEDs across a site.
- Weekly CI reruns dependency auditing and validation even when the repository has no new commits.

- Commander-powered `omada-runtime` CLI with command-specific help: setup, doctor, status, exact-version updates and rollback for client-managed stdio and persistent local Docker services, including adoption of existing Compose deployments.
- Release runtime archives with executable package bins and an archive/launcher MCP smoke check in CI.

### Fixed

- LAN profile updates use PATCH, and public gateway ACL operations use the documented Open API resources while preserving web API access.
- Authenticated requests no longer follow redirects, and request logging preserves special JSON property names while masking secrets.
- Client writes use setting-specific endpoints, validate all inputs before mutations, preserve unchanged rate-limit/IP settings and support previews. Partial write failures identify completed settings without automatically replaying mutations.
- Device adoption supports device credentials and firmware upgrades use the documented start endpoints.
- The deprecated `setDeviceLed` tool now reports unsupported instead of calling an undocumented endpoint; choose single-device locating or site-wide LED control explicitly.
- Executable shebang for the `omada-mcp` package bin. Managed stdio launches use the selected credential file without working-directory dotenv overrides.

## [0.7.0] - 2026-11-08

### Added

- DHCP reservation list/create/update/delete tools with strict inputs, previews, no-op detection, and bounded read-back verification. Uncertain writes are reconciled without replaying mutations.
- Site topology, VPN connection status, and saved gateway WAN speed-test results.
- Client-path and log diagnostics with explicit query windows, unavailable sections, truncation and topology staleness.
- Optional read-only tool profile and a guarded, repeatable `yarn smoke:readonly` hardware check.

- `listSwitchPorts`: paginated site-wide switch link, traffic, STP, LLDP and PoE telemetry with optional case-insensitive MAC filtering; contributor-tested on ES206GP with Controller 6.2.14.11. (@tkdpython, Paul)
- Read-only AP diagnostics: `getApRfScanResults` (non-deprecated Open API v2), `getApAfcStatus`, and `getApAvailableChannels`. These read existing telemetry without scanning or changing radio settings.

### Fixed

- Malformed, incomplete, repeated and non-advancing paginated responses now fail explicitly; DHCP verification also rejects missing or duplicated MAC evidence.
- Concurrent OAuth renewal and web/internal login races; invalidated authentication results and late failures no longer overwrite newer credentials.
- HTTP/SSE session retention is bounded by configurable idle expiry and capacity. In-flight tool calls survive idle sweeps, and resources are released on close/shutdown.
- SSE double-start failures and SDK session query routing; retry failures retain detailed controller errors.

### Changed

- Refreshed compatible runtime and development dependencies, including MCP SDK 1.32, ngrok 1.7, Biome 2.6 and Vitest 5.1, and updated transitive packages to clear known audit findings.
- Kept Node types on the supported Node 24 line and disabled automatic major Node type upgrades in Dependabot.
- Synchronized Docker authentication and tool documentation, and updated contributor automation guidance to match the current runtime and authentication modes.

## [0.6.1] - 2026-09-24

### Changed

- Upgraded to zod 4, MCP SDK 1.30, dotenv 18, TypeScript 7, vitest 5 and Biome 2.5. Tool schemas no longer use `$ref`, so clients that don't resolve references now see every field.
- Removed the unused `concurrently` dev dependency.

## [0.6.0] - 2026-09-24

First release as **realtydev/omada-mcp**: 78 tools, published to `ghcr.io/realtydev/omada-mcp`.

### Added

- Static route CRUD (`createRoute`, `updateRoute`, `deleteRoute`) and port forwarding CRUD (`createPortForward`, `updatePortForward`, `deletePortForward`) through the internal web UI API. (@JimmyMultani)
- SSID writes (`updateSsid`, `setSsidEnable`) and `updateFirewallAcl`. (@JimmyMultani)
- IDS/IPS: `getIpsSetting`, `setIpsSetting`. (@JimmyMultani)
- `updateWanPortSetting`, `listAlerts`, `getApRadios`, `setApRadio` (dry run and read-back verification), `getClientHistory`, `setLogNotifications`. (@JimmyMultani)
- `getServerInfo` reports the running version, git commit, and build time. (@JimmyMultani)
- Module and key-prefix filters for `listEvents`. (@JimmyMultani)
- Fusion gateway web-session auth via `OMADA_AUTH_MODE=web`. (@bullitt186)
- `getGatewayWanStatus`: live per-port WAN status.
- DHCP DNS servers (`dhcpns`, `priDns`, `sndDns`), gateway override, and typed custom options on `createLanNetwork` / `updateLanNetwork`.
- Opt-in WAN failover guard (`yarn wan-guard`) for Omada Link Backup false-online failures. See [docs/wan-guard.md](docs/wan-guard.md).
- Release workflow, Dependabot, contributing guide, security policy, and issue templates.

### Fixed

- The server no longer writes a dotenv banner to stdout, which corrupted the MCP stdio transport.
- `setGatewayWanConnect` now calls the `internet-state` endpoint; the old path did not exist.
- Wrong endpoint paths for `getFirmwareDetails`, `listEvents`, `listLogs`. (@JimmyMultani)
- Wrong HTTP verbs for `updateLanNetwork`, `deleteLanNetwork`, `updateFirewallSetting`. (@JimmyMultani)
- `getPortForwardingStatus` UPnP casing and `getSwitchNetworks` pagination. (@JimmyMultani)
- Internal API errors now include the HTTP status, endpoint, and controller error code. (@JimmyMultani)
- `startCableTest` is now marked destructive.
- `OMADA_TIMEOUT` now really defaults to 30 s; previously requests never timed out unless it was set.
- Web-session cookies are redacted from debug logs, and concurrent requests share a single web login.

### Changed

- Write tools reject unrecognized fields instead of silently dropping them. (@JimmyMultani) This includes nested `dhcpSettingsVO` on LAN networks, so strip read-only fields from `getLanNetworkList` output before reusing it.
- Package renamed to `@realtydev/omada-mcp`; the MCP server identifies as `omada-mcp`.
- Container image moved to `ghcr.io/realtydev/omada-mcp`, runs as the non-root `node` user, and reports its git commit.
- Tooling moved from npm to Yarn 4 (Corepack) with Node 24 pinned in `.nvmrc`. (@JimmyMultani)

## [0.5.5] and earlier

Released as [MiguelTVMS/tplink-omada-mcp](https://github.com/MiguelTVMS/tplink-omada-mcp).

[Unreleased]: https://github.com/realtydev/omada-mcp/compare/v1.5.0...HEAD
[1.5.0]: https://github.com/realtydev/omada-mcp/compare/v1.4.1...v1.5.0
[1.4.1]: https://github.com/realtydev/omada-mcp/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/realtydev/omada-mcp/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/realtydev/omada-mcp/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/realtydev/omada-mcp/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/realtydev/omada-mcp/compare/v1.0.2...v1.1.0
[1.0.2]: https://github.com/realtydev/omada-mcp/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/realtydev/omada-mcp/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/realtydev/omada-mcp/compare/v0.16.0...v1.0.0
[0.19.0]: https://github.com/realtydev/omada-mcp/compare/v0.16.0...0e885c780a14a3ad824d5a09ab9e422f00194bc9
[0.16.0]: https://github.com/realtydev/omada-mcp/compare/v0.15.1...v0.16.0
[0.9.0]: https://github.com/realtydev/omada-mcp/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/realtydev/omada-mcp/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/realtydev/omada-mcp/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/realtydev/omada-mcp/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/realtydev/omada-mcp/releases/tag/v0.6.0
