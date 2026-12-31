import { parseHost } from "./host.mjs";
import { reviewedHash } from "./list.mjs";
import { codeBlock } from "./text.mjs";

export const BOT = "github-actions[bot]";
export const LABEL = {
  application: "application",
  passed: "checks-passed",
  failed: "checks-failed",
  changed: "changed-listing",
};

const COMMAND = /^\/(approve|remove)\s+(\S+)$/;
const CODE_LENGTH = 20;
const LINE_LENGTH = 80;

/** The code that names one exact text of one server: approving it approves that text and no other. */
export const approvalCode = (host, card) => reviewedHash(host, card).slice(0, CODE_LENGTH);

/** What the maintainer orders in a comment, or null when it is an ordinary comment. */
export function readCommand(body) {
  const m = COMMAND.exec(String(body ?? "").trim());
  return m && { name: m[1], value: m[2] };
}

// The marker counts only as the first line: everything under it holds text that a listed server chose.
const MARKER = /^<!-- owncord-review (\{[^\n]*\}) -->\r?\n/;

/** The hidden first line that says which server and which text an issue is about. */
export const marker = (host, card) =>
  `<!-- owncord-review ${JSON.stringify({ host, hash: reviewedHash(host, card) })} -->`;

/** What an issue that the bot wrote is about, or null. Never pass text a visitor wrote. */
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

/** `text` in lines short enough to be read without scrolling sideways. */
function wrap(text) {
  const chars = [...text];
  const lines = [];
  for (let i = 0; i < chars.length; i += LINE_LENGTH) lines.push(chars.slice(i, i + LINE_LENGTH).join(""));
  return lines.join(`\n${" ".repeat(14)}`);
}

/** A listing as the maintainer reads it. */
export const cardText = (host, card) =>
  codeBlock(
    [
      `Address:      ${host}`,
      `Name:         ${wrap(card.name)}`,
      `Description:  ${wrap(card.description)}`,
      `Tags:         ${card.tags.join(", ") || "none"}`,
      `Languages:    ${card.languages.join(", ") || "none"}`,
      `Region:       ${card.region || "not set"}`,
      `Registration: ${card.registration}`,
      `Certificate:  ${card.cert_sha256}`,
    ].join("\n"),
  );

/** A listing with the one comment that approves it. */
export const reviewText = (host, card) =>
  `${cardText(host, card)}\n\nTo approve this text, the maintainer comments:\n\n${codeBlock(`/approve ${approvalCode(host, card)}`)}`;
