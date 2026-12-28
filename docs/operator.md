# Operator-managed server and signed changes

This separate launcher is for operators who need a custom tool allowlist or signed changes. The desktop wizard never selects it. Read [the security guidance](../SECURITY.md) before deploying. For read-only desktop access use [the setup wizard](../README.md).

1. Install Node.js 22.14+ and run `npm ci --ignore-scripts` in the server directory. Run `npm test` for offline tests.
2. Copy [.env.example](../.env.example) to a protected file outside the workspace. On Unix, restrict it to the server account with mode 0600. Fill in the following values from the Cloud Portal subscription and technical user.

| Variable | Value |
| --- | --- |
| `SAP_SUBSCRIPTION_CODE` | Code from the portal subscription URL |
| `SAP_TOKEN_URL` | Technical user's HTTPS token endpoint |
| `SAP_RESOURCE` | Exact OAuth resource supplied by SAP, passed in the token form |
| `SAP_CLIENT_ID` | Technical user client ID |
| `SAP_CLIENT_SECRET` | Technical user client secret |

3. Use absolute paths in [mcp.example.json](../mcp.example.json). The equivalent Codex configuration for a trusted local launcher is shown below. Adapt both paths and restart the MCP client. Node's inherited environment takes precedence over values from the file.

```toml
[mcp_servers.sap-commerce-portal]
command = "node"
args = ["--env-file=/etc/sap-portal-mcp/server.env", "/opt/sap-portal-mcp/src/main.js"]
```

4. Ask the agent to list environments using `getEnvironments` with `{}`. For a paginated read, call `getBuilds` with `{"query":{"$top":5,"$orderby":"buildStartTimestamp desc"}}`. Initialization and tool listing are local. The first read tests OAuth and SAP permissions. Token exchange uses client credentials and the resource parameter, then sends `x-approuter-authorization: Bearer …` over HTTPS. Tokens are cached in memory. Redirects are blocked.

### Read controls

- `SAP_API_BASE` defaults to `https://portalapi.commerce.ondemand.com/v2`. Verify both HTTPS hosts before starting. The issuer receives credentials and the API receives bearer tokens.
- `SAP_READ_OPERATIONS` accepts a comma-separated list of SAP operation IDs. Omit to expose all regular reads, or set empty to expose none. SAP permissions govern the data these tools can read. The change environment list does **not** restrict reads.
- `SAP_ALLOW_BUILD_LOGS=true` enables `getBuildLogs` as base64. Logs can contain secrets and receive no redaction. The three DPI discovery reads require `SAP_DPI_TENANT_ID`. The server sends the configured tenant header and does not forward client certificates.
- JSON results mask common credential fields and property values, including `getProperty.value`. Review access to logs, users, roles and configuration carefully. Field masking cannot catch every free-text secret. Treat API responses as untrusted data.

## Enable selected changes

**On the reviewer's machine**, create a dedicated signing key once with the standalone script. No npm dependencies are required. Keep the unencrypted PEM in a private directory accessible only to the reviewer. Never send it to the server or agent.

```sh
umask 077
node scripts/approver.js keygen "$HOME/sap-review.pem"
```

Copy only the printed `SAP_APPROVAL_PUBLIC_KEY=...` line to the protected server configuration. Create a private directory owned by the server account for pending reviews, for example with `install -d -m 700 /var/lib/sap-portal-mcp/reviews` as an account with suitable permissions.

**On the server**, set the following entries in the protected file and restart. This example permits proposals for two operations in development only. Substitute the actual environment code.

```dotenv
SAP_CHANGE_OPERATIONS=createDeployment,createDatabackup
SAP_CHANGE_ENVIRONMENTS=d1
SAP_ALLOW_SUBSCRIPTION_CHANGES=false
SAP_APPROVAL_DIR=/var/lib/sap-portal-mcp/reviews
SAP_APPROVAL_TTL_SECONDS=300
```

Use exact, comma-separated SAP operation IDs and environment codes. Wildcards are rejected. Unknown operations or incomplete change settings fail startup. A blank change list disables every write tool, including execution.

| Scope | Additional rules |
| --- | --- |
| Environment | Path targets and the environment in a deployment body must be listed. Restores also check an explicit source environment. |
| Existing deployment | Decisions, traffic changes and cancellations resolve the deployment via an internal `getDeployment` before review and again before execution. SAP read permission is required, even if this read tool is hidden. A mismatch blocks execution. |
| Subscription | Builds, certificates, static file sets and role assignments require `SAP_ALLOW_SUBSCRIPTION_CHANGES=true` as well as their individual operation IDs. These can affect other environments. Role creation and updates also require a nonempty list of allowed environments in the request. Role deletion is subscription-wide. |

