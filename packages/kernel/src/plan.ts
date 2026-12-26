import semver from "semver";
import type { PasaPlugin } from "@pasa/types";
import { isId, isRecord, type KernelConfig, type PluginConfig } from "./config.js";

export const pluginApiVersion = "1.0.0";

interface Candidate {
  readonly plugin: PasaPlugin;
  readonly entry: PluginConfig;
  readonly provides: ReadonlyMap<string, string>;
  readonly needsPlugins: ReadonlyMap<string, string>;
  readonly needsServices: ReadonlyMap<string, string>;
  readonly dependencies: Set<string>;
}

export interface PlannedPlugin {
  readonly id: string;
  readonly optional: boolean;
  readonly provides: ReadonlyMap<string, string>;
  readonly needsServices: ReadonlyMap<string, string>;
  readonly dependencies: ReadonlySet<string>;
  readonly setup: ReturnType<PasaPlugin["prepare"]>;
}

function versions(input: unknown, field: string, isRange: boolean): Map<string, string> {
  if (input === undefined) return new Map();
  if (!isRecord(input)) throw new TypeError(`${field} must map IDs to versions`);
  const result = new Map<string, string>();
  const validate = isRange ? semver.validRange : semver.valid;
  for (const [id, version] of Object.entries(input)) {
    if (!isId(id) || typeof version !== "string" || !version.trim() || !validate(version)) {
      throw new TypeError(`Invalid ID or version for "${id}" in ${field}`);
    }
    result.set(id, version);
  }
  return result;
}

function orderByDependencies(candidates: ReadonlyMap<string, Candidate>): Candidate[] {
  const ordered: Candidate[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();

  function visit(id: string): void {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      const cycle = [...visiting];
      throw new Error(`Dependency cycle: ${[...cycle.slice(cycle.indexOf(id)), id].join(" -> ")}`);
    }
    const candidate = candidates.get(id)!;
    visiting.add(id);
    for (const dependency of candidate.dependencies) visit(dependency);
    visiting.delete(id);
    visited.add(id);
    ordered.push(candidate);
  }

  for (const id of candidates.keys()) visit(id);
  return ordered;
}

export function planPlugins(
  config: KernelConfig,
  catalog: ReadonlyMap<string, PasaPlugin>,
  requiredPlugins: readonly string[],
): PlannedPlugin[] {
  const enabled = new Map(config.plugins.filter((entry) => entry.enabled !== false).map((entry) => [entry.id, entry]));
  for (const id of requiredPlugins) {
    const entry = enabled.get(id);
    if (!entry || entry.optional) throw new Error(`Required plugin "${id}" must be enabled and non-optional`);
  }

  const candidates = new Map<string, Candidate>();
  const providers = new Map<string, { id: string; version: string }>();
  for (const [id, entry] of enabled) {
    const plugin = catalog.get(id);
    if (!plugin) throw new Error(`Enabled plugin "${id}" is not in the catalog`);
    const { manifest } = plugin;
    if (typeof manifest.version !== "string" || !semver.valid(manifest.version)) {
      throw new TypeError(`Invalid version for plugin "${id}"`);
    }
    if (typeof manifest.apiVersion !== "string" || !manifest.apiVersion.trim() || !semver.validRange(manifest.apiVersion)) {
      throw new TypeError(`Invalid plugin API range for "${id}"`);
    }
    if (!semver.satisfies(pluginApiVersion, manifest.apiVersion)) {
      throw new Error(`Plugin "${id}" requires plugin API ${manifest.apiVersion}, host has ${pluginApiVersion}`);
    }
    if (manifest.requires !== undefined && !isRecord(manifest.requires)) {
      throw new TypeError(`${id}.requires must be an object`);
    }
    const provides = versions(manifest.provides, `${id}.provides`, false);
    for (const [service, version] of provides) {
      const existing = providers.get(service);
      if (existing) throw new Error(`Conflicting providers for "${service}": "${existing.id}" and "${id}"`);
      providers.set(service, { id, version });
    }
    candidates.set(id, {
      plugin,
      entry,
      provides,
      needsPlugins: versions(manifest.requires?.plugins, `${id}.requires.plugins`, true),
      needsServices: versions(manifest.requires?.services, `${id}.requires.services`, true),
      dependencies: new Set(),
    });
  }

  for (const [id, candidate] of candidates) {
    for (const [dependency, range] of candidate.needsPlugins) {
      const target = candidates.get(dependency);
      if (!target) throw new Error(`Plugin "${id}" requires missing plugin "${dependency}"`);
      const version = target.plugin.manifest.version;
      if (!semver.satisfies(version, range)) {
        throw new Error(`Plugin "${id}" requires plugin "${dependency}" ${range}, found ${version}`);
      }
      candidate.dependencies.add(dependency);
    }
    for (const [service, range] of candidate.needsServices) {
      const provider = providers.get(service);
      if (!provider) throw new Error(`Plugin "${id}" requires missing service "${service}"`);
      if (!semver.satisfies(provider.version, range)) {
        throw new Error(`Plugin "${id}" requires service "${service}" ${range}, "${provider.id}" provides ${provider.version}`);
      }
      candidate.dependencies.add(provider.id);
    }
  }

  return orderByDependencies(candidates).map(({ plugin, entry, provides, needsServices, dependencies }) => {
    try {
      return {
        id: entry.id,
        optional: entry.optional === true,
        provides,
        needsServices,
        dependencies,
        setup: plugin.prepare(entry.config),
      };
    } catch (cause) {
      throw new Error(`Invalid configuration for plugin "${entry.id}"`, { cause });
    }
  });
}
