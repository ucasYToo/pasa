import type { Capability, Grant, Peer } from "./store.js";
import { check, type Frame } from "./wire.js";

import type { MeshMode as Permission, MeshPolicy as Policy } from "@pasa/types";
export type { Permission, Policy };

const permission = (value: unknown): value is Permission =>
  value === "deny" || value === "allow" || value === "pa" || value === "owner";

export function readPolicy(value: unknown): Policy {
  check(value && typeof value === "object" && !Array.isArray(value));
  check(Object.keys(value).every(k => ["consult", "dispatch", "reply", "rules"].includes(k)));
  const { consult, dispatch, reply = "owner", rules } = value as Frame;
  check(permission(consult) && permission(dispatch));
  check(permission(reply) && reply !== "deny");
  check(rules === undefined || (typeof rules === "string" && rules.length <= 2000 && !rules.includes("\0")));
  return { consult, dispatch, reply, ...(rules?.trim() && { rules: rules.trim() }) };
}

// A policy restricts concrete credentials. No policy edit creates a Worker,
// a route back to the caller, or another capability on a legacy credential.
export const axis = (capability: Capability) => capability === "worker" ? "dispatch" : "consult";
export function singleLane(capability: Capability, reply?: unknown, rules?: unknown): Policy {
  return readPolicy({ ...(axis(capability) === "dispatch"
    ? { consult: "deny", dispatch: "allow" }
    : { consult: "allow", dispatch: "deny" }), reply, rules });
}
export function policyOf(link: Grant | Peer): Policy {
  return link.policy ? readPolicy(link.policy) : singleLane(link.capability);
}
export const mode = (link: Grant | Peer) => policyOf(link)[axis(link.capability)];
export const publicPolicy = ({ consult, dispatch, reply }: Policy) => ({ consult, dispatch, reply });
