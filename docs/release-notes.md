# Release notes

## Current public distribution

The public Docker MCP catalog and container image provide read-only access to SAP Commerce Cloud Portal operational APIs. Import the catalog with:

```sh
docker mcp catalog pull ghcr.io/iv23/sap-commerce-cloud-catalog:latest
```

The image uses SAP technical-user credentials and includes filtered customer-property reads. The independently published catalog pins the image by digest. See the README for setup and access requirements. A live SAP read through Docker MCP Gateway has not been verified on the development host.

## Changes under review

The release-readiness branch adds:

- Property reads for valid environment codes supported by the SAP account.
- Bounded build-status polling in the operator-managed workflow. Build creation and deployment each require separate human signatures.
- Docker catalog documentation and an offline MCP stdio smoke test.
- Metadata and an ownership label for a future Official MCP Registry publication.

These changes are not yet in the public catalog image. The Official MCP Registry metadata describes the planned 1.0.1 image, which has not yet been published. The GitHub workflow exists locally but is not included in this branch because the connected GitHub token lacks permission to modify workflows. Native macOS and Windows keyring access has not been tested on those operating systems.