### Build and deploy workflow

Enable only `createBuild` and `createDeployment` in `SAP_CHANGE_OPERATIONS`, set `SAP_ALLOW_SUBSCRIPTION_CHANGES=true`, and list the permitted deployment environment codes in `SAP_CHANGE_ENVIRONMENTS`. Configure the reviewer key and directory as described above. The general-purpose launcher uses technical-user credentials from its protected environment. The default desktop and Docker launchers remain read-only.

1. Call `propose_createBuild` with `{"body":{"name":"release-build","branch":"main"}}`. A build is subscription-wide. Review and sign the proposal with `scripts/approver.js`, then pass the signature to `execute_change`.
2. Use the build code from SAP's response. Call `wait_for_build` with `{"buildCode":"BUILD_CODE"}`. It checks `getBuildProgress` every 10 seconds for up to 120 seconds by default. Optional `intervalSeconds` accepts 5–60 and `timeoutSeconds` accepts 5–300. On timeout, inspect the returned status or call again. Polling does not deploy.
3. Only after the build reports `SUCCESS`, call `propose_createDeployment` with the build code, target environment, database update mode and strategy. Review and sign this separate proposal, then execute it with its own signature.
4. Monitor deployment with `getDeploymentProgress`. If a write times out or errors, inspect SAP state before proposing a retry.

A build proposal and a deployment proposal are independent. Deployment is never automatic, and the operator must check build readiness when reviewing a deployment. SAP permissions still apply.

### Review one change

1. The agent calls a proposal tool, for example `propose_createDeployment` with these arguments.

```json
{
  "body": {
    "environmentCode": "d1",
    "buildCode": "example-build",
    "databaseUpdateMode": "NONE",
    "strategy": "ROLLING_UPDATE"
  }
}
```

2. The server returns `awaiting_human_signature`, a preview and a path to a per-request JSON review file. No mutation has been sent. Obtain the file from the trusted server through a secure operator channel. Preserve the exact bytes. Keep the MCP session open.
3. On the reviewer's machine run the following command with the downloaded file.

```sh
node scripts/approver.js review "$HOME/sap-review.pem" ./proposal.json
```

4. Check the operation, target URL, subscription, environment, body, warnings and expiry. The command escapes terminal controls. **Press Enter to decline** and let the unsigned proposal expire. To approve, type the displayed request-specific phrase. Only share the resulting JSON containing `id` and `signature` with the agent.
5. The agent passes that JSON unchanged to `execute_change`. The server verifies the signature against its in-memory copy and consumes the approval before any network activity. The agent cannot change arguments at this step. Check progress separately for asynchronous SAP operations.

Each approval binds a random ID, deadline, target, operation and SHA-256 digest of the full prepared request. The server accepts at most 16 pending changes per session, with a default lifetime of 300 seconds and a configurable range of 30–900 seconds. Expiry, restart or consumption invalidates the request. **A released signature is usable immediately until consumed or expired.** To invalidate pending proposals, stop the process. Deleting a review file alone does not revoke a signature. If SAP times out or returns an error, check the actual state before proposing another change. The server does not retry mutations.

## Operational notes

- [src/catalog.json](../src/catalog.json) lists every operation, route, media type and request schema. Pass path parameters as top-level fields, optional filters under `query`, and payloads under `body`. The server supplies the subscription. Change tool names begin with `propose_`. Do not include this prefix in the configuration.
- Tool input is limited to 128 KiB, or 4 MiB for `createStaticFileSet` including base64 ZIP data in `body.file`. No local paths are accepted for uploads. Responses are capped at 2 MiB before base64 encoding. Use pagination where available.
- Reviews hide certificate private keys, build secrets and property values. ZIP reviews show size and SHA-256. Verify hidden inputs independently or decline. The agent and its client still see any values supplied as tool arguments. Leave sensitive operations disabled if that exposure is unacceptable.
- Change events go to stderr as JSON with IDs and status, without request bodies, access tokens or signatures. Route stderr to protected logging. Review files are removed on completion, expiry or clean shutdown. A crash can leave stale files that no longer authorize anything.
- To refresh the catalog, save the OpenAPI YAML from the linked SAP page, install PyYAML in a development environment, then run `python3 scripts/catalog.py portal.yaml > candidate.json`. Review the diff, write scopes, validation and tests before replacing the bundled catalog. SAP's terms for the relevant product apply to the source specification. Runtime startup never downloads a schema.
