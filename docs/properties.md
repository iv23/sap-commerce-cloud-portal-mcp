# Protected service properties

Use `getEnvironments` and `getServices` to find the environment and service codes. SAP technical-user permissions control access to each environment. The native keyring profile supports `getProperty` for any of those services. For example, pass the following arguments to read all allowed settings for one service.

```json
{"environmentCode":"d1","serviceCode":"hcs_common"}
```

To compare one key, pass the optional `key` field and repeat the call for each environment.

```json
{"environmentCode":"s1","serviceCode":"hcs_common","key":"storefront.wro4j.enabled"}
```

[SAP's getProperty API](https://help.sap.com/docs/SAP_COMMERCE_CLOUD_PUBLIC_CLOUD/452dcbb0e00f47e88a69cdaeb87a925d/21111b956305487da6210a0babf93375.html) returns a whole service configuration block. The server always requests `customer-properties`. It blocks `initialpassword`, other property codes, unapproved key selectors and extra arguments before authentication. Raw configuration, unknown names, comments and flags never appear in tool output. Only the requested service's explicit settings are checked. Inherited defaults and effective runtime values can differ.

The [property policy](../src/property-policy.json) contains exact, case-sensitive keys and their expected formats. Only `boolean` and `logLevel` formats are supported. The initial set covers backoffice cache startup, storefront WRO4J, cron job log threshold and sync logger level. Unknown keys are omitted. An allowed key with an unexpected value or duplicate definition returns `[redacted]`. Sensitive blocks fail closed. The parser accepts single-line assignments with `=` or `:` delimiters and skips continuations.

Operator-controlled `denyNameFragments` entries are literal substrings. Matching ignores case and separators, so `api-key` also matches `API_KEY` and `apiKey`. Denials and built-in sensitive-name rules take precedence over the allowlist. Never add credentials or values to this file. Restart the MCP connection after a policy change.

Run `npm run check:properties` to check each listed service in every environment returned by SAP without printing configuration values. A successful empty result means no approved settings were returned. HTTP 404 means SAP did not return a property block for that combination. HTTP 403 indicates a permission or policy refusal. No fallback routes or writes are attempted.
