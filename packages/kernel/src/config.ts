import { readFile } from "node:fs/promises";

export interface PluginConfig {
  readonly id: string;
  readonly enabled?: boolean;
  readonly optional?: boolean;
  readonly config?: unknown;
}

export interface KernelConfig {
  readonly schemaVersion: 1;
  readonly plugins: readonly PluginConfig[];
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function checkKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new TypeError(`Unknown field ${path}.${key}`);
  }
}

export function parseConfig(input: unknown): KernelConfig {
  if (!isRecord(input)) throw new TypeError("Configuration must be an object");
  checkKeys(input, ["schemaVersion", "plugins"], "config");
  if (input.schemaVersion !== 1) throw new TypeError("config.schemaVersion must be 1");
  if (!Array.isArray(input.plugins)) throw new TypeError("config.plugins must be an array");

  const plugins: PluginConfig[] = [];
  const ids = new Set<string>();
  for (const [index, entry] of (input.plugins as unknown[]).entries()) {
    const path = `config.plugins[${index}]`;
    if (!isRecord(entry)) throw new TypeError(`${path} must be an object`);
    checkKeys(entry, ["id", "enabled", "optional", "config"], path);
    const { id, enabled, optional, config } = entry;
    if (!isId(id)) throw new TypeError(`${path}.id must be a plugin ID`);
    if (ids.has(id)) throw new TypeError(`Duplicate configured plugin "${id}"`);
    if (enabled !== undefined && typeof enabled !== "boolean") {
      throw new TypeError(`${path}.enabled must be a boolean`);
    }
    if (optional !== undefined && typeof optional !== "boolean") {
      throw new TypeError(`${path}.optional must be a boolean`);
    }
    ids.add(id);
    plugins.push({ id, enabled: enabled ?? true, optional: optional ?? false, config });
  }
  return { schemaVersion: 1, plugins };
}

export async function loadConfig(path: string | URL): Promise<KernelConfig> {
  const source = await readFile(path, "utf8");
  let input: unknown;
  try {
    input = JSON.parse(source);
  } catch (cause) {
    throw new TypeError(`Invalid JSON configuration at ${path}`, { cause });
  }
  return parseConfig(input);
}
