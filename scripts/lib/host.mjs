import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

/** A typed address as { host, name, port }, or null when it is not one. `host` is how the list spells it. */
export function parseHost(raw) {
  const text = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(https|wss):\/\//, "")
    .replace(/\/.*$/, "");
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(text);
  if (!m) return null;
  const name = m[1].replace(/^\[|\]$/g, "");
  const port = m[2] === undefined ? 443 : Number(m[2]);
  if (port < 1 || port > 65535) return null;
  if (m[1].startsWith("[") ? isIP(name) !== 6 : isIP(name) !== 4 && !NAME.test(name)) return null;
  if (isIP(name) === 0 && /^\d+$/.test(name.split(".").at(-1))) return null;
  return { host: m[1] + (port === 443 ? "" : `:${port}`), name, port };
}

/** The list's short id for an address. */
export const hostId = (host) => createHash("sha256").update(host).digest("hex").slice(0, 8);

const reserved = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["168.63.129.16", 32],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  reserved.addSubnet(net, bits, "ipv4");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
])
  reserved.addSubnet(net, bits, "ipv6");

export function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !reserved.check(address, "ipv4");
  return family === 6 && publicV6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}

/** The address to connect to. Refuses a name that leads into a private network, so a check never goes there. */
export async function resolvePublic(name, lookupAll = lookup) {
  if (isIP(name)) {
    if (!isPublicAddress(name)) throw new Error("the address is not on the public internet");
    return name;
  }
  const found = await lookupAll(name, { all: true, order: "ipv4first" });
  if (found.length === 0) throw new Error("the address does not exist");
  if (!found.every((a) => isPublicAddress(a.address)))
    throw new Error("the address is not on the public internet");
  return found[0].address;
}
