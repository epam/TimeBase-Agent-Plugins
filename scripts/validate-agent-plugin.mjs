#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const AGENT_PLUGIN_SCHEMA_URL =
  "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const AGENT_PLUGIN_MCP_SCHEMA_URL =
  "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";

const ALLOWED_MANIFEST_FIELDS = new Set([
  "$schema",
  "name",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
]);
const ALLOWED_AUTHOR_FIELDS = new Set(["name", "email", "url"]);
const ALLOWED_STDIO_FIELDS = new Set(["type", "command", "args", "env", "cwd"]);
const ALLOWED_REMOTE_FIELDS = new Set(["type", "url", "headers"]);
const RESERVED_ENV_NAMES = new Set(["PLUGIN_ROOT", "PLUGIN_DATA"]);
const PLUGIN_NAME_PATTERN =
  /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/;

const VERSION_MANIFESTS = [
  "plugin.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
  ".plugin/plugin.json",
  "gemini-extension.json",
];

const repoRoot = process.cwd();
const errors = [];

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(relPath) {
  const fullPath = path.join(repoRoot, relPath);
  if (!fs.existsSync(fullPath)) {
    errors.push(`${relPath}: file is missing`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(fullPath, "utf8"));
  } catch (error) {
    errors.push(`${relPath}: invalid JSON (${error.message})`);
    return null;
  }
}

function validatePluginManifest() {
  const manifest = readJson("plugin.json");
  if (!manifest) return;

  if (!isPlainObject(manifest)) {
    errors.push("plugin.json: top-level value must be a JSON object");
    return;
  }

  if (manifest.$schema !== AGENT_PLUGIN_SCHEMA_URL) {
    errors.push(`plugin.json: $schema must be "${AGENT_PLUGIN_SCHEMA_URL}"`);
  }

  if (
    typeof manifest.name !== "string" ||
    manifest.name.length < 1 ||
    manifest.name.length > 64 ||
    !PLUGIN_NAME_PATTERN.test(manifest.name)
  ) {
    errors.push(
      'plugin.json: "name" must be 1-64 chars matching Agent Plugins v1.0.0 naming constraints'
    );
  }

  for (const field of ["version", "description"]) {
    if (typeof manifest[field] !== "string" || manifest[field].trim() === "") {
      errors.push(`plugin.json: required field "${field}" must be a non-empty string`);
    }
  }

  for (const field of ["homepage", "repository", "license"]) {
    if (manifest[field] !== undefined && typeof manifest[field] !== "string") {
      errors.push(`plugin.json: field "${field}" must be a string when provided`);
    }
  }

  if (manifest.author !== undefined) {
    if (!isPlainObject(manifest.author)) {
      errors.push('plugin.json: field "author" must be an object');
    } else {
      for (const [k, v] of Object.entries(manifest.author)) {
        if (!ALLOWED_AUTHOR_FIELDS.has(k)) {
          errors.push(`plugin.json: field "author.${k}" is not allowed`);
        } else if (typeof v !== "string") {
          errors.push(`plugin.json: field "author.${k}" must be a string`);
        }
      }
    }
  }

  if (manifest.keywords !== undefined) {
    if (
      !Array.isArray(manifest.keywords) ||
      manifest.keywords.some((k) => typeof k !== "string")
    ) {
      errors.push('plugin.json: field "keywords" must be an array of strings');
    }
  }

  if (manifest.extensions !== undefined) {
    if (!isPlainObject(manifest.extensions)) {
      errors.push('plugin.json: field "extensions" must be an object');
    } else {
      for (const [ns, val] of Object.entries(manifest.extensions)) {
        if (!isPlainObject(val)) {
          errors.push(`plugin.json: field "extensions.${ns}" must be an object`);
        }
      }
    }
  }

  for (const field of Object.keys(manifest)) {
    if (!ALLOWED_MANIFEST_FIELDS.has(field)) {
      errors.push(
        `plugin.json: top-level field "${field}" is not part of Agent Plugins v1.0.0`
      );
    }
  }
}

