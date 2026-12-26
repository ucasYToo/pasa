import type { EventKey, PasaPlugin, ServiceKey } from "@pasa/types";

export const counterKey: ServiceKey<{ read(): number }>;
export const milestone: EventKey<{ completed: number }>;
export const counterPlugin: PasaPlugin;
export function createReporter(write: (line: string) => void): PasaPlugin;
