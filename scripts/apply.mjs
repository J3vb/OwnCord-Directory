// Runs on issue events: checks an application, and changes the list when the maintainer says so in a comment.
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { github } from "./lib/github.mjs";
import { parseHost } from "./lib/host.mjs";
import { findRow, putRow, removeRow, stamp } from "./lib/list.mjs";
import { MAX_OPEN_APPLICATIONS } from "./lib/options.mjs";
import { probe } from "./lib/probe.mjs";
import { BOT, LABEL, approvalCode, cardText, formField, marker, readCommand, readMarker, reviewText } from "./lib/review.mjs";
import { codeBlock } from "./lib/text.mjs";

const CHECK_NOTE = "<!-- owncord-check -->";
const ADDRESS = "Server address";
const CODE = "Code from the admin panel";

/** Whether `code` is the one behind the hash the server shows; the server tells the code to its owner alone. */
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
  await writeCheck(gh, number, `${intro}\n\n${reviewText(host, card)}`);
  await gh.removeLabel(number, LABEL.failed);
  await gh.addLabels(number, [LABEL.passed]);
}

async function check(issue, deps) {
  const { gh } = deps;
  const form = application(issue);
  if (!form) return "not an application";
  await gh.addLabels(issue.number, [LABEL.application]);
  const open = await gh.issues({ state: "open", creator: issue.user.login, labels: LABEL.application });
  if (open.filter((i) => i.number < issue.number).length >= MAX_OPEN_APPLICATIONS) {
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

/** Reads the server that an issue is about: from the form of an application, or from the bot's own issue. */
async function subject(issue, deps) {
  if (issue.user.login !== BOT) {
    const form = application(issue);
    return form && examine(form, deps);
  }
  const host = readMarker(issue.body)?.host;
  if (!host) return null;
  const { state, card, problems } = await deps.probe(host);
  return { host, card, problems: state === "up" ? problems : [`The server could not be read (${state}).`] };
}

/** Lists the text that `code` names. The server is read again here, so any other text than the approved one stops it. */
async function approve(issue, code, deps) {
  const { gh, now } = deps;
  const found = await subject(issue, deps);
  if (!found) {
    await gh.comment(issue.number, "Not listed: this issue is not an application or a changed listing.");
    return "nothing to approve";
  }
  const { host, card, problems } = found;
  const own = issue.user.login === BOT;
  if (problems.length > 0) {
    if (own) await gh.comment(issue.number, `Not changed:\n\n${problems.map((p) => `- ${p}`).join("\n")}`);
    else await fail(gh, issue.number, problems);
    return "failed";
  }
  if (code !== approvalCode(host, card)) {
    if (own) await gh.editIssue(issue.number, { body: changeBody(host, card) });
    else await pass(gh, issue.number, host, card, "This is what the server says now:");
    await gh.comment(
      issue.number,
      "Not listed: that code is not for the text the server has now. Read the text above again and use the code under it.",
    );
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
      : `Done. The apps show this within a few hours:\n\n${cardText(host, card)}\n\nTo leave the list, turn Discovery off on the server.`,
  );
  await settle(gh, issue, gone ? "not_planned" : "completed");
  return gone ? "gone" : "listed";
}

/** Closes an issue for the bot. A changed listing that keeps its label was closed by a person, which refuses the text. */
export async function settle(gh, issue, reason) {
  if (issue.user.login === BOT) await gh.removeLabel(issue.number, LABEL.changed);
  await gh.editIssue(issue.number, { state: "closed", state_reason: reason });
}

/** The text of the issue that asks the maintainer to look at a changed listing. */
export const changeBody = (host, card) =>
  `${marker(host, card)}\nA listed server changed its name, description or tags. The list keeps the old text until the new text is approved. To refuse the new text, close this issue. To take the server out of the list, comment \`/remove ${host}\`.\n\nThe new text:\n\n${reviewText(host, card)}`;

async function remove(issue, typed, deps) {
  const { gh, now } = deps;
  const host = parseHost(typed)?.host;
  const done =
    host !== undefined &&
    (await gh.updateList((list) => (removeRow(list, host) ? `Remove ${host} (#${issue.number})` : ""), now()));
  if (!done) {
    await gh.comment(issue.number, "Nothing was removed: that address is not in the list.");
    return "not listed";
  }
  await gh.comment(issue.number, `Done. \`${host}\` is out of the list. The apps stop showing it within a few hours.`);
  await settle(gh, issue, "completed");
  return "removed";
}

/** Handles one `issues` or `issue_comment` event. Only the repository's owner can approve or remove. */
export async function handleIssue(event, deps) {
  const { issue, comment, repository } = event;
  if (issue.state !== "open" || issue.pull_request) return "ignored";
  if (!comment) return issue.user.login === BOT ? "ignored" : check(issue, deps);
  const command = comment.user.login === repository.owner.login && readCommand(comment.body);
  if (!command) return "ignored";
  return command.name === "approve" ? approve(issue, command.value, deps) : remove(issue, command.value, deps);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const env = process.env;
  const gh = github({ token: env.GITHUB_TOKEN, repository: env.GITHUB_REPOSITORY, apiUrl: env.GITHUB_API_URL });
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  console.log(await handleIssue(event, { gh, probe, now: () => new Date() }));
}
