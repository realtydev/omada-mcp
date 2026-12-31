# Omada MCP for Docker

Run Omada MCP over stdio on Linux AMD64 or ARM64. Your client starts a container for the session. Docker removes it when the process exits. No port mapping or separate service is needed.

## Quick Start

In Omada, open **Settings → Platform Integration → Open API** and create a **Client** application with read access to your sites. Save [this template](examples/omada.env.example) as `omada.env` outside your repository. Replace the URL and three credentials with values from your controller.

```dotenv
OMADA_BASE_URL=https://controller.example.com:8043
OMADA_OMADAC_ID=your-omadac-id
OMADA_CLIENT_ID=your-client-id
OMADA_CLIENT_SECRET=your-client-secret
MCP_TOOL_PROFILE=read-only
```

Keep the file private. On macOS or Linux, run `chmod 600 /absolute/path/to/omada.env`. If your controller uses a private certificate authority, [configure its CA bundle](#omada-controller).

Merge [this entry](examples/mcp.docker.json) into your MCP client configuration. Replace the path with the absolute path to your file. Keep `-i` so the client can send requests over stdin.

The read-only mount lets Omada MCP parse the file with the same dotenv rules as Node.js. Docker's `--env-file` can retain quotation marks in passwords. If inventory works but topology fails, check the web credentials and use the mount below. The container runs as UID 1000. On Linux, ensure that user can read the file while keeping it private.

```json
{
    "mcpServers": {
        "omada": {
            "command": "docker",
            "args": [
                "run",
                "--rm",
                "-i",
                "--mount",
                "type=bind,src=/absolute/path/to/omada.env,dst=/run/omada.env,readonly",
                "-e",
                "OMADA_ENV_FILE=/run/omada.env",
                "ghcr.io/realtydev/omada-mcp:1.5.0"
            ]
        }
    }
}
```

Restart your MCP client and ask **“Use Omada to list my sites, then show the devices at the first site.”** The client can call `listSites` to find the site ID. Set `OMADA_SITE_ID` only if you want a default site.

The example enables **read-only** access. Existing installations keep their tool permissions. The standard catalog has [129 tools](docs/tool-reference.md), including 73 in read-only mode before category filtering. To enable changes, grant the necessary controller permissions, set `MCP_TOOL_PROFILE=full` and reconnect. Writes preview by default. Review the preview before explicitly setting `dryRun:false`. Set `MCP_CATALOG_MODE=compact` to [look up tools on demand](#tools).

See [monitoring workflows](docs/monitoring.md) for site and client lookup, seven-day health history, incident analysis, report cards, fleet inventory and approved WAN tests.

For Claude Desktop, edit `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS or `%APPDATA%\Claude\claude_desktop_config.json` on Windows.

For Claude Code, register the same command directly.

```sh
claude mcp add omada -- docker run --rm -i --mount type=bind,src=/absolute/path/to/omada.env,dst=/run/omada.env,readonly -e OMADA_ENV_FILE=/run/omada.env ghcr.io/realtydev/omada-mcp:1.5.0
```

## Verify a signed release

For releases that include a signed image digest, use the digest and Git tag from the release notes. From the corresponding source checkout, run the following with Cosign 3, Docker Buildx and jq installed.

```sh
bash scripts/verify-image.sh "ghcr.io/realtydev/omada-mcp@${DIGEST}" "refs/tags/${TAG}"
```

Set `DIGEST` to the full `sha256:…` digest and `TAG` to the release tag including its leading `v`. The script checks the signature against this repository's release workflow and exact Git ref, then checks the signed index for SPDX software bills of materials and SLSA provenance for both AMD64 and ARM64. Use the verified digest in place of a mutable tag when running the image.

## Optional features

### Demo and dashboard

Try a fictional network without credentials.

```sh
docker run --rm ghcr.io/realtydev/omada-mcp:1.5.0 node dist/runtime.js demo
```

For the interactive dashboard, use the [demo](docs/1.0.md#start-with-the-demo) in an MCP Apps client. Append `node dist/runtime.js demo --stdio` after the image name and remove the four arguments starting with `--mount` through `OMADA_ENV_FILE=/run/omada.env`.

### Runtime management

The [runtime CLI](docs/runtime.md) can configure clients, manage a persistent Docker service and verify updates and rollbacks.

### HTTP Server Container

```bash
docker run -d \
  --mount type=bind,src=/absolute/path/to/omada.env,dst=/run/omada.env,readonly -e OMADA_ENV_FILE=/run/omada.env \
  -e MCP_SERVER_USE_HTTP=true \
  -e MCP_HTTP_BIND_ADDR=0.0.0.0 \
  -p 127.0.0.1:3000:3000 \
  ghcr.io/realtydev/omada-mcp:latest
```

The HTTP server will be available at `http://localhost:3000/mcp` (stream transport) or `http://localhost:3000/sse` (SSE transport).

## Configuration

The MCP server reads its configuration from environment variables.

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
| `OMADA_CA_FILE`            | No         | —             | PEM CA bundle path inside the container; requires strict SSL               |
| `OMADA_API_SPEC`           | No         | `auto`        | Verified cache or packaged catalog. Also accepts `bundled` and `live`.     |
| `OMADA_TRANSFER_DIR`       | No         | Disabled      | Existing private directory for file transfers                              |
| `OMADA_MAX_TRANSFER_BYTES` | No         | `16777216`    | Maximum combined upload bytes or download size, up to 64 MiB               |
| `OMADA_TIMEOUT`            | No         | `30000`       | Request timeout (ms)                                                       |

**Controller memory** — Default discovery uses a firmware-checked cache or the packaged catalog. Live documentation generation can exhaust controller memory. Set `OMADA_API_SPEC=bundled` to disable live refresh entirely. [How to check the source and refresh safely](docs/api-discovery.md#discovery-diagnostics-and-refresh).

On a controller that offers static API keys, set `OMADA_AUTH_MODE=api-key`, keep the controller URL and `OMADA_OMADAC_ID`, and set `OMADA_OPENAPI_API_KEY` to the raw `AK-…` value in your private environment file. Omit the OAuth client ID and secret. The server adds the Bearer prefix and uses the key only for Open API calls. Rotate the key on the controller and restart the server to load its replacement. Internal web operations still need separate web credentials.

For Fusion gateways that do not expose Platform Integration OAuth credentials, set `OMADA_AUTH_MODE=web` and provide `OMADA_WEB_USERNAME` / `OMADA_WEB_PASSWORD`. The server logs in through `/{omadacId}/api/v2/login` and uses that session for Open API requests. If Fusion returns `errorCode: -1200`, the server can sign in again and retry once. [Fusion session evidence](docs/compatibility-validation.md#expired-fusion-sessions) covers logout and invalid session credentials. Natural idle expiry remains unconfirmed.

For a private CA, mount its certificate bundle read-only (for example, `-v /path/controller-ca.pem:/certs/controller-ca.pem:ro`) and set `OMADA_CA_FILE=/certs/controller-ca.pem`. Keep `OMADA_STRICT_SSL=true`. Configure the final controller URL directly; authenticated requests do not follow redirects.

### MCP Generic Server Configuration

| Variable                           | Required | Default    | Description                                                                     |
| ---------------------------------- | -------- | ---------- | ------------------------------------------------------------------------------- |
| `MCP_SERVER_LOG_LEVEL`             | No       | `info`     | Logging verbosity (`debug`, `info`, `warn`, `error`, `silent`)                  |
| `MCP_SERVER_LOG_FORMAT`            | No       | `plain`    | Log output format (`plain`, `json`, or `gcp-json`)                              |
| `MCP_SERVER_USE_HTTP`              | No       | `false`    | Start HTTP server instead of stdio                                              |
| `MCP_TOOL_PROFILE`                 | No       | `full`     | `full` or `read-only`; excludes writes and generic calls in read-only           |
| `MCP_TOOL_CATEGORIES`              | No       | —          | Optional category permissions, e.g. `all:r,wireless:rw`                         |
| `MCP_CATALOG_MODE`                 | No       | `standard` | `standard` or `compact`; compact exposes four tools using the existing handlers |
| `MCP_HTTP_SESSION_IDLE_TIMEOUT_MS` | No       | `1800000`  | Positive integer idle session lifetime in milliseconds                          |
| `MCP_HTTP_MAX_SESSIONS`            | No       | `100`      | Maximum retained and initializing HTTP/SSE sessions                             |
| `MCP_SERVER_STATEFUL`              | No       | `false`    | Maintain stateful sessions per client                                           |

### MCP Server HTTP Configuration

These variables are only used when `MCP_SERVER_USE_HTTP=true`:

| Variable                      | Required | Default                | Description                                                                             |
| ----------------------------- | -------- | ---------------------- | --------------------------------------------------------------------------------------- |
| `MCP_HTTP_PORT`               | No       | `3000`                 | Port for the HTTP server                                                                |
| `MCP_HTTP_TRANSPORT`          | No       | `stream`               | Transport protocol (`stream` or `sse`). See [Transport Protocols](#transport-protocols) |
| `MCP_HTTP_BIND_ADDR`          | No       | `127.0.0.1`            | Bind address (IPv4/IPv6). Use adapter IP address to expose to the network.              |
| `MCP_HTTP_PATH`               | No       | `/mcp` or `/sse`*      | Base path for MCP endpoints (*depends on transport)                                     |
| `MCP_HTTP_ENABLE_HEALTHCHECK` | No       | `true`                 | Enable a healthcheck endpoint                                                           |
| `MCP_HTTP_HEALTHCHECK_PATH`   | No       | `/healthz`             | Path for the healthcheck endpoint                                                       |
| `MCP_HTTP_ALLOW_CORS`         | No       | `true`                 | Enable CORS for the HTTP server                                                         |
| `MCP_HTTP_ALLOWED_ORIGINS`    | No       | `127.0.0.1, localhost` | Comma-separated list of allowed origins. Use `*` to allow all (dev only)                |
| `MCP_HTTP_NGROK_ENABLED`      | No       | `false`                | Use ngrok to expose the HTTP server publicly                                            |
| `MCP_HTTP_NGROK_AUTH_TOKEN`   | No       | -                      | Ngrok auth token (required if `MCP_HTTP_NGROK_ENABLED=true`)                            |

Create a `.env` file or export the variables before launching the container.

## Transport Protocols

The MCP server supports two HTTP transport protocols:

### Streamable HTTP (Default)

The **Streamable HTTP** transport implements the [MCP protocol version 2025-03-26](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#http-with-sse). This is the recommended transport for new integrations.

```bash
docker run -d \
  --mount "type=bind,src=$PWD/.env,dst=/run/omada.env,readonly" -e OMADA_ENV_FILE=/run/omada.env \
  -e MCP_SERVER_USE_HTTP=true \
  -e MCP_HTTP_TRANSPORT=stream \
  -e MCP_HTTP_BIND_ADDR=0.0.0.0 \
  -p 127.0.0.1:3000:3000 \
  ghcr.io/realtydev/omada-mcp:latest
```

Features:

- Single endpoint for all operations (GET, POST, DELETE)
- Server-Sent Events for streaming responses
- Built-in session management with cryptographic session IDs
- Support for stateless mode when needed

The Streamable HTTP endpoint defaults to `/mcp` and handles:

- `GET /mcp` - Establish SSE stream and initialize session
- `POST /mcp` - Send JSON-RPC messages
- `DELETE /mcp` - Terminate session

### HTTP with SSE (Legacy)

The **HTTP+SSE** transport implements the [MCP protocol version 2024-11-05](https://modelcontextprotocol.io/specification/2024-11-05/basic/transports#http-with-sse). This transport is provided for backward compatibility with older MCP clients.

```bash
docker run -d \
  --mount "type=bind,src=$PWD/.env,dst=/run/omada.env,readonly" -e OMADA_ENV_FILE=/run/omada.env \
  -e MCP_SERVER_USE_HTTP=true \
  -e MCP_HTTP_TRANSPORT=sse \
  -e MCP_HTTP_BIND_ADDR=0.0.0.0 \
  -p 127.0.0.1:3000:3000 \
  ghcr.io/realtydev/omada-mcp:latest
```

Features:

- Separate endpoints for SSE stream and POST messages
- Compatible with older MCP client implementations

The SSE transport uses two endpoints:

- `GET /sse` - Establish SSE connection
- `POST /messages` - Send JSON-RPC messages

### Security Considerations

Both transports implement DNS rebinding protection:

- **Origin Validation**: The server validates the `Origin` header on all incoming connections. Configure allowed origins with `MCP_HTTP_ALLOWED_ORIGINS` (default: `127.0.0.1, localhost`). Use `*` to allow all origins (development only, not recommended for production).
- **Network Binding**: The server binds to `127.0.0.1` by default, restricting access to localhost only. Set `MCP_HTTP_BIND_ADDR=0.0.0.0` to expose the server to your network (not recommended for production without additional security measures).

For more information on the MCP protocol and transports, see the [Model Context Protocol documentation](https://modelcontextprotocol.io/).

### Using ngrok

To share the local server with remote tooling, you can use ngrok to expose the HTTP server publicly. This works with **both stream and SSE transports**.

**Built-in ngrok support**

```bash
docker run -d \
  --mount "type=bind,src=$PWD/.env,dst=/run/omada.env,readonly" -e OMADA_ENV_FILE=/run/omada.env \
  -e MCP_SERVER_USE_HTTP=true \
  -e MCP_HTTP_BIND_ADDR=0.0.0.0 \
  -e MCP_HTTP_NGROK_ENABLED=true \
  -e MCP_HTTP_NGROK_AUTH_TOKEN=your-ngrok-auth-token \
  -p 127.0.0.1:3000:3000 \
  ghcr.io/realtydev/omada-mcp:latest
```

The server will automatically establish an ngrok tunnel and log the public URL.

If an intermediary strips the `Mcp-Session-Id` header, set `MCP_SERVER_STATEFUL=false` to disable server-managed sessions and allow stateless requests.

## Tools

The [tool reference](docs/tool-reference.md) lists arguments, access levels and structured results by domain. Standard mode exposes individual tools. For a smaller initial list, set `MCP_CATALOG_MODE=compact` and reconnect. Both modes use the same permissions, argument validation and write previews.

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

## Reliability and tool exposure

Concurrent requests share OAuth renewal and web/internal logins. Responses from an invalidated login cannot overwrite newer credentials, and a late authentication error cannot clear a newer token. Authentication retries are bounded and retain controller error details.

Set `MCP_TOOL_PROFILE=read-only` to expose read tools and diagnostics while excluding writes and `genericApiCall`. The default `full` profile preserves the full tool catalogue. The profile controls exposed operations; controller credentials and permissions still determine API access.

All MCP mutations now preview by default; pass `dryRun:false` explicitly to apply. Set `MCP_CATALOG_MODE=compact` and recreate the container to use the four-tool catalog. Guarded backup, SSID/WLAN lifecycle and policy-route workflows reuse API discovery. Controller/site restore requires explicit `recovery` permission. See [managed workflows and migration](docs/managed-workflows.md) for behavior and limits.

HTTP/SSE sessions default to a 30-minute idle timeout (`MCP_HTTP_SESSION_IDLE_TIMEOUT_MS=1800000`) and a limit of 100 sessions (`MCP_HTTP_MAX_SESSIONS=100`). Capacity includes sessions being initialized. Full capacity returns HTTP 503 with a retry hint. Active tool calls are protected from idle expiry; keeping an event stream open alone does not keep a session alive. SSE accepts the SDK's `sessionId` query parameter as well as the legacy session header.

`getSiteDashboard` defaults to the last hour and accepts epoch-second `start`/`end` windows up to 24 hours. PoE is a current snapshot. Results cap each device list at 50 and mark truncation or unavailable sections explicitly. The dashboard omits wireless charts. Set `includePoePorts:true` for bounded per-port PoE readings and reported switch headroom. The controller reports Wi-Fi traffic in KB, per-device traffic in MB, switch traffic in bytes and PoE in watts.

Use `getClient` with a MAC address in `clientId` to read settings for a known client, even when offline. Dashes, colons and unseparated hex are accepted. A client ID requires a matching entry in the connected client list.

Use `listSwitchPortNetworks` for native, tagged and untagged VLAN membership on switch ports and link aggregation groups. For interface status, use `getSwitchNetworks`. To preview an interface change, pass `switchMac` and `data.applyList` to `setSwitchNetworks`. Each entry needs the network `id`, numeric `vlan` and desired boolean `status`. Management VLAN changes are refused. Review the preview before setting `dryRun` to `false` and check `verification.status` afterward.

Tool results mask recognized credential fields in JSON text and structured responses. Omit masked fields from updates or supply the intended credential through a trusted channel. Requests containing `[redacted]` placeholders are rejected before submission.

On controller 6.x, if recent activity is missing from `listEvents` or `getClientHistory`, try `getClientTimeline` with a single `clientMac`. It defaults to the last 24 hours. An empty timeline only means the controller returned no matching records.

Topology is the controller's discovered view and can omit unmanaged hops. Client diagnostics report unavailable sections, topology age, and unresolved paths explicitly. Log diagnostics return bounded samples and identify truncation; an incomplete result is not a clean bill of health. VPN `s2s`, `server`, and `client` queries require a controller protocol code in `vpnType` (for example, IPsec site-to-site uses `2`). Saved speed results may be absent until a test has been run separately. These new reads and DHCP reservation CRUD were validated on OC200 / Controller 6.3.0.45 with an ER8411. The DHCP test used a disabled synthetic reservation and verified its removal. VPN status was validated with empty connection tables; no VPN configuration was created.

## Contributing

Want to help improve this project? Contributions are welcome! Visit our GitHub repository to report issues, suggest features, or submit pull requests:

**https://github.com/realtydev/omada-mcp**

## License

This project is licensed under the [MIT License](https://github.com/realtydev/omada-mcp/blob/main/LICENSE).
