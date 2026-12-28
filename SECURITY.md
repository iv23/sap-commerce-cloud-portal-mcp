# Security

## Report privately

Use [GitHub private vulnerability reporting](https://github.com/iv23/sap-commerce-cloud-portal-mcp/security/advisories/new) to send a confidential report to the maintainers. Do not open a public issue with vulnerability details. Include the affected version, OS and a minimal reproduction using fake data. Never upload SAP responses, subscription IDs, private keys, tokens, credentials, review signatures or your local Codex configuration.

If credentials were exposed, revoke or rotate them with the issuer immediately. Replacing a keyring item alone cannot revoke credentials.

## Deployment boundaries

- Give each integration a dedicated SAP technical user with only required permissions. Use SAP read-only permissions for the default desktop profile.
- The desktop wizard registers the read-only server. It never enables writes, raw service properties, role and billing queries, data privacy operations or build log downloads.
- The OS keyring protects credentials at rest. Other programs running as the same user may be able to access unlocked secrets. Run the server in a separate account or host when an agent has unrestricted shell access. Only expose the MCP stdio channel. Keep code, dependencies, launch arguments, policy files and environment settings under operator control.
- Treat tool responses and downloaded files as untrusted. The server filters sensitive fields and known credential strings. Free text may contain other sensitive data. Limit access to transcripts and logs.
- The optional change workflow requires an isolated human signing key. Never commit keys, pending proposals or signatures. Verify the subscription, target and every payload before signing.
- Verify the Git remote, branch, lockfile and code before granting a checkout access to your desktop keyring. Review changes to dependencies and CI configuration before running pipelines from forks.

## Maintainers

Keep the default branch protected. GitHub currently requires a pull request, blocks force pushes and branch deletion for non-admins, and does not require an approving review or enforce restrictions for administrators. Review changes affecting credentials or authorization before merging. Use protected runners for trusted workloads. The GitLab pipeline uses synthetic test data, npm auditing and GitLab secret detection. Run security checks without live secrets. Review security reports before merging. Use a private channel for vulnerability details.