function validateMcpConfig() {
  const mcp = readJson("mcp.json");
  if (!mcp) return;

  if (!isPlainObject(mcp)) {
    errors.push("mcp.json: top-level value must be a JSON object");
    return;
  }

  if (mcp.$schema !== AGENT_PLUGIN_MCP_SCHEMA_URL) {
    errors.push(`mcp.json: $schema must be "${AGENT_PLUGIN_MCP_SCHEMA_URL}"`);
  }

  for (const key of Object.keys(mcp)) {
    if (key !== "$schema" && key !== "mcpServers") {
      errors.push(`mcp.json: unexpected top-level field "${key}"`);
    }
  }

  if (!isPlainObject(mcp.mcpServers)) {
    errors.push('mcp.json: required field "mcpServers" must be an object');
    return;
  }

  for (const [name, server] of Object.entries(mcp.mcpServers)) {
    if (!isPlainObject(server)) {
      errors.push(`mcp.json: /mcpServers/${name} must be an object`);
      continue;
    }

    if (server.type === "stdio") {
      for (const field of Object.keys(server)) {
        if (!ALLOWED_STDIO_FIELDS.has(field)) {
          errors.push(`mcp.json: /mcpServers/${name}/${field} is not allowed`);
        }
      }
      if (typeof server.command !== "string" || server.command.length === 0) {
        errors.push(`mcp.json: /mcpServers/${name}/command must be a non-empty string`);
      } else if (
        !server.command.startsWith("./") &&
        (server.command.includes("/") || server.command.includes("\\"))
      ) {
        errors.push(
          `mcp.json: /mcpServers/${name}/command must be a bare executable or "./"-relative path`
        );
      }
      if (
        server.args !== undefined &&
        (!Array.isArray(server.args) ||
          server.args.some((arg) => typeof arg !== "string"))
      ) {
        errors.push(`mcp.json: /mcpServers/${name}/args must be an array of strings`);
      }
      if (server.env !== undefined) {
        if (!isPlainObject(server.env)) {
          errors.push(`mcp.json: /mcpServers/${name}/env must be an object`);
        } else {
          for (const [envName, envVal] of Object.entries(server.env)) {
            if (RESERVED_ENV_NAMES.has(envName)) {
              errors.push(
                `mcp.json: /mcpServers/${name}/env/${envName} is reserved`
              );
            }
            if (typeof envVal !== "string") {
              errors.push(
                `mcp.json: /mcpServers/${name}/env/${envName} must be a string`
              );
            }
          }
        }
      }
    } else if (server.type === "streamable-http" || server.type === "sse") {
      for (const field of Object.keys(server)) {
        if (!ALLOWED_REMOTE_FIELDS.has(field)) {
          errors.push(`mcp.json: /mcpServers/${name}/${field} is not allowed`);
        }
      }
      if (typeof server.url !== "string" || server.url.length === 0) {
        errors.push(`mcp.json: /mcpServers/${name}/url must be a non-empty string`);
      }
    } else {
      errors.push(
        `mcp.json: /mcpServers/${name}/type must be one of stdio, streamable-http, sse`
      );
    }
  }
}

function validateManifestVersions() {
  const versions = {};
  for (const relPath of VERSION_MANIFESTS) {
    const data = readJson(relPath);
    if (!data) continue;
    versions[relPath] = data.version;
  }

  const values = Object.values(versions);
  if (values.length === 0) return;

  if (new Set(values).size !== 1) {
    errors.push(`Manifest versions disagree: ${JSON.stringify(versions)}`);
  }

  const version = values[0];
  if (typeof version !== "string" || !SEMVER_PATTERN.test(version)) {
    errors.push(`Invalid plugin version: ${JSON.stringify(version)}`);
  }
}

validatePluginManifest();
validateMcpConfig();
validateManifestVersions();

if (errors.length > 0) {
  console.error("Agent Plugins v1.0.0 validation failed:");
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

console.log("Agent Plugins v1.0.0 validation passed.");
