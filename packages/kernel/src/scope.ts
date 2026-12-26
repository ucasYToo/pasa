import type { EventKey, PluginContext, ServiceKey } from "@pasa/types";
import type { EventBus } from "./events.js";
import type { PlannedPlugin } from "./plan.js";

export function readService<T>(services: ReadonlyMap<string, unknown>, key: ServiceKey<T>): T {
  if (!services.has(key)) throw new Error(`Service "${key}" is unavailable`);
  return services.get(key) as T;
}

export class PluginScope {
  private state: "setting-up" | "active" | "disposing" | "disposed" = "setting-up";
  private readonly provided = new Set<string>();
  private readonly subscriptions = new Set<() => void>();
  private readonly disposers: (() => void | Promise<void>)[] = [];
  private readonly context = Object.freeze<PluginContext>({
    get: (key) => this.get(key),
    provide: (key, service) => this.provide(key, service),
    on: (event, handler) => this.on(event, handler),
    emit: (event, payload) => this.emit(event, payload),
    onDispose: (dispose) => this.onDispose(dispose),
  });

  constructor(
    private readonly plan: PlannedPlugin,
    private readonly services: Map<string, unknown>,
    private readonly events: EventBus,
  ) {}

  async setup(): Promise<void> {
    await this.plan.setup(this.context);
    for (const service of this.plan.provides.keys()) {
      if (!this.provided.has(service)) {
        throw new Error(`Plugin "${this.plan.id}" did not register declared service "${service}"`);
      }
    }
    this.state = "active";
  }

  private get<T>(key: ServiceKey<T>): T {
    if (this.state === "disposed") throw new Error(`Plugin "${this.plan.id}" has been disposed`);
    if (!this.plan.needsServices.has(key) && !this.provided.has(key)) {
      throw new Error(`Plugin "${this.plan.id}" did not declare a dependency on "${key}"`);
    }
    return readService(this.services, key);
  }

  private provide<T>(key: ServiceKey<T>, service: NoInfer<T>): void {
    if (this.state !== "setting-up") throw new Error("Services can only be registered during setup");
    if (!this.plan.provides.has(key)) throw new Error(`Plugin "${this.plan.id}" did not declare service "${key}"`);
    if (this.services.has(key)) throw new Error(`Service "${key}" is already registered`);
    this.services.set(key, service);
    this.provided.add(key);
  }

  private on<T>(event: EventKey<T>, handler: (payload: NoInfer<T>) => void | Promise<void>): () => void {
    this.assertLive();
    const remove = this.events.subscribe(event, handler);
    const unsubscribe = () => {
      remove();
      this.subscriptions.delete(unsubscribe);
    };
    this.subscriptions.add(unsubscribe);
    return unsubscribe;
  }

  private async emit<T>(event: EventKey<T>, payload: NoInfer<T>): Promise<void> {
    this.assertLive();
    await this.events.emit(event, payload);
  }

  private onDispose(dispose: () => void | Promise<void>): void {
    this.assertLive();
    this.disposers.push(dispose);
  }

  async dispose(): Promise<Error[]> {
    this.state = "disposing";
    for (const unsubscribe of this.subscriptions) unsubscribe();
    const errors: Error[] = [];
    for (const dispose of this.disposers.reverse()) {
      try {
        await dispose();
      } catch (cause) {
        errors.push(new Error(`Cleanup failed for plugin "${this.plan.id}"`, { cause }));
      }
    }
    this.disposers.length = 0;
    for (const key of this.provided) this.services.delete(key);
    this.provided.clear();
    this.state = "disposed";
    return errors;
  }

  private assertLive(): void {
    if (this.state === "disposing" || this.state === "disposed") {
      throw new Error(`Plugin "${this.plan.id}" is ${this.state}`);
    }
  }
}
