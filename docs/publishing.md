# Publishing a release

The public Docker MCP catalog and the Official MCP Registry are separate distributions. The current catalog points to a specific image digest. A newly pushed image does not update that catalog automatically.

## Prepare a release

1. Review and merge the release changes. Confirm that the package version, lockfile version, MCP handshake, `server.json` version and OCI image tag agree.
2. Run `npm ci --ignore-scripts`, `npm test` and `npm audit --omit=dev --audit-level=high`. Build the container and run `npm run check:docker`.
3. Review the checkout and Docker build context. Keep local configuration, credentials, the private property file, approval keys and test data out of the image and repository.
4. Run native credential-store checks on each supported operating system. Test a read-only SAP request through the Docker MCP Gateway on a host that can run its security options.

## Publish the image

Authenticate to GHCR using a package-publishing credential through Docker's supported credential mechanisms. Build the reviewed commit for both architectures and push an immutable version tag:

```sh
docker buildx build --platform linux/amd64,linux/arm64 \
  -t ghcr.io/iv23/sap-commerce-cloud-portal:1.0.1 --push .
```

Verify that the package visibility permits the intended audience to pull it. Inspect the remote manifest and confirm both Linux architectures and the `io.modelcontextprotocol.server.name` image label. Test a fresh pull. Do not print credentials or embed them in command arguments, image layers or registry metadata.

## Update the Docker MCP catalog

Update `docker-mcp/catalog-server.yaml` to the verified image digest, create a new catalog version and inspect its server configuration and secret mappings. Push the versioned OCI catalog. Test an anonymous pull and a gateway call with a least-privilege SAP technical user before updating the `latest` catalog reference.

## Publish the Official MCP Registry entry

The [Official MCP Registry publishing guide](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx) explains publisher installation and authentication. The repository's `server.json` targets the versioned OCI image and declares the required environment variables. The image label must match the server name.

After the versioned image is publicly pullable and its label verified, authenticate with `mcp-publisher login github` and publish the reviewed `server.json` using `mcp-publisher publish`. Do not publish the metadata before its referenced image exists. Query the registry and verify the returned version, package reference and required secret fields.

## Promote

Update the release notes and announcement to reflect the actual public URLs and verified capabilities. Review the announcement before posting. Never include SAP subscription identifiers, property values, credentials or screenshots containing customer data.
