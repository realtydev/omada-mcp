# MSP controllers

On an Omada controller running in MSP mode, an explicitly configured MCP server can work with multiple
customers. Existing deployments that leave `OMADA_MSP_CUSTOMERS` unset keep their existing tool schemas,
controller scope, and login behavior. With routing enabled, customer-scoped tools take a `customerId` or
use an allowed configured default customer.

## How MSP controllers authenticate

Verified against a real controller (v5.15.24.19, `mspMode: true`):

- Web login and the OpenAPI token use the **MSP ID**, the
  `omadacId` reported by `/api/info` and shown in the controller's Open API dialog. A token
  requested for a customer ID fails with `-44106 Client Id Or Client Secret is Invalid`.
- Data requests need the **customer ID** where the controller ID normally goes
  (`/openapi/v1/{customerId}/sites/...`). The MSP ID is rejected as a data scope with
  `-1005 Operation forbidden`.
- OpenAPI requests need an access token. Web-session OpenAPI (`OMADA_AUTH_MODE=web`) is
  rejected with HTTP 401 `-44116`, so use `OMADA_AUTH_MODE=oauth` with an **MSP-level** Open
  API app in Client mode.
- One login and one token serve every customer.

## Configuration

```env
OMADA_BASE_URL=https://omada.example.net
OMADA_AUTH_MODE=oauth
OMADA_CLIENT_ID=<MSP-level app client id>
OMADA_CLIENT_SECRET=<MSP-level app client secret>
OMADA_MSP_ID=<MSP ID>
OMADA_AUTH_ID=<MSP ID>
# A default customer, or the MSP ID for "no default: every call names a customer".
OMADA_OMADAC_ID=<customer ID or MSP ID>
# Opt in with exact customer IDs. Include the default above if you configured one.
OMADA_MSP_CUSTOMERS=<customer ID>,<another customer ID>
# Recommended while trying it on customer networks:
# MCP_TOOL_PROFILE=read-only
```

| Variable                                    | Meaning in MSP mode                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `OMADA_MSP_ID`                              | Required for routing; also used for legacy `/openapi/v1/msp/{mspId}/...` discovery routes.                                                 |
| `OMADA_AUTH_ID`                             | OAuth principal and, with routing enabled, web login principal. With routing enabled, defaults to the MSP ID.                              |
| `OMADA_OMADAC_ID`                           | Default customer. When it equals `OMADA_MSP_ID` there is no default and customer-scoped calls must pass `customerId`.                      |
| `OMADA_MSP_CUSTOMERS`                       | Opt in with exact IDs or standalone `all` for every visible customer. Unset preserves legacy mode; blank or malformed values are rejected. |
| `OMADA_SITE_ID`                             | Default site of the default customer only. Another customer with exactly one site uses that site by default; otherwise pass `siteId`.      |
| `OMADA_WEB_USERNAME` / `OMADA_WEB_PASSWORD` | Optional internal web API, logged in with `OMADA_AUTH_ID`. Use an MSP account.                                                             |

A configured default customer must be in the ID list. To require an explicit customer selection on each
call, set `OMADA_OMADAC_ID` equal to `OMADA_MSP_ID`. The server-wide scope is not per-user authorization.

## Using it

1. `listMspCustomers` returns the customers the server may act on, with
   `customerId`, `customerName` and `isDefault`. Category-scoped servers need MSP
   read permission (`msp:r` or `msp:rw`, or an equivalent `all` grant).
2. Pass `customerId` (the ID or the exact name, case-insensitive) to a customer-scoped tool,
   for example `listSites {"customerId": "Alpha Corp"}`, then
   `listDevices {"customerId": "Alpha Corp"}`.
3. Without `customerId` a tool uses the default customer. If there is none, the call is
   refused with a message pointing to `listMspCustomers`.

The server can read the MSP customer directory to resolve a supplied name or ID. Unknown,
ambiguous or non-permitted selections are refused before customer-scoped requests.
Schema-only write previews validate arguments offline. `listMspCustomers`, `getServerInfo`,
`searchApiOperations`, `describeApiOperation` and `refreshApiCatalog` omit `customerId`.

`executeApiOperation` binds the customer ID in the request to the selected customer. On
MSP routes with an explicit customer path, the existing `params.customerId` can supply the ID
and must agree with any top-level selection. MSP-wide operations omit the selector.
With an allowlist configured, discovery permits only customer-scoped reads on the canonical
MSP customer routes. Use `listMspCustomers` for the filtered customer list and dedicated tools
for customer writes.

All customers share one HTTP client, one OAuth token and one web session. Concurrent
calls for different customers are kept apart per call.

## Limitations

- Web-session OpenAPI (`OMADA_AUTH_MODE=web`) does not work on MSP controllers (HTTP 401
  `-44116`). Use OAuth with an MSP-level app.
- Write tools act on the selected customer's network. Use `MCP_TOOL_PROFILE=read-only` or
  `OMADA_MSP_CUSTOMERS` to limit the risk.
- The WAN failover guard (`omada-wan-guard`) uses `OMADA_OMADAC_ID` only, so it covers one
  customer.
- When no default customer is configured, `omada-runtime doctor` verifies access through
  `listMspCustomers`. This requires MSP read permission on category-scoped servers.
- Verified live (read-only) on a v5.15.24.19 MSP controller: customer listing, and sites,
  devices and clients per customer. Other tools use the same path rule but were not
  checked individually on an MSP controller.
