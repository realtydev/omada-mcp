# Controller compatibility qualification

Compatibility has two separate forms of evidence: controlled protocol/schema fixtures, and reads against a real controller. A passing fixture does not establish device support.

## Repeatable hardware checks

From a repository checkout, install the locked dependencies and run `yarn build`. Keep credentials in a private local file and select it explicitly:

```sh
OMADA_ENV_FILE=/private/path/controller.env yarn smoke:compatibility --expect classic
OMADA_ENV_FILE=/private/path/msp.env yarn smoke:compatibility --expect msp
OMADA_ENV_FILE=/private/path/fusion.env yarn smoke:compatibility --expect fusion
OMADA_ENV_FILE=/private/path/controller31.env yarn smoke:compatibility --expect openapi31
```

Repeat `--expect` to require multiple surfaces. The runner forces the global read-only profile and installs a request guard before constructing the client. It permits only reads and the exact authentication POST endpoints on the configured controller; redirects remain disabled. It never starts scans, speed tests, firmware operations or configuration changes. Existing category restrictions remain in force.

Output includes counts, observed mode, source, bounded HTTP/numeric controller error codes and explicit untested reasons. It excludes identifiers, URLs, credentials, raw messages and response bodies. Exit 0 means the requested checks passed, 1 means validation/request failure, and 2 means the required environment or specification was unavailable. A missing environment must not be reported as a pass.

`msp` requires configured `OMADA_MSP_ID` and a successful schema-validated read through an MSP site-list route. OAuth principal (`OMADA_AUTH_ID`), customer/controller context and MSP route context remain separate. Category-scoped configurations need `msp:r` or an appropriate `all` fallback.

`openapi31` requires a live OpenAPI 3.1 specification and a successful schema-validated site read. A 3.0 bundled fallback does not qualify.

`fusion` means the operator supplied a Fusion test environment and the web-authenticated read succeeded. The command tests that authentication/read workflow, not the device's marketing identity or expired-session recovery. It does not force another user's session to expire.

## Expired Fusion sessions

A Fusion 2.5G (firmware 1.0.30, controller 6.3.14.1) answers Open API requests without a valid web session with HTTP 200 and `errorCode` `-1200` ("You have been logged out of the controller…", which lists a session timeout among the causes). This was captured with a session ended by logout and with an invalid cookie or CSRF token; a session that expired by itself after idling was not observed. In web mode the code triggers one new login and one repeat of the request.

Repeating a write is safe for this code: without a valid session, the controller returned `-1200` for GET, POST, PUT, PATCH and DELETE on a path that does not exist, while a valid session gets `-1600` ("Unsupported request path") for an unknown path. The session is therefore checked before the request is routed.

Other unknown `login required` codes are not added to retry rules speculatively: doing so could replay a mutation after a permission rejection. The runner records safe numeric errors when they naturally occur. Report them with the controller/firmware version and a description of the read that failed; do not publish cookies, tokens, passwords, controller identifiers or raw response bodies. Add the captured expiry contract as a regression before extending renewal classification. Permission denials and uncertain mutations must retain their existing refusal/no-replay behavior.

## Current evidence

- OC200 / Controller 6.3: live classic reads, automatic discovery fallback, diagnostics, file exports and disposable configuration workflows are validated separately in the workflow documentation.
- MSP and OpenAPI 3.1: end-to-end MCP fixtures cover route/principal separation, scope refusal, live-spec loading and schema validation before writes. Real deployments are still needed.
- Web authentication: MCP fixtures exercise one bounded renewal for an established session-expiry message, and no renewal for permission denials or an unrecognized login-required code. The `-1200` renewal uses the code captured from a Fusion 2.5G; the other cases are controlled, not captured Fusion firmware responses.

The available hardware returns HTTP 404 at the three supported Swagger documentation probes. `refreshApiCatalog` exposes that evidence while continuing to identify the bundled fallback; it does not imply an authentication fault or probe unrelated endpoints.

## Live Bluetooth, DDNS, and one-to-one NAT evidence

On December 10, 2026, Open API v1 GET requests succeeded on one site managed by an OC200 running Omada Controller 6.3.0.45. The checks left controller settings unchanged. Write acceptance remains unverified.

### Bluetooth advertising inventory

`getGridBtIbeaconDevices` returned a standard Omada response containing a paginated inventory of **3 devices**. A request for one item returned one row and retained the site-wide total of three. `listBluetoothAdvertisingDevices` uses this same read endpoint. The inventory identifies devices that support Bluetooth advertising (iBeacon). Active advertising was outside the check.

### Dynamic DNS

`getDdnsGrid` returned **0 configured profiles** and reported these capabilities.

| Capability                 | Live result                                   |
| -------------------------- | --------------------------------------------- |
| Custom providers           | Supported (`supportCustomDdns: true`)         |
| Custom update intervals    | Supported (`supportCustomInterval: true`)     |
| TP-Link DDNS               | Unsupported (`supportTpLinkddns: 0`)          |
| DDNS over DS-Lite or MAP-E | Unsupported (`supportByDsLiteAndMapE: false`) |

The response provides no per-provider support flags for the other built-in DDNS providers.

### One-to-one NAT

`getGridOtoNats` returned **0 configured rules** and reported `supportGeneralDialingTypeWan: false`. The site's `getInternet` response reported DHCP (`protoType: 1`) on all three configured WAN ports, SFP+ WAN1, WAN/LAN4, and WAN/LAN5. None met the static IPv4 requirement that the MCP checks before creating or updating a mapping.
