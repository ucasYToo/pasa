import type { PasaPlugin, ServiceKey } from "@pasa/types";
import { isId, parseConfig } from "./config.js";
import { EventBus } from "./events.js";
import { planPlugins } from "./plan.js";
import { PluginScope, readService } from "./scope.js";

export interface KernelOptions {
  readonly requiredPlugins?: readonly string[];
}

export interface StartReport {
  readonly activePlugins: readonly string[];
  readonly skippedPlugins: readonly { readonly id: string; readonly error: Error }[];
}

export class Kernel {
  private state: "idle" | "starting" | "running" | "stopping" = "idle";
  private readonly catalog = new Map<string, PasaPlugin>();
  private readonly requiredPlugins: readonly string[];
  private readonly events = new EventBus();
  private readonly services = new Map<string, unknown>();
  private readonly scopes: PluginScope[] = [];

  constructor(plugins: Iterable<PasaPlugin>, options: KernelOptions = {}) {
    this.requiredPlugins = [...(options.requiredPlugins ?? [])];
    for (const plugin of plugins) {
      const id = plugin.manifest.id;
      if (!isId(id)) throw new TypeError("Invalid catalog plugin ID");
      if (this.catalog.has(id)) throw new Error(`Duplicate catalog plugin "${id}"`);
      this.catalog.set(id, plugin);
    }
  }

  async start(config: unknown): Promise<StartReport> {
    if (this.state !== "idle") throw new Error(`Cannot start while kernel is ${this.state}`);
    this.state = "starting";
    const active = new Set<string>();
    const skipped: StartReport["skippedPlugins"][number][] = [];

    try {
      for (const plan of planPlugins(parseConfig(config), this.catalog, this.requiredPlugins)) {
        const missing = [...plan.dependencies].find((id) => !active.has(id));
        if (missing) {
          const error = new Error(`Plugin "${plan.id}" depends on skipped plugin "${missing}"`);
          if (!plan.optional) throw error;
          skipped.push({ id: plan.id, error });
          continue;
        }

        const scope = new PluginScope(plan, this.services, this.events);
        this.scopes.push(scope);
        try {
          await scope.setup();
        } catch (cause) {
          const error = new Error(`Setup failed for plugin "${plan.id}"`, { cause });
          if (!plan.optional) throw error;
          const cleanupErrors = await scope.dispose();
          this.scopes.pop();
          if (cleanupErrors.length) {
            throw new AggregateError([error, ...cleanupErrors], `Rollback failed for optional plugin "${plan.id}"`);
          }
          skipped.push({ id: plan.id, error });
          continue;
        }
        active.add(plan.id);
      }
      this.state = "running";
      return { activePlugins: [...active], skippedPlugins: skipped };
    } catch (error) {
      const cleanupErrors = await this.disposeScopes();
      this.state = "idle";
      if (cleanupErrors.length) throw new AggregateError([error, ...cleanupErrors], "Kernel startup and rollback failed");
      throw error;
    }
  }

  has<T>(key: ServiceKey<T>): boolean {
    return this.state === "running" && this.services.has(key);
  }

  get<T>(key: ServiceKey<T>): T {
    if (this.state !== "running") throw new Error(`Cannot get services while kernel is ${this.state}`);
    return readService(this.services, key);
  }

  async stop(): Promise<void> {
    if (this.state === "idle") return;
    if (this.state !== "running") throw new Error(`Cannot stop while kernel is ${this.state}`);
    this.state = "stopping";
    const errors = await this.disposeScopes();
    this.state = "idle";
    if (errors.length) throw new AggregateError(errors, "Kernel shutdown failed");
  }

  private async disposeScopes(): Promise<Error[]> {
    const errors: Error[] = [];
    while (this.scopes.length) {
      const scope = this.scopes.pop()!;
      errors.push(...await scope.dispose());
    }
    return errors;
  }
}
