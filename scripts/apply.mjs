// Runs on issue events: checks an application, and changes the list when the maintainer adds a label.
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { github } from "./lib/github.mjs";
import { parseHost } from "./lib/host.mjs";
import { findRow, putRow, removeRow, reviewedHash, stamp } from "./lib/list.mjs";
import { MAX_OPEN_APPLICATIONS } from "./lib/options.mjs";
import { probe } from "./lib/probe.mjs";
import { BOT, LABEL, cardText, formField, marker, readMarker } from "./lib/review.mjs";
import { codeBlock } from "./lib/text.mjs";

const CHECK_NOTE = "<!-- owncord-check -->";
const ADDRESS = "Server address";
const CODE = "Code from the admin panel";

/** Whether `code` is the one behind the hash the server shows; only the server's owner is told the code. */
export function codeMatches(code, hash) {
  if (!/^[0-9a-f]{64}$/.test(code) || !/^[0-9a-f]{64}$/.test(hash)) return false;
  return timingSafeEqual(createHash("sha256").update(code).digest(), Buffer.from(hash, "hex"));
}

const application = (issue) => {
  const address = formField(issue.body, ADDRESS);
  const code = formField(issue.body, CODE);
  return address && code ? { address, code: code.toLowerCase() } : null;
};

/** Reads the server and says what still stands in the way of listing it. */
async function examine({ address, code }, deps) {
  const parsed = parseHost(address);
  if (!parsed)
    return { problems: ["The address is not valid. Write it like `chat.example.org` or `chat.example.org:8443`."] };
  const seen = await deps.probe(parsed.host);
  if (seen.state === "off")
    return { problems: ["Discovery is off on this server. Turn it on in the admin panel, under Settings, and save."] };
  if (seen.state === "down")
    return {
      problems: [`The server could not be read from the internet. The reason given was:\n\n${codeBlock(seen.why)}`],
    };
  const problems = [...seen.problems];
  if (!codeMatches(code, seen.tokenHash))
    problems.push(
      "The code is not the one this server made. Use the **Apply on GitHub** button in the admin panel; it fills in the right code.",
    );
  return { host: parsed.host, card: seen.card, problems };
}

/** Writes the one check comment of an application, over the earlier one when there is one. */
async function writeCheck(gh, issue, body) {
  const old = (await gh.comments(issue)).find((c) => c.user?.login === BOT && c.body.startsWith(CHECK_NOTE));
  const text = `${CHECK_NOTE}\n${body}`;
  return old ? gh.editComment(old.id, text) : gh.comment(issue, text);
}

async function fail(gh, number, problems) {
  await writeCheck(
    gh,
    number,
    `This server cannot be listed yet:\n\n${problems.map((p) => `- ${p}`).join("\n")}\n\nTo check again, close this issue and reopen it, or edit it.`,
  );
  await gh.removeLabel(number, LABEL.passed);
  await gh.addLabels(number, [LABEL.failed]);
}

async function pass(gh, number, host, card, intro) {
  await writeCheck(gh, number, `${intro}\n\n${cardText(host, card)}\n${marker(host, card)}`);
  await gh.removeLabel(number, LABEL.failed);
  await gh.addLabels(number, [LABEL.passed]);
}

async function check(issue, deps) {
  const { gh } = deps;
  const form = application(issue);
  if (!form) return "not an application";
  await gh.removeLabel(issue.number, LABEL.approved);
  await gh.addLabels(issue.number, [LABEL.application]);
  const open = await gh.openIssues({ creator: issue.user.login, labels: LABEL.application });
  if (open.filter((i) => i.number !== issue.number).length >= MAX_OPEN_APPLICATIONS) {
    await fail(gh, issue.number, [
      `You already have ${MAX_OPEN_APPLICATIONS} open applications. Close one, or wait until one is handled.`,
    ]);
    return "too many";
  }
  const { host, card, problems } = await examine(form, deps);
  if (host && findRow((await gh.readList()).list, host))
    problems.push("This server is already in the list. Changes you save on the server reach the list by themselves.");
  if (problems.length > 0) {
    await fail(gh, issue.number, problems);
    return "failed";
  }
  await pass(gh, issue.number, host, card, "The checks passed. The maintainer looks at every server before it is listed. This is what the list will show:");
  return "passed";
}

