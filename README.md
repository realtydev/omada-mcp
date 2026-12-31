<div align="center">

# Omada MCP

Connect your MCP client to a TP-Link Omada controller to list devices, diagnose Wi-Fi problems and manage network settings.

[![CI](https://github.com/realtydev/omada-mcp/actions/workflows/pull-requests.yml/badge.svg)](https://github.com/realtydev/omada-mcp/actions/workflows/pull-requests.yml)
[![Release](https://img.shields.io/github/v/release/realtydev/omada-mcp?sort=semver)](https://github.com/realtydev/omada-mcp/releases)
[![Container](https://img.shields.io/badge/ghcr.io-realtydev%2Fomada--mcp-2496ED?logo=docker&logoColor=white)](https://github.com/realtydev/omada-mcp/pkgs/container/omada-mcp)
[![Node 24](https://img.shields.io/badge/node-24-339933?logo=node.js&logoColor=white)](.nvmrc)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

## Quick start

Your MCP client starts Omada MCP over stdio. You only need your Omada credentials and either Node.js 24+ or [Docker](README.Docker.md#quick-start). There is no separate dashboard service, database, Omada MCP account or background daemon to set up.

### 1. Install with Node.js

```sh
npm install -g --ignore-scripts https://github.com/realtydev/omada-mcp/releases/download/v1.5.0/realtydev-omada-mcp-1.5.0.tgz
```

### 2. Save your controller credentials

In Omada, open **Settings → Platform Integration → Open API** and create a **Client** application with read access to your sites. Save [this template](examples/omada.env.example) as `omada.env` outside your repository. Replace the URL and three credentials with values from your controller.

```dotenv
OMADA_BASE_URL=https://controller.example.com:8043
OMADA_OMADAC_ID=your-omadac-id
OMADA_CLIENT_ID=your-client-id
OMADA_CLIENT_SECRET=your-client-secret
MCP_TOOL_PROFILE=read-only
```

Keep the file private. On macOS or Linux, run `chmod 600 /absolute/path/to/omada.env`. For private certificates, add `OMADA_CA_FILE=/absolute/path/to/ca.pem`. For Fusion gateways without Open API credentials, see [web authentication](#omada-controller).

### 3. Connect your MCP client

Merge [this entry](examples/mcp.json) into a client that uses `mcpServers`, such as Claude Desktop or Cursor. Replace the file path with the absolute path to `omada.env`. If the client cannot find `omada-mcp`, use the full path to the executable.

```json
{
    "mcpServers": {
        "omada": {
            "command": "omada-mcp",
            "env": {
                "OMADA_ENV_FILE": "/absolute/path/to/omada.env"
            }
        }
    }
}
```

Restart your MCP client and ask **“Use Omada to list my sites, then show the devices at the first site.”** The client can call `listSites` to find the site ID. Set `OMADA_SITE_ID` only if you want a default site.

The example enables **read-only** access. Existing installations keep their tool permissions. The standard catalog has [129 tools](docs/tool-reference.md), including 73 in read-only mode before category filtering. To enable changes, grant the necessary controller permissions, set `MCP_TOOL_PROFILE=full` and reconnect. Writes preview by default. Review the preview before explicitly setting `dryRun:false`.

See [monitoring workflows](docs/monitoring.md) for site and client lookup, seven-day health history, incident analysis, report cards, fleet inventory and approved WAN tests.

**Prefer a smaller tool list?** Add `MCP_CATALOG_MODE=compact` to `omada.env` and reconnect. Your client sees four tools and looks up the rest on demand. [See how compact mode works](#tools).

## Optional features

| If you want to…                             | Start here                                                                                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Troubleshoot a slow connection              | Ask for `diagnoseWifi` or try a [guided prompt](docs/1.0.md#choose-a-troubleshooting-prompt).                                            |
| Explore the dashboard                       | Ask for `getNetworkDashboard` in an MCP Apps client. Other clients receive text.                                                         |
| Limit response sizes                        | Choose [summary detail, fields or page sizes](docs/1.0.md#control-response-size).                                                        |
| Track changes or manage several controllers | Opt into [local history](docs/1.0.md#follow-and-restore-a-change) or [multiple controllers](docs/1.0.md#manage-independent-controllers). |
| Share an endpoint                           | Configure [HTTP or SSE](README.Docker.md#http-server-container).                                                                         |
| Manage credentials and upgrades             | Use the [runtime CLI](docs/runtime.md) for client setup, checks, updates and rollback.                                                   |

<details>
<summary>Try the dashboard without a controller</summary>

After installing the Node.js package, run `omada-runtime demo --html studio.html` and open the file locally. The [demo guide](docs/1.0.md#start-with-the-demo) includes a fictional network and offline MCP sessions.

</details>

## Tools

Browse the [tool reference](docs/tool-reference.md) for every argument, access level and structured result. The default `standard` mode exposes individual tools. In `compact` mode, the client uses four tools with the same permissions, validation and previews.

1. Call `searchTools` with `{"query":"slow wifi","detail":"concise"}`. Results include tool names and access hints. Omit `detail` to include descriptions.
2. Call `describeTool` with `{"name":"diagnoseWifi"}` to see the exact input schema and any declared output schema.
3. Call `callTool` with `{"name":"diagnoseWifi","arguments":{"siteId":"YOUR_SITE_ID"}}`. If MSP routing requires a customer, include `customerId` inside `arguments`.

To browse, omit `query` and pass each returned `nextOffset` as `offset` until the field disappears. Use `getServerCapabilities` to check the enabled count and write exposure.

### Workflows and compatibility

- [Network diagnostics](docs/network-workflows.md), [comparisons](docs/diagnostic-comparisons.md), [PoE reporting](docs/poe-reporting.md) and [switch port coverage](docs/switch-port-coverage.md)
- [Controller API discovery](docs/api-discovery.md), [MSP customers](docs/msp.md) and [file transfers](docs/file-transfers.md)
- [Managed writes and recovery](docs/managed-workflows.md), [internal session recovery](docs/session-recovery.md) and [hardware validation](docs/compatibility-validation.md)

**Port forwarding.** `createPortForward` reads the existing rules before applying a change. When `written:true` confirms the controller accepted the write, check `verification.status`. Only a unique verified match includes `ruleId` and `rule`. [Check the site's rules before retrying](docs/managed-workflows.md#port-forwarding) to avoid duplicates.

Use `executeApiOperation` to preview changes and check the reported configuration after applying them.

- [PoE schedules](docs/managed-workflows.md#poe-scheduling) support creation, updates and deletion. Assigning a port requires a valid time range and PoE support.
- [Dynamic DNS and one-to-one NAT](docs/managed-workflows.md#dynamic-dns-and-one-to-one-nat) cover credential handling and static WAN checks.
- [Site-to-site VPNs](docs/managed-workflows.md#site-to-site-vpns-v2) support manual WireGuard/IPSec and automatic provisioning. Deletion checks both site-to-site and client-to-site inventories. Older controllers can use [legacy WireGuard interfaces and peers](docs/managed-workflows.md#wireguard-interfaces-and-peers).
- [Client-to-site VPNs](docs/managed-workflows.md#client-to-site-vpns-v2) cover WireGuard/OpenVPN servers and outbound clients, including imported configurations. Remove associated users or clients before deleting a server.

## Configuration

### Omada Controller

| Variable                   | Required   | Default       | Description                                                                |
| -------------------------- | ---------- | ------------- | -------------------------------------------------------------------------- |
| `OMADA_BASE_URL`           | Yes        | -             | Omada controller URL                                                       |
| `OMADA_AUTH_MODE`          | No         | `oauth`       | `oauth` for OAuth, `web` for Fusion, `api-key` for static keys             |
| `OMADA_OPENAPI_API_KEY`    | API key    | -             | Raw Open API key from a controller that supports static keys (6.4+)        |
| `OMADA_CLIENT_ID`          | OAuth mode | -             | OAuth client ID                                                            |
| `OMADA_CLIENT_SECRET`      | OAuth mode | -             | OAuth client secret                                                        |
| `OMADA_OMADAC_ID`          | Yes        | -             | Controller ID (omadacId)                                                   |
| `OMADA_MSP_ID`             | No         | —             | MSP ID for discovery and optional customer routing ([MSP](docs/msp.md))    |
| `OMADA_AUTH_ID`            | No         | Controller ID | OAuth login principal; also used for web login when MSP routing is enabled |
| `OMADA_MSP_CUSTOMERS`      | No         | Unset         | Opt in with exact customer IDs or explicit `all`                           |
| `OMADA_SITE_ID`            | No         | -             | Default site ID                                                            |
| `OMADA_WEB_USERNAME`       | Web mode   | -             | Omada web UI username                                                      |
| `OMADA_WEB_PASSWORD`       | Web mode   | -             | Omada web UI password                                                      |
| `OMADA_STRICT_SSL`         | No         | `true`        | SSL certificate and hostname verification                                  |
| `OMADA_CA_FILE`            | No         | —             | PEM CA file/bundle added to default trust; requires strict SSL             |
| `OMADA_API_SPEC`           | No         | `auto`        | Verified cache or packaged catalog. Also accepts `bundled` and `live`.     |
| `OMADA_TRANSFER_DIR`       | No         | Disabled      | Existing private directory for file transfers                              |
| `OMADA_MAX_TRANSFER_BYTES` | No         | `16777216`    | Maximum combined upload bytes or download size, up to 64 MiB               |
| `OMADA_TIMEOUT`            | No         | `30000`       | Request timeout (ms)                                                       |

**Controller memory** — Default discovery uses a firmware-checked cache or the packaged catalog. Live documentation generation can exhaust controller memory. Set `OMADA_API_SPEC=bundled` to disable live refresh entirely. [How to check the source and refresh safely](docs/api-discovery.md#discovery-diagnostics-and-refresh).

On a controller that offers static API keys, set `OMADA_AUTH_MODE=api-key`, keep the controller URL and `OMADA_OMADAC_ID`, and set `OMADA_OPENAPI_API_KEY` to the raw `AK-…` value in your private environment file. Omit the OAuth client ID and secret. The server adds the Bearer prefix and uses the key only for Open API calls. Rotate the key on the controller and restart the server to load its replacement. Internal web operations still need separate web credentials.

For Fusion gateways that do not expose Platform Integration OAuth credentials, set `OMADA_AUTH_MODE=web` and provide `OMADA_WEB_USERNAME` / `OMADA_WEB_PASSWORD`. The server logs in through `/{omadacId}/api/v2/login` and uses that session for Open API requests. If Fusion returns `errorCode: -1200`, the server can sign in again and retry once. [Fusion session evidence](docs/compatibility-validation.md#expired-fusion-sessions) covers logout and invalid session credentials. Natural idle expiry remains unconfirmed.

Tools for internal controller features, including routes, port forwarding and some firewall rules, may also need `OMADA_WEB_USERNAME` and `OMADA_WEB_PASSWORD` alongside OAuth.

### MCP Server

| Variable                           | Required | Default     | Description                                                                  |
| ---------------------------------- | -------- | ----------- | ---------------------------------------------------------------------------- |
| `MCP_SERVER_LOG_LEVEL`             | No       | `info`      | `debug`, `info`, `warn`, `error`, `silent`                                   |
| `MCP_SERVER_LOG_FORMAT`            | No       | `plain`     | `plain`, `json`, `gcp-json`                                                  |
| `MCP_SERVER_USE_HTTP`              | No       | `false`     | Enable HTTP transport                                                        |
| `MCP_TOOL_PROFILE`                 | No       | `full`      | `full` or `read-only`; read-only excludes writes and generic calls           |
| `MCP_CATALOG_MODE`                 | No       | `standard`  | Use `compact` to look up tools on demand                                     |
| `MCP_TOOL_CATEGORIES`              | No       | —           | Optional category permissions, e.g. `all:r,wireless:rw`; see scoped profiles |
| `MCP_HTTP_SESSION_IDLE_TIMEOUT_MS` | No       | `1800000`   | Idle session lifetime; positive integer milliseconds                         |
| `MCP_HTTP_MAX_SESSIONS`            | No       | `100`       | Maximum retained and initializing HTTP/SSE sessions                          |
| `MCP_SERVER_STATEFUL`              | No       | `false`     | Stateful sessions                                                            |
| `MCP_HTTP_PORT`                    | No       | `3000`      | HTTP port                                                                    |
| `MCP_HTTP_TRANSPORT`               | No       | `stream`    | `stream` or `sse`                                                            |
| `MCP_HTTP_BIND_ADDR`               | No       | `127.0.0.1` | Bind address                                                                 |

## Reliability and tool exposure

<details>
<summary>Session handling, write verification and hardware limits</summary>

Concurrent requests share OAuth renewal and web/internal logins. Responses from an invalidated login cannot overwrite newer credentials, and a late authentication error cannot clear a newer token. Authentication retries are bounded and retain controller error details.

Controller requests share pacing across the public and internal APIs. GET/HEAD requests can retry transient failures twice within the request timeout, respecting bounded `Retry-After` delays; mutations are not retried for transient failures. Forbidden operations preserve the valid session, while explicit expiry still renews it. Rejected credentials enter a short cooldown to reduce repeated failed logins.

`updateSsid` accepts partial basic-configuration fields and preserves required settings and nested security fields from the current SSID. Use `dryRun:true` to preview redacted changes. MCP calls default to preview; set `dryRun:false` explicitly to apply. Inspect `verification.status`, `unexpectedChanges` and `unverifiedPreservedFields`; masked preserved values are identified explicitly. `written:"unknown"` means the write response was lost and the outcome was reconciled with reads without replaying the write. If the controller masks an existing WPA-Personal key, provide its actual value before applying a preserving update. Detected configuration drift stops the write; concurrent edits after the final read remain possible because conditional writes are not established.

Some controller detail responses omit required update fields such as `mloEnable`. Supply those fields explicitly; the tool does not infer a disabled setting from missing data. If readback also omits a requested field, verification reports `unknown`. Guarded live validation confirmed preview behavior with an explicit MLO value; no SSID changes were applied.

Switch-port tools provide previews, preflight checks and per-port configuration readback. PoE requires affirmative support evidence and an enabled override; explicit disruption risks require caller intent. See [switch safety](docs/switch-safety.md) for blockers, unknown evidence and supported settings. [Controller capabilities](docs/controller-capabilities.md) separates metadata, API documentation and one optional SSID sample from verified hardware support.

Set `MCP_TOOL_PROFILE=read-only` to expose read tools and diagnostics while excluding writes and `genericApiCall`. The default `full` profile preserves the full tool catalogue. The profile controls exposed operations; controller credentials and permissions still determine API access.

Use `MCP_TOOL_CATEGORIES=all:r,wireless:rw` to read across known categories and allow wireless writes only. Category-specific permissions, the global read-only profile and per-server restrictions intersect across dedicated tools, discovery and raw API calls. Invalid/empty scopes and unclassified routes fail closed. See [scoped tool profiles](docs/scoped-tools.md).

`diagnoseWifi` collects bounded dashboard, radio and saved-RF evidence without starting scans. Save its `snapshot` and pass it as `baseline` for a scope-matched configuration comparison. Missing data is explicit; unchanged configuration does not establish good performance. See [Wi-Fi audit](docs/wifi-audit.md).

HTTP/SSE sessions default to a 30-minute idle timeout (`MCP_HTTP_SESSION_IDLE_TIMEOUT_MS=1800000`) and a limit of 100 sessions (`MCP_HTTP_MAX_SESSIONS=100`). Capacity includes sessions being initialized. Full capacity returns HTTP 503 with a retry hint. Active tool calls are protected from idle expiry; keeping an event stream open alone does not keep a session alive. SSE accepts the SDK's `sessionId` query parameter as well as the legacy session header.

`getSiteDashboard` defaults to the last hour and accepts epoch-second `start`/`end` windows up to 24 hours. PoE is a current snapshot. Results cap each device list at 50 and mark truncation or unavailable sections explicitly. The dashboard omits wireless charts. Set `includePoePorts:true` for bounded per-port PoE readings and reported switch headroom. The controller reports Wi-Fi traffic in KB, per-device traffic in MB, switch traffic in bytes and PoE in watts.

Use `getClient` with a MAC address in `clientId` to read settings for a known client, even when offline. Dashes, colons and unseparated hex are accepted. A client ID requires a matching entry in the connected client list.

Use `listSwitchPortNetworks` for native, tagged and untagged VLAN membership on switch ports and link aggregation groups. For interface status, use `getSwitchNetworks`. To preview an interface change, pass `switchMac` and `data.applyList` to `setSwitchNetworks`. Each entry needs the network `id`, numeric `vlan` and desired boolean `status`. Management VLAN changes are refused. Review the preview before setting `dryRun` to `false` and check `verification.status` afterward.

Tool results mask recognized credential fields in JSON text and structured responses. Omit masked fields from updates or supply the intended credential through a trusted channel. Requests containing `[redacted]` placeholders are rejected before submission.

On controller 6.x, if recent activity is missing from `listEvents` or `getClientHistory`, try `getClientTimeline` with a single `clientMac`. It defaults to the last 24 hours. An empty timeline only means the controller returned no matching records.

Topology is the controller's discovered view and can omit unmanaged hops. Client diagnostics report unavailable sections, topology age, and unresolved paths explicitly. Log diagnostics return bounded samples and identify truncation; an incomplete result is not a clean bill of health. VPN `s2s`, `server`, and `client` queries require a controller protocol code in `vpnType` (for example, IPsec site-to-site uses `2`). Saved speed results may be absent until a test has been run separately. These new reads and DHCP reservation CRUD were validated on OC200 / Controller 6.3.0.45 with an ER8411. The DHCP test used a disabled synthetic reservation and verified its removal. VPN status was validated with empty connection tables; no VPN configuration was created.

</details>

## WAN failover guard

Omada's Link Backup can stay stuck on a dead primary WAN when the cable modem hands the gateway a private fallback lease (e.g. `192.168.100.10`) and Online Detection keeps calling it "online". The optional guard polls `getGatewayWanStatus` and software-disconnects only the primary port after consecutive fallback observations, so Link Backup takes over.

```bash
OMADA_WAN_GUARD_ENABLED=true OMADA_WAN_GUARD_GATEWAY_MAC=AA-BB-CC-DD-EE-FF yarn wan-guard
```

It is disabled and dry-run by default. Read [docs/wan-guard.md](docs/wan-guard.md) for configuration, testing, and where to host it.

## Safety

This server can change live network configuration. Some good habits:

- Give the MCP client an Open API app scoped to what you need; use a **viewer** role if you only want read tools.
- Keep `OMADA_STRICT_SSL=true`. For a private CA or self-signed controller, set `OMADA_CA_FILE` to its trusted PEM certificate/bundle. Requests do not follow redirects; configure the controller's final URL directly.
- Leave `MCP_HTTP_BIND_ADDR` at `127.0.0.1` unless you put the HTTP server behind authentication. The MCP endpoint itself is unauthenticated.
- Ask your assistant to use dry runs where available, and to read settings back after writes.

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Development

To run from source, clone the repository and point your MCP client at `node` with `/absolute/path/to/omada-mcp/dist/index.js` as its argument. Keep the same `OMADA_ENV_FILE` setting.

Requires Node 24 (see `.nvmrc`, use `nvm use`) and [Yarn 4](https://yarnpkg.com/) via Corepack (`corepack enable`).

```bash
yarn install
yarn dev          # Live reload via tsx
yarn build        # Compile TypeScript
yarn check        # Lint + type check
yarn start        # Run compiled server (stdio)
```

### Read-only hardware smoke test

After `yarn build`, run `yarn smoke:readonly` with your local controller configuration. It exercises real MCP calls, reports counts and capability status without printing device identifiers or credentials, and blocks configuration writes at the HTTP boundary. Authentication is the only permitted POST. It also blocks cross-origin requests and redirects. Exit codes: `0` passed, `1` failed, `2` a capability was unavailable. It does not start RF scans or speed tests.

### Docker

```bash
yarn docker:build   # Build image
yarn docker:run     # Run with .env file
```

### Restarting after a change

For stdio transport, each session's MCP client spawns its own server subprocess when it connects,
and that process keeps running whatever code it loaded at that point. Rebuilding `dist/` on disk
(`yarn build`) does **not** affect an already-connected session — only a fresh connection picks up
the new build. After merging a change and rebuilding:

1. Restart/reconnect each MCP session that talks to this server (e.g. `/mcp` in Claude Code, or
   start a new session).
2. Call the `getServerInfo` tool and check `gitCommit` against the commit you expect to be running,
   before relying on any new or changed tool behavior — especially anything billed as dry-run or
   safe-by-default. A session that skips this can silently keep running stale code that ignores a
   safety parameter it doesn't know about yet.

## Feature direction

Native health/incident and LLDP evidence enrich the existing network/client diagnoses; [wireless security diagnostics](docs/wireless-security.md) compose saved rogue-AP, WIDS and site-threat reads. See [health and LLDP evidence](docs/health-diagnostics.md) for collection limits and identity qualification.

[Omada 6.3 release notes](https://static.tp-link.com/upload/software/2026/202609/20260904/Omada%20Software%20Controller%20v6.3.0%20Release%20Note.pdf) introduce incident detection, wired-client health, and richer wireless health metrics. Useful next additions are:

- Broader client-path evidence where compatible hardware exposes reliable identities; LLDP observations alone do not prove a complete physical path.
- Broader configuration previews and read-back verification, extending the existing radio dry-run pattern one operation at a time.

These are follow-up concepts, not advertised tools.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for the dev setup and conventions. Much of this codebase is written with AI assistance (Claude Code) under human review.

## Authors & Contributors

Omada MCP is an independent project developed and maintained by [Alex Gibson (@realtydev)](https://github.com/realtydev) and contributors.

- [@JimmyMultani](https://github.com/JimmyMultani) contributed route and port-forward management, verified port-forward creation, WAN address guidance, SSID and AP radio writes, IDS/IPS, alerts, client history, `getServerInfo`, strict write validation and endpoint fixes.
- [@bullitt186](https://github.com/bullitt186) contributed Fusion gateway web authentication and session renewal, including the live Fusion 2.5G response used in the regression tests.

## Acknowledgments

Omada MCP evolved from [tplink-omada-mcp](https://github.com/MiguelTVMS/tplink-omada-mcp), created by [João Miguel Tabosa Vaz Marques Silva](https://github.com/MiguelTVMS).

## License

[MIT](LICENSE)
