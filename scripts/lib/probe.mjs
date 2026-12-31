import { request } from "node:https";
import { isIP } from "node:net";
import { parseHost, resolvePublic } from "./host.mjs";
import {
  MAX_DESCRIPTION,
  MAX_LANGUAGES,
  MAX_NAME_BYTES,
  MAX_TAGS,
  MIN_PROTOCOL_EPOCH,
  REGIONS,
  REGISTRATION,
  TAGS,
} from "./options.mjs";
import { visibleTextProblem } from "./text.mjs";

const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 64 * 1024;

/**
 * GET one JSON page from a server at an address that was already checked, without following redirects. Most
 * OwnCord servers sign their own certificate, so it is recorded here and not judged; people confirm it when they
 * join.
 */
export function getJson({ address, name, port, path, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(timeoutMs);
    const req = request(
      {
        host: address,
        port,
        path,
        servername: isIP(name) ? "" : name,
        headers: {
          host: (isIP(name) === 6 ? `[${name}]` : name) + (port === 443 ? "" : `:${port}`),
          accept: "application/json",
          "user-agent": "OwnCord-Directory",
        },
        rejectUnauthorized: false,
        agent: false,
        signal,
      },
      (res) => {
        const cert = res.socket.getPeerCertificate()?.fingerprint256?.toLowerCase() ?? "";
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) req.destroy(new Error("the answer is too large"));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          let body = null;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {
            // Not JSON: the caller sees null.
          }
          resolve({ status: res.statusCode, body, cert });
        });
      },
    );
    req.on("error", (err) =>
      reject(signal.aborted ? new Error("the server did not answer in time") : err),
    );
    // An answer that switches protocols ends the request with neither an answer nor an error.
    req.on("close", () => reject(new Error("the server closed the connection")));
    req.end();
  });
}

const isStringList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
const hasRepeats = (list) => new Set(list).size !== list.length;

/** What is wrong with a listing's own text and choices: one plain sentence each. */
export function cardProblems(card) {
  const problems = [];
  const text = (label, value, tooLong) => {
    if (typeof value !== "string" || value.trim() === "") return problems.push(`The ${label} is empty.`);
    if (tooLong(value)) problems.push(`The ${label} is too long.`);
    const why = visibleTextProblem(value);
    if (why) problems.push(`The ${label} ${why}.`);
  };
  text("name", card.name, (v) => Buffer.byteLength(v) > MAX_NAME_BYTES);
  text("description", card.description, (v) => [...v].length > MAX_DESCRIPTION);
  if (!isStringList(card.tags) || hasRepeats(card.tags) || card.tags.some((t) => !TAGS.includes(t)))
    problems.push("The tags are not from the fixed list.");
  else if (card.tags.length > MAX_TAGS) problems.push(`There are more than ${MAX_TAGS} tags.`);
  if (
    !isStringList(card.languages) ||
    hasRepeats(card.languages) ||
    card.languages.some((l) => !/^[a-z]{2}$/.test(l))
  )
    problems.push("The languages are not two-letter codes.");
  else if (card.languages.length > MAX_LANGUAGES)
    problems.push(`There are more than ${MAX_LANGUAGES} languages.`);
  if (!REGIONS.includes(card.region)) problems.push("The region is not from the fixed list.");
  return problems;
}

/** Reads what a server says about itself out of its two public pages. */
export function readPages(discovery, info) {
  if (discovery.status === 404 && discovery.body?.message === "discovery is off") return { state: "off" };
  if (discovery.status !== 200 || typeof discovery.body !== "object" || discovery.body === null)
    return { state: "down", why: `the discovery page answered ${discovery.status}` };
  if (info.status !== 200 || typeof info.body !== "object" || info.body === null)
    return { state: "down", why: `the server info page answered ${info.status}` };
  const d = discovery.body;
  const i = info.body;
  const card = {
    name: i.name,
    description: d.description,
    tags: d.tags,
    languages: d.languages,
    region: d.region,
    registration: i.registration_mode,
    icon_hash: typeof i.icon === "string" && /^[0-9a-f]{0,64}$/.test(i.icon) ? i.icon : "",
    cert_sha256: discovery.cert,
    protocol_epoch: i.protocol_epoch,
  };
  const problems = cardProblems(card);
  if (d.accepts_new_members !== true || !REGISTRATION.includes(i.registration_mode))
    problems.push(
      "People cannot join without an invite right now. Registration must be Open or Approval, with no lockdown.",
    );
  if (!Number.isInteger(i.protocol_epoch) || i.protocol_epoch < MIN_PROTOCOL_EPOCH)
    problems.push("The server is too old for the current apps. Update it first.");
  const tokenHash = typeof d.apply_token_hash === "string" ? d.apply_token_hash : "";
  return { state: "up", card, problems, tokenHash };
}

/** Asks one listed or applying server. Never throws: a server that cannot be reached is `down`, with the reason. */
export async function probe(host, { resolve = resolvePublic, get = getJson } = {}) {
  const parsed = parseHost(host);
  if (!parsed) return { state: "down", why: "the address is not valid" };
  try {
    const address = await resolve(parsed.name);
    const page = (path) => get({ address, name: parsed.name, port: parsed.port, path });
    return readPages(await page("/api/v1/discovery"), await page("/api/v1/server-info"));
  } catch (err) {
    return { state: "down", why: err instanceof Error ? err.message : String(err) };
  }
}