/** What the maintainer had in front of them: the bot's own check comment, or the bot's own issue. */
async function reviewed(gh, issue) {
  if (issue.user.login === BOT) return readMarker(issue.body);
  const note = (await gh.comments(issue.number)).find(
    (c) => c.user?.login === BOT && c.body.startsWith(CHECK_NOTE),
  );
  return readMarker(note?.body);
}

async function approve(issue, deps) {
  const { gh, now } = deps;
  const seen = await reviewed(gh, issue);
  if (!seen) {
    await gh.removeLabel(issue.number, LABEL.approved);
    await gh.comment(issue.number, "Not listed: the checks of this issue have not passed.");
    return "not checked";
  }
  const own = issue.user.login === BOT;
  let host = seen.host;
  let card;
  let problems;
  if (own) {
    const answer = await deps.probe(host);
    card = answer.card;
    problems = answer.state === "up" ? answer.problems : [`The server could not be read (${answer.state}).`];
  } else {
    ({ host, card, problems } = await examine(application(issue) ?? { address: "", code: "" }, deps));
  }
  if (problems.length > 0) {
    await gh.removeLabel(issue.number, LABEL.approved);
    if (own) await gh.comment(issue.number, `Not changed:\n\n${problems.map((p) => `- ${p}`).join("\n")}`);
    else await fail(gh, issue.number, problems);
    return "failed";
  }
  if (host !== seen.host || reviewedHash(host, card) !== seen.hash) {
    await gh.removeLabel(issue.number, LABEL.approved);
    if (own) await gh.editIssue(issue.number, { body: changeBody(host, card) });
    else await pass(gh, issue.number, host, card, "The server's text changed after the last check. This is the new text:");
    await gh.comment(issue.number, "Not listed yet: the text changed after the check. Read it again, then add the label again.");
    return "changed";
  }
  let gone = false;
  await gh.updateList((list) => {
    gone = own && !findRow(list, host);
    if (gone) return "";
    putRow(list, host, card, stamp(now()));
    return `${own ? "Update" : "List"} ${host} (#${issue.number})`;
  }, now());
  await gh.comment(
    issue.number,
    gone
      ? "Nothing changed: this server is no longer in the list."
      : "Done. The list is updated, and the apps show it within a few hours. To leave the list, turn Discovery off on the server.",
  );
  await gh.editIssue(issue.number, { state: "closed", state_reason: gone ? "not_planned" : "completed" });
  return gone ? "gone" : "listed";
}

/** The text of the issue that asks the maintainer to look at a changed listing. */
export const changeBody = (host, card) =>
  `A listed server changed its name, description or tags. The list keeps the old text until this issue gets the \`${LABEL.approved}\` label. Add \`${LABEL.removed}\` instead to take the server out of the list.\n\nThe new text:\n\n${cardText(host, card)}\n${marker(host, card)}`;

async function remove(issue, deps) {
  const { gh, now } = deps;
  const typed = issue.user.login === BOT ? readMarker(issue.body)?.host : parseHost(formField(issue.body, ADDRESS))?.host;
  const done =
    typed !== undefined &&
    (await gh.updateList((list) => (removeRow(list, typed) ? `Remove ${typed} (#${issue.number})` : ""), now()));
  if (!done) {
    await gh.removeLabel(issue.number, LABEL.removed);
    await gh.comment(issue.number, "Nothing was removed: the address in this issue is not in the list.");
    return "not listed";
  }
  await gh.comment(issue.number, "Done. The server is out of the list. The apps stop showing it within a few hours.");
  await gh.editIssue(issue.number, { state: "closed", state_reason: "completed" });
  return "removed";
}

/** Handles one `issues` event. Only the repository's owner can approve or remove. */
export async function handleIssue(event, deps) {
  const { action, issue, label, sender, repository } = event;
  if (action === "labeled") {
    if (sender.login !== repository.owner.login || issue.state !== "open") return "ignored";
    if (label.name === LABEL.approved) return approve(issue, deps);
    if (label.name === LABEL.removed) return remove(issue, deps);
    return "ignored";
  }
  if (issue.user.login === BOT || issue.state !== "open") return "ignored";
  return check(issue, deps);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const env = process.env;
  const gh = github({ token: env.GITHUB_TOKEN, repository: env.GITHUB_REPOSITORY, apiUrl: env.GITHUB_API_URL });
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  console.log(await handleIssue(event, { gh, probe, now: () => new Date() }));
}
