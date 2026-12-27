# SAP Commerce Cloud Portal MCP

Query SAP Commerce Cloud from Codex or another stdio MCP client. The desktop setup exposes [28 read-only tools](src/operational-reads.json) for builds, deployments, environments, traffic splits, services, filtered properties, endpoints, backups, restores, scheduling, scaling, certificates and static files.

The wizard keeps the client ID and client secret in the OS credential store. It installs no background service. It does not register any change tool. Use a dedicated SAP technical user with read-only rights.

## Get credentials from SAP Commerce Cloud Portal

Before running the wizard or Docker container, gather these five values from your [SAP Commerce Cloud Portal](https://help.sap.com/docs/SAP_COMMERCE_CLOUD_PUBLIC_CLOUD/452dcbb0e00f47e88a69cdaeb87a925d/66abfe678b55457fab235ce8039dda71.html?locale=en-US):

### 1. Find your subscription code

Sign in to the Cloud Portal and open your subscription. The code is the segment after `/subscription/` in the browser URL:

```text
https://portal.commerce.ondemand.com/subscription/<SAP_SUBSCRIPTION_CODE>/applications/...
```

### 2. Create a technical user

1. In the left-hand navigation, go to **User Management → Technical Users**.
2. Click **Create**.
3. Choose the least-privilege **Role** you need (for example, `CUSTOMER_DEVELOPER` rather than `CUSTOMER_SYS_ADMIN`).
4. Under **Environment Access**, select only the environments this MCP should be able to read.
5. Click **Create**.

> **Copy the credentials immediately.** SAP displays the generated `client_secret` only once, and secrets are valid for **6 months**. Store them in your OS keyring (desktop mode) or secret manager (Docker mode). Never commit them to Git or paste them into chat.

### 3. Map the portal values to environment variables

| Cloud Portal field | Environment variable | Notes |
| --- | --- | --- |
| Subscription URL code | `SAP_SUBSCRIPTION_CODE` | Alphanumeric code from step 1 |
| Token endpoint (`token_endpoint`) | `SAP_TOKEN_URL` | Exact HTTPS URL without query string or fragment |
| Resource (`resource`) | `SAP_RESOURCE` | Exact OAuth resource value issued by SAP |
| Client ID (`client_id`) | `SAP_CLIENT_ID` | Technical user client ID |
| Client secret (`client_secret`) | `SAP_CLIENT_SECRET` | Shown once at creation; rotate before 6-month expiry |

### 4. Optional: verify the credentials with `curl`

Exchange the credentials for a temporary Bearer token (never save the output to a file in the repository):

```sh
curl -sS "$SAP_TOKEN_URL" -X POST \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -H "Accept: application/json" \
  --data-urlencode "client_id=$SAP_CLIENT_ID" \
  --data-urlencode "client_secret=$SAP_CLIENT_SECRET" \
  --data-urlencode "grant_type=client_credentials" \
  --data-urlencode "resource=$SAP_RESOURCE"
```

You should receive JSON with `access_token`, `token_type: "Bearer"`, and `expires_in`. You can test a single read-only call using the `x-approuter-authorization` header:

```sh
curl -sS "https://portalapi.commerce.ondemand.com/v2/subscriptions/$SAP_SUBSCRIPTION_CODE/environments" \
  -H "x-approuter-authorization: Bearer <ACCESS_TOKEN>"
```

A successful `HTTP 200` response confirms the technical user has access. If you get `403`, check the technical user's role and environment assignments in the Cloud Portal.

### 5. Rotation and cleanup

- Rotate the technical user secret in **User Management → Technical Users** before the 6-month expiry.
- In desktop mode, run `npm run keyring` (or `npm run keyring -- --profile <name>`) to update the stored pair.
- In Docker mode, update the secret in your secret manager or launch environment and restart the MCP client.
- If a credential is ever exposed, delete or rotate it immediately in the Cloud Portal.

## Quick start

Install **Node.js 22.14 or newer**, npm, Git and Codex. Open a terminal in the desktop session that runs Codex. On Linux, check the requirements below first.

```sh
git clone https://github.com/iv23/sap-commerce-cloud-portal-mcp.git
cd sap-commerce-cloud-portal-mcp
npm ci --ignore-scripts
npm run setup
```

The wizard asks for the following information from your [SAP Cloud Portal technical user](https://help.sap.com/docs/SAP_COMMERCE_CLOUD_PUBLIC_CLOUD/452dcbb0e00f47e88a69cdaeb87a925d/66abfe678b55457fab235ce8039dda71.html?locale=en-US).

| Prompt | What to enter | Storage |
| --- | --- | --- |
| Subscription code | Code from the subscription URL | Project Codex settings |
| Token endpoint | SAP-issued HTTPS token URL, without query or fragment | Project Codex settings |
| OAuth resource | Exact resource supplied by SAP | Project Codex settings |
| Client ID | Technical user client ID | OS keyring, hidden prompt |
| Client secret | Technical user client secret | OS keyring, hidden prompt |

Verify the displayed token endpoint before typing `YES`. The wizard saves the credential pair and registers `sap-commerce-portal` in the checkout's ignored `.codex/config.toml`. It starts a real MCP client, verifies the tool list and calls `getEnvironments`. A successful check prints HTTP 200 and the environment count. No credentials or SAP records are printed by the check.

Open the checkout as a trusted project in Codex and start a new session. For CLI users, run `codex mcp get sap-commerce-portal` from the project root to check discovery. Keep its output private. Try asking Codex to list environments and compare the deployed build on each one.

## Docker

Run the server in a container on any OS with Docker. The container runs as the non-root `node` user with `--read-only --allow-properties`, exposing all **28 read-only tools** including filtered `getProperty`. It does not use an OS keyring; pass credentials as environment variables from your secret manager or launch environment.

### Build the image

```sh
docker build -t sap-commerce-cloud-portal-mcp:local .
```

### Verify over MCP stdio

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
| docker run -i --rm --read-only sap-commerce-cloud-portal-mcp:local
```

### Configure in an MCP client

Works with any stdio MCP client (Codex, Claude Desktop, VS Code, Cursor, Windsurf, Cline, Zed, MCP Inspector, etc.). Export the 5 variables in the environment that launches your client (or inject them via your secret manager):

- `SAP_SUBSCRIPTION_CODE`
- `SAP_TOKEN_URL`
- `SAP_RESOURCE`
- `SAP_CLIENT_ID`
- `SAP_CLIENT_SECRET`

```json
{
  "mcpServers": {
    "sap-commerce-portal": {
      "command": "docker",
      "args": [
        "run", "-i", "--rm", "--read-only",
        "-e", "SAP_SUBSCRIPTION_CODE",
        "-e", "SAP_TOKEN_URL",
        "-e", "SAP_RESOURCE",
        "-e", "SAP_CLIENT_ID",
        "-e", "SAP_CLIENT_SECRET",
        "sap-commerce-cloud-portal-mcp:local"
      ]
    }
  }
}
```

A template for submitting to the official `docker/mcp-registry` is included at [docker-mcp/server.yaml](docker-mcp/server.yaml). Publishing there requires making the GitHub repository public and filling in `source.commit` with the target commit SHA.

## Platform requirements

| Platform | Credential provider | Setup |
| --- | --- | --- |
| macOS | Apple Keychain | Use native macOS Node.js. Allow the Keychain access prompt for the trusted launcher. |
| Windows 10 or 11 | Windows Credential Manager | Run Node.js and Codex under the same Windows account. PowerShell and Command Prompt are supported. |
| Linux desktop | Freedesktop Secret Service | Use an unlocked Secret Service provider and the `secret-tool` client in the same D-Bus session. GNOME Keyring works with existing entries. |
| WSL, SSH or headless Linux | Linux session or explicit headless mode | WSL uses Linux credential access. Without a desktop Secret Service, follow the headless steps below. |

macOS and Windows use the [native keyring binding](https://github.com/Brooooooklyn/keyring-node) installed by npm. Keep platform-specific optional packages enabled. Install dependencies on the target operating system. Avoid copying `node_modules` between machines.

On Linux, run `command -v secret-tool`. If missing, install the client appropriate to your distribution.

| Distribution | Command |
| --- | --- |
| Debian / Ubuntu | `sudo apt install libsecret-tools` |
| Fedora | `sudo dnf install libsecret` |
| Arch | `sudo pacman -S libsecret` |

The launcher checks standard system paths for the binary. It forwards only the D-Bus address and runtime directory from the Linux session for desktop credential access. If the store is locked, unavailable or missing the entry, the request fails. There is no automatic switch to plaintext or environment credentials.

## Profiles and rotation

Run these commands in the checkout. Existing registrations are reused and conflicting settings are left intact.

| Task | Command |
| --- | --- |
| Check the default profile | `npm run check:sap` |
| Replace the default credential pair | `npm run keyring` |
| Add another subscription | `npm run setup -- --profile staging` |
| Check that subscription | `npm run check:sap -- --profile staging` |
| Rotate its credentials | `npm run keyring -- --profile staging` |
| Check protected properties | `npm run check:properties` |

The named server in this example is `sap-commerce-portal-staging`. Use 1–24 lowercase letters, digits or hyphens, starting with a letter or digit. A subscription, token URL and OAuth resource together identify the credential pair. Aliases for the same three values share credentials. Each read checks the keyring and invalidates cached authentication on rotation.

To remove a profile, remove its server and environment tables from `.codex/config.toml` and restart the MCP connection. Remove the matching entry from your OS credential manager if no other profile uses it. The Linux label is **SAP Commerce Cloud Portal MCP**. On macOS and Windows look for `sap-commerce-portal-mcp`. Deleting an entry does not revoke it in SAP.

## Explicit headless mode

Use this only when the host cannot use a desktop keyring. Have a trusted secret manager inject `SAP_CLIENT_ID` and `SAP_CLIENT_SECRET` into the environment that launches both setup and Codex. Run the wizard from an interactive terminal.

```sh
npm run setup -- --headless --profile ci
npm run check:sap -- --profile ci
```

This profile passes through the two variable names and exposes 27 operational reads. Protected property reads require a native keyring. Environment credentials may be accessible to other processes under the same account. Keep them out of command lines, source control and chat. The desktop profile ignores inherited SAP credentials and write settings.

## Import the Docker MCP catalog

The public catalog is available from GitHub Container Registry. In Docker Desktop, choose **MCP Toolkit → Catalog → Import catalog** and enter the following reference.

```text
ghcr.io/iv23/sap-commerce-cloud-catalog:latest
```

With the Docker MCP CLI, pull the catalog using:

```sh
docker mcp catalog pull ghcr.io/iv23/sap-commerce-cloud-catalog:latest
```

The catalog pins the server image by digest. Configure the subscription code, OAuth token endpoint and resource in the toolkit, and provide the technical user's client ID and client secret through its secret store. The catalog import and image publication have been verified. A live SAP call through Docker MCP remains unverified on the development host because its container runtime rejects the gateway's `no-new-privileges` option.

## Safety and administration

- Read [SECURITY.md](SECURITY.md) before using real credentials. Prefer an isolated server account when the agent has shell access.
- [Protected service properties](docs/properties.md) use an exact key allowlist and value validation. SAP configuration blocks and initial passwords are never returned.
- [Operator-managed deployment](docs/operator.md) covers the separate general-purpose launcher, additional read controls and single-use human signatures for optional changes. The setup wizard never enables this mode.
- [SAP's Management API](https://help.sap.com/docs/SAP_COMMERCE_CLOUD_PUBLIC_CLOUD/452dcbb0e00f47e88a69cdaeb87a925d/66abfe678b55457fab235ce8039dda71.html?locale=en-US) is the source for the bundled v2.0.12 request catalog. The separate storefront SCIM extension is outside this project.

## Troubleshooting and verification

| Symptom | What to check |
| --- | --- |
| No tools in Codex | Open the checkout as a trusted project and restart the session. The wizard writes project settings only. |
| Registration mismatch | Check the absolute Node executable and checkout path. If either moved, remove just the outdated profile tables and repeat setup. |
| Keyring unavailable | Unlock the OS store, check the desktop account and reinstall dependencies with optional packages. On Linux verify the D-Bus session and `secret-tool`. |
| Token request rejected | Confirm the SAP issuer, OAuth resource and client credentials. Run `npm run keyring` to correct a stored pair. |
| SAP returns HTTP 403 | Check technical-user permissions for that subscription and operation. |

To check a locally built image over MCP stdio without SAP credentials, run:

```sh
docker build -t sap-commerce-cloud-portal-mcp:local .
npm run check:docker
```

The check verifies the read-only tool list, filtered property schema, rejected mutation tools and safe missing-credentials response. Docker MCP Gateway adds its own container security options. Some Snap Docker installations can fail to start containers with `no-new-privileges` under AppArmor. See [upstream discussion of this runtime issue](https://github.com/NousResearch/hermes-agent/issues/9730). If this occurs, check the host runtime and Docker packaging before attempting a live gateway call.

Run `npm test` for offline tests with synthetic credentials. Run `npm run check:sap` on each target machine to verify the actual native store and SAP access. Linux desktop access was tested against a live account. macOS and Windows adapters were tested with simulated stores on Linux. Native validation on those systems remains outstanding.
