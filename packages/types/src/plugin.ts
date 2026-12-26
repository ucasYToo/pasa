declare const serviceType: unique symbol;
declare const eventType: unique symbol;

export type ServiceKey<T> = string & {
  readonly [serviceType]: (value: T) => T;
};

export function createServiceKey<T>(id: string): ServiceKey<T> {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) {
    throw new TypeError(`Invalid service ID: ${id}`);
  }
  return id as ServiceKey<T>;
}

export interface EventKey<T> {
  readonly type: string;
  readonly schemaVersion: number;
  readonly [eventType]: (payload: T) => T;
}

export function defineEvent<T>(type: string, schemaVersion: number): EventKey<T> {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(type) || !Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
    throw new TypeError(`Invalid event identity: ${type}@${schemaVersion}`);
  }
  return Object.freeze({ type, schemaVersion }) as EventKey<T>;
}

type MaybePromise<T> = T | Promise<T>;
type Versions = Readonly<Record<string, string>>;

export interface PluginManifest {
  readonly id: string;
  readonly version: string;
  readonly apiVersion: string;
  readonly requires?: {
    readonly plugins?: Versions;
    readonly services?: Versions;
  };
  readonly provides?: Versions;
}

export interface PluginContext {
  get<T>(key: ServiceKey<T>): T;
  provide<T>(key: ServiceKey<T>, service: NoInfer<T>): void;
  on<T>(event: EventKey<T>, handler: (payload: NoInfer<T>) => MaybePromise<void>): () => void;
  emit<T>(event: EventKey<T>, payload: NoInfer<T>): Promise<void>;
  onDispose(dispose: () => MaybePromise<void>): void;
}

export interface ConfigSchema<C> {
  parse(input: unknown): C;
}

type Setup = (context: PluginContext) => MaybePromise<void>;

export interface PasaPlugin {
  readonly manifest: PluginManifest;
  prepare(config: unknown): Setup;
}

interface PluginDefinition<C> {
  readonly manifest: PluginManifest;
  setup(context: PluginContext, config: C): MaybePromise<void>;
}

type ConfiguredPlugin<C> = PluginDefinition<NoInfer<C>> & { readonly schema: ConfigSchema<C> };
type UnconfiguredPlugin = PluginDefinition<undefined> & { readonly schema?: undefined };

export function definePlugin<C>(definition: ConfiguredPlugin<C>): PasaPlugin;
export function definePlugin(definition: UnconfiguredPlugin): PasaPlugin;
export function definePlugin<C>(
  definition: ConfiguredPlugin<C> | UnconfiguredPlugin,
): PasaPlugin {
  return {
    manifest: definition.manifest,
    prepare(input) {
      if (definition.schema) {
        const config = definition.schema.parse(input);
        return (context) => definition.setup(context, config);
      }
      if (input !== undefined) throw new TypeError("This plugin does not accept configuration");
      return (context) => definition.setup(context, undefined);
    },
  };
}
