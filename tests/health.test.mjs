import assert from "node:assert/strict";
import { test } from "node:test";
import { checkHealth } from "../scripts/health.mjs";
import { changeBody } from "../scripts/apply.mjs";
import { NOW, card, fakeGithub, listWith, up } from "./fakes.mjs";

const DOWN = { state: "down", why: "no answer" };
const days = (n) => new Date(NOW.getTime() + n * 86_400_000);

function setup(answers, now = NOW) {
  const hub = fakeGithub(listWith(...Object.keys(answers)));
  const asked = [];
  const check = (at = now) =>
    checkHealth({
      gh: hub.gh,
      now: () => at,
      wait: async () => {},
      probe: async (host) => {
        asked.push(host);
        const answer = answers[host];
        return Array.isArray(answer) ? answer.shift() : answer;
      },
    });
  return { hub, check, asked, answers };
}
const row = (hub, host) => hub.list().servers.find((r) => r.host === host);

test("what a server says about itself is kept up to date", async () => {
  const { hub, check } = setup({ "a.org": up({ region: "NA", registration: "approval" }) }, days(1));
  await check();
  assert.equal(row(hub, "a.org").region, "NA");
  assert.equal(row(hub, "a.org").registration, "approval");
  assert.equal(row(hub, "a.org").last_seen, "2027-01-11T12:00:00Z");
  assert.equal(hub.issues.length, 0);
});

test("a server that is down is offline first and leaves after 14 days", async () => {
  const { hub, check } = setup({ "a.org": DOWN, "b.org": up() });
  await check(days(13));
  assert.equal(row(hub, "a.org").status, "offline");
  await check(days(14));
  assert.equal(row(hub, "a.org"), undefined);
  assert.equal(hub.commits.at(-1), "Health check: remove a.org");
});

test("one missed answer is asked again", async () => {
  const { hub, check, asked } = setup({ "a.org": [DOWN, up()] });
  await check();
  assert.equal(asked.length, 2);
  assert.equal(row(hub, "a.org").status, "online");
});

test("a server that switched Discovery off leaves at once", async () => {
  const { hub, check } = setup({ "a.org": { state: "off" }, "b.org": up() });
  await check();
  assert.deepEqual(hub.list().servers.map((r) => r.host), ["b.org"]);
});

test("a server that takes no new members is hidden and comes back", async () => {
  const { hub, check, answers } = setup({ "a.org": up({ registration: "invite" }, { problems: ["No new members."] }) });
  await check();
  assert.equal(row(hub, "a.org").status, "hidden");
  assert.equal(row(hub, "a.org").registration, "open");
  answers["a.org"] = up();
  await check();
  assert.equal(row(hub, "a.org").status, "online");
});

test("nothing changes when no server answers", async () => {
  const { hub, check } = setup({ "a.org": DOWN, "b.org": DOWN }, days(30));
  await assert.rejects(check(), /No listed server answered/);
  assert.equal(hub.commits.length, 0);
});

test("changed text waits in one issue while the approved text stays", async () => {
  const { hub, check, answers } = setup({ "a.org": up({ description: "New text." }) });
  await check();
  await check();
  assert.equal(row(hub, "a.org").description, "Friday game nights.");
  assert.equal(hub.issues.length, 1);
  assert.match(hub.issues[0].body, /New text\./);

  answers["a.org"] = up({ description: "Newer text." });
  await check();
  assert.equal(hub.issues.length, 1);
  assert.match(hub.issues[0].body, /Newer text\./);

  answers["a.org"] = up({}, { problems: ["No new members."] });
  await check();
  assert.equal(hub.issues[0].state, "open");

  answers["a.org"] = up();
  await check();
  assert.equal(hub.issues[0].state, "closed");
});

test("a text that the maintainer refused is not asked about again, and a newer one is", async () => {
  const { hub, check, answers } = setup({ "a.org": up({ description: "New text." }) });
  await check();
  hub.issues[0].state = "closed";
  await check();
  assert.equal(hub.issues.length, 1);
  answers["a.org"] = up({ description: "Newer text." });
  await check();
  assert.equal(hub.issues.length, 2);
});

test("a text that went away by itself is asked about when it comes back", async () => {
  const { hub, check, answers } = setup({ "a.org": up({ description: "New text." }) });
  await check();
  answers["a.org"] = up();
  await check();
  answers["a.org"] = up({ description: "New text." });
  await check();
  assert.deepEqual(hub.issues.map((i) => i.state), ["closed", "open"]);
});

test("a visitor's issue does not stand in for the bot's", async () => {
  const { hub, check } = setup({ "a.org": up({ description: "New text." }) });
  const body = changeBody("a.org", card({ description: "New text." }));
  hub.addIssue({ body, labels: ["changed-listing"] });
  hub.addIssue({ body, labels: ["changed-listing"] }).state = "closed";
  await check();
  assert.equal(hub.issues.length, 3);
  assert.equal(hub.issues[0].state, "open");
});

test("an empty list is written again now and then", async () => {
  const { hub, check } = setup({});
  await check(days(1));
  assert.equal(hub.commits.length, 0);
  await check(days(7));
  assert.deepEqual(hub.commits, ["Refresh the empty list"]);
});
