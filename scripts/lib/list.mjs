import { createHash } from "node:crypto";
import { hostId, parseHost } from "./host.mjs";
import { MAX_LIST_BYTES, SCHEMA_VERSION, STATUS, REGISTRATION } from "./options.mjs";
import { cardProblems } from "./probe.mjs";

/** The parts of a listing that a person approves: a change to one of them needs a new look. */
export const reviewedHash = (host, card) =>
  createHash("sha256")
    .update(JSON.stringify([host, card.name, card.description, card.tags]))
    .digest("hex");

export const findRow = (list, host) => list.servers.find((row) => row.host === host);

/** Adds or replaces the row of `host` with what was just read from the server. */
export function putRow(list, host, card, now) {
  const old = findRow(list, host);
  const row = {
    id: hostId(host),
    host,
    ...card,
    status: "online",
    last_seen: now,
    listed_at: old?.listed_at ?? now,
  };
  list.servers = [...list.servers.filter((r) => r.host !== host), row].sort((a, b) =>
    a.host < b.host ? -1 : 1,
  );
}

export function removeRow(list, host) {
  const before = list.servers.length;
  list.servers = list.servers.filter((row) => row.host !== host);
  return list.servers.length < before;
}

export const serialize = (list) => JSON.stringify(list, null, 2) + "\n";

const isTime = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) && !isNaN(Date.parse(v));
const ROW_KEYS =
  "id host name description tags languages region registration icon_hash cert_sha256 protocol_epoch status last_seen listed_at".split(
    " ",
  );

function rowProblems(row) {
  const problems = cardProblems(row);
  if (parseHost(row.host)?.host !== row.host) problems.push("The address is not in its short form.");
  if (row.id !== hostId(String(row.host))) problems.push("The id does not belong to the address.");
  if (!REGISTRATION.includes(row.registration)) problems.push("The registration is not open or approval.");
  if (!STATUS.includes(row.status)) problems.push("The status is unknown.");
  if (!Number.isInteger(row.protocol_epoch)) problems.push("The protocol epoch is not a number.");
  if (!/^[0-9a-f]{0,64}$/.test(row.icon_hash)) problems.push("The icon hash is not a hash.");
  if (!/^([0-9a-f]{2}(:[0-9a-f]{2}){31})$/.test(row.cert_sha256))
    problems.push("The certificate fingerprint is not a SHA-256 fingerprint.");
  if (!isTime(row.last_seen) || !isTime(row.listed_at)) problems.push("A time is not a UTC time.");
  const extra = Object.keys(row).filter((k) => !ROW_KEYS.includes(k));
  if (extra.length > 0) problems.push(`Unknown fields: ${extra.join(", ")}.`);
  return problems.map((p) => `${row.host}: ${p}`);
}

/** Everything wrong with a whole list; empty when a client can use it. */
export function listProblems(list) {
  if (list?.schema !== SCHEMA_VERSION || !Array.isArray(list.servers)) return ["The list has the wrong shape."];
  const problems = isTime(list.generated_at) ? [] : ["generated_at is not a UTC time."];
  for (const row of list.servers) problems.push(...rowProblems(row));
  if (new Set(list.servers.map((r) => r.host)).size !== list.servers.length)
    problems.push("An address is listed twice.");
  if (Buffer.byteLength(serialize(list)) > MAX_LIST_BYTES) problems.push("The list is larger than 1 MB.");
  return problems;
}

/** A time as the list writes it: UTC, whole seconds. */
export const stamp = (date) => date.toISOString().replace(/\.\d+Z$/, "Z");
