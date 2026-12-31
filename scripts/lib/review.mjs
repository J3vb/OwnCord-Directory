import { parseHost } from "./host.mjs";
import { reviewedHash } from "./list.mjs";
import { codeBlock } from "./text.mjs";

export const BOT = "github-actions[bot]";
export const LABEL = {
  application: "application",
  passed: "checks-passed",
  failed: "checks-failed",
  approved: "approved",
  changed: "changed-listing",
  removed: "removed",
};

const MARKER = /<!-- owncord-review (\{[^\n]*\}) -->/;

/** The hidden line that ties an approval to the exact text the maintainer saw. */
export const marker = (host, card) =>
  `<!-- owncord-review ${JSON.stringify({ host, hash: reviewedHash(host, card) })} -->`;

/** What was reviewed in a text the bot wrote, or null. Never pass text a visitor wrote. */
export function readMarker(body) {
  const m = MARKER.exec(body ?? "");
  if (!m) return null;
  try {
    const { host, hash } = JSON.parse(m[1]);
    return parseHost(host)?.host === host && /^[0-9a-f]{64}$/.test(hash) ? { host, hash } : null;
  } catch {
    return null;
  }
}

/** The answer under one heading of an issue form. */
export function formField(body, label) {
  const lines = String(body ?? "").replace(/\r/g, "").split("\n");
  const start = lines.indexOf(`### ${label}`);
  if (start < 0) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("### "));
  const value = rest.slice(0, end < 0 ? undefined : end).join("\n").trim();
  return value === "_No response_" ? "" : value;
}

/** A listing as the maintainer reads it. */
export const cardText = (host, card) =>
  codeBlock(
    [
      `Address:      ${host}`,
      `Name:         ${card.name}`,
      `Description:  ${card.description}`,
      `Tags:         ${card.tags.join(", ") || "none"}`,
      `Languages:    ${card.languages.join(", ") || "none"}`,
      `Region:       ${card.region || "not set"}`,
      `Registration: ${card.registration}`,
      `Certificate:  ${card.cert_sha256}`,
    ].join("\n"),
  );
