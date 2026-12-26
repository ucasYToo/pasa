/** Each adapter owns only the registrations for this exact Pasa instance. */
export interface HookAdapter {
  paths(): string[];
  registered(command: readonly string[]): boolean;
  configure(command: readonly string[], enabled: boolean): void;
}

export function shellCommand(command: readonly string[]) {
  return command.map(value => "'" + value.replaceAll("'", "'\\''") + "'").join(" ");
}

export { jsonHookAdapter } from "./json-hooks.js";
