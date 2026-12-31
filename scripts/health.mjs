// Runs on a schedule: asks every listed server whether it still wants to be listed, and what it says now.
import { pathToFileURL } from "node:url";
import { changeBody, settle } from "./apply.mjs";
import { github } from "./lib/github.mjs";
import { findRow, removeRow, reviewedHash, stamp } from "./lib/list.mjs";
import { REMOVE_AFTER_DAYS } from "./lib/options.mjs";
import { probe } from "./lib/probe.mjs";
import { BOT, LABEL, readMarker } from "./lib/review.mjs";

const AT_ONCE = 10;
const ATTEMPTS = 3;
const RETRY_WAIT_MS = 20_000;
const DAY_MS = 86_400_000;
/** An untouched list is written again after this long, because GitHub stops the schedule of a quiet repository. */
const REFRESH_DAYS = 7;

async function askPatiently(host, deps) {
  let answer;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    answer = await deps.probe(host);
    if (answer.state !== "down") return answer;
    if (attempt < ATTEMPTS) await deps.wait(RETRY_WAIT_MS);
  }
  return answer;
}

async function askAll(hosts, deps) {
  const answers = new Map();
  const queue = [...hosts];
  const worker = async () => {
    for (let host = queue.shift(); host !== undefined; host = queue.shift())
      answers.set(host, await askPatiently(host, deps));
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, worker));
  return answers;
}

/** Applies one answer to its row; returns whether the row stays. The approved text is left as it is. */
export function applyAnswer(row, answer, now) {
  if (answer.state === "off") return false;
  if (answer.state === "down") {
    row.status = "offline";
    return now.getTime() - Date.parse(row.last_seen) < REMOVE_AFTER_DAYS * DAY_MS;
  }
  row.last_seen = stamp(now);
  row.status = answer.problems.length > 0 ? "hidden" : "online";
  if (row.status === "online") {
    for (const key of ["languages", "region", "registration", "icon_hash", "cert_sha256", "protocol_epoch"])
      row[key] = answer.card[key];
  }
  return true;
}

/** Keeps one open issue per server whose text differs from what was approved, and closes those that are settled. */
async function syncChangeIssues(list, answers, gh) {
  const wanted = new Map();
  for (const row of list.servers) {
    const answer = answers.get(row.host);
    if (answer?.state !== "up" || answer.problems.length > 0) continue;
    if (reviewedHash(row.host, answer.card) !== reviewedHash(row.host, row)) wanted.set(row.host, answer.card);
  }
  const mine = async (query) => (await gh.issues({ labels: LABEL.changed, ...query })).filter((i) => i.user.login === BOT);
  const open = await mine({ state: "open" });
  for (const issue of open) {
    const seen = readMarker(issue.body);
    const card = seen && wanted.get(seen.host);
    if (card) {
      wanted.delete(seen.host);
      if (reviewedHash(seen.host, card) !== seen.hash)
        await gh.editIssue(issue.number, { body: changeBody(seen.host, card) });
      continue;
    }
    const row = seen && findRow(list, seen.host);
    const answer = row && answers.get(row.host);
    if (row && (answer?.state !== "up" || answer.problems.length > 0)) continue;
    await gh.comment(issue.number, "Nothing left to look at: the text is the approved one again, or the server left the list.");
    await settle(gh, issue, "not_planned");
  }
  if (wanted.size === 0) return;
  const refused = new Set((await mine({ state: "closed" })).map((i) => readMarker(i.body)?.hash));
  for (const [host, card] of wanted)
    if (!refused.has(reviewedHash(host, card)))
      await gh.openIssue({
        title: `Changed listing: ${host}`,
        body: changeBody(host, card),
        labels: [LABEL.changed],
      });
}

export async function checkHealth(deps) {
  const { gh, now } = deps;
  const hosts = (await gh.readList()).list.servers.map((row) => row.host);
  const answers = await askAll(hosts, deps);
  if (hosts.length > 1 && [...answers.values()].every((a) => a.state === "down"))
    throw new Error("No listed server answered, so the fault is likely here. The list is left alone.");
  const at = now();
  await gh.updateList((list) => {
    const removed = [];
    for (const row of [...list.servers]) {
      const answer = answers.get(row.host);
      if (answer && !applyAnswer(row, answer, at)) {
        removeRow(list, row.host);
        removed.push(row.host);
      }
    }
    if (removed.length > 0) return `Health check: remove ${removed.join(", ")}`;
    if (answers.size > 0) return "Health check";
    return at.getTime() - Date.parse(list.generated_at) >= REFRESH_DAYS * DAY_MS ? "Refresh the empty list" : "";
  }, at);
  await syncChangeIssues((await gh.readList()).list, answers, gh);
  return Object.fromEntries([...answers].map(([host, a]) => [host, a.state]));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const env = process.env;
  const gh = github({ token: env.GITHUB_TOKEN, repository: env.GITHUB_REPOSITORY, apiUrl: env.GITHUB_API_URL });
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  console.log(await checkHealth({ gh, probe, wait, now: () => new Date() }));
}
