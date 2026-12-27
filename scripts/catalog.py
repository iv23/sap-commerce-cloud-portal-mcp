"""Regenerate the reviewed request catalog from SAP's local OpenAPI YAML. Requires PyYAML."""
import json
import sys
from pathlib import Path

import yaml

spec = yaml.safe_load(Path(sys.argv[1]).read_text())
components = spec["components"]


def resolve(node):
    if "$ref" in node:
        _, kind, name = node["$ref"].split("/")[1:]
        return components[kind][name]
    return node


def schema(node):
    node = resolve(node)
    result = {k: node[k] for k in ("type", "required", "enum", "minimum", "maximum",
                                    "minLength", "maxLength", "pattern") if k in node}
    # SAP specifies a positive digit pattern on two integer expiry fields.
    if result.get("type") == "integer" and "pattern" in result:
        assert result.pop("pattern") == r"^[1-9]\\d*$"
        result["minimum"] = 1
    if node.get("format") == "date-time":
        result["format"] = "date-time"
    if node.get("exclusiveMinimum"):
        result["exclusiveMinimum"] = result.pop("minimum")
    if "properties" in node:
        result["properties"] = {k: schema(v) for k, v in node["properties"].items()}
        result["additionalProperties"] = False
    if "additionalProperties" in node:
        extra = node["additionalProperties"]
        result["additionalProperties"] = schema(extra) if isinstance(extra, dict) else extra
    if "items" in node:
        result["items"] = schema(node["items"])
    if node.get("nullable"):
        result["type"] = [result["type"], "null"]
    return result


operations = {}
for path, methods in spec["paths"].items():
    for verb, action in methods.items():
        if verb == "parameters":
            continue
        assert verb in ("get", "post", "put", "patch", "delete")
        name = action["operationId"]
        assert name not in operations
        op = {"method": verb.upper(), "path": path}
        query = {}
        for param in methods.get("parameters", []) + action.get("parameters", []):
            param = resolve(param)
            if param["in"] == "query":
                assert not param.get("required")
                query[param["name"]] = schema(param["schema"])
            elif param["in"] == "header":
                assert param["name"] in ("x-tenant-id", "x-forwarded-client-cert")
            else:
                assert param["in"] == "path" and "{"+param["name"]+"}" in path
        if query:
            op["query"] = query
        if "requestBody" in action:
            ((media, content),) = action["requestBody"]["content"].items()
            op["media"] = media
            op["body"] = schema(content["schema"])
            if name == "createStaticFileSet":
                op["body"]["properties"]["file"]["description"] = "Base64 ZIP data, never a file path."
        operations[name] = op

print(json.dumps({"version": spec["info"]["version"], "operations": operations}, indent=2))
