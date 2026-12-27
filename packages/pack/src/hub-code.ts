import { isIPv4 } from "node:net";
import { check, PackError, type Destination } from "./wire.js";

const prefix = "pasahub1.";
function endpoint(data: Destination) {
  check(data && typeof data.host === "string" && data.host.length <= 253 &&
    (isIPv4(data.host) ? data.host !== "0.0.0.0" : !/^[.0-9]+$/.test(data.host) &&
      data.host.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))));
  check(Number.isInteger(data.port) && data.port > 0 && data.port <= 65535);
  check(typeof data.id === "string" && /^[0-9a-f]{32}$/.test(data.id) &&
    typeof data.secret === "string" && /^[\w-]{43}$/.test(data.secret));
  const { host, port, id, secret } = data;
  return { host, port, id, secret };
}

export function hubCode(data: Destination): string {
  return prefix + Buffer.from(JSON.stringify(endpoint(data))).toString("base64url");
}

export function parseHubCode(code: unknown): Destination {
  check(typeof code === "string" && code.startsWith(prefix) && /^[\w-]{1,1024}$/.test(code.slice(prefix.length)));
  try { return endpoint(JSON.parse(Buffer.from(code.slice(prefix.length), "base64url").toString())); }
  catch { throw new PackError("invalid"); }
}
