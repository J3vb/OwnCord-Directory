import assert from "node:assert/strict";
import { test } from "node:test";
import { changeBody, handleIssue } from "../scripts/apply.mjs";
import { putRow, stamp } from "../scripts/lib/list.mjs";
import { approvalCode, readMarker } from "../scripts/lib/review.mjs";
import { BOT, NOW, OTHER_CODE, card, fakeGithub, formBody, listWith, up } from "./fakes.mjs";

const HOST = "chat.example.org:8443";
const OWNER = "J3vb";

function setup({ list, answer = up() } = {}) {
  const hub = fakeGithub(list);
  const run = { answer };
  const deps = { gh: hub.gh, probe: async () => run.answer, now: () => NOW };
  const repository = { owner: { login: OWNER } };
  const send = (issue, action) => handleIssue({ action, issue: { ...issue }, repository }, deps);
  /** Someone, the maintainer when not named, writes a comment. */
  const say = (issue, body, login = OWNER) =>
    handleIssue({ action: "created", issue: { ...issue }, comment: { body, user: { login } }, repository }, deps);
  return { hub, run, send, say };
}

/** The order that approves the text shown in `shown`, copied the way the maintainer does it. */
const orderIn = (shown) => /^\/approve [0-9a-f]{20}$/m.exec(shown)[0];
const order = (change) => `/approve ${approvalCode(HOST, card(change))}`;

test("a good application is checked, approved and listed", async () => {
  const { hub, send, say } = setup();
  const issue = hub.addIssue({ body: formBody("https://Chat.Example.org:8443/") });
  assert.equal(await send(issue, "opened"), "passed");
  assert.deepEqual(issue.labels, ["application", "checks-passed"]);
  assert.match(hub.comments[0].body, /Example Gaming/);
  assert.equal(hub.list().servers.length, 0);

  assert.equal(await say(issue, orderIn(hub.comments[0].body)), "listed");
  assert.equal(hub.list().servers[0].host, HOST);
  assert.equal(hub.list().servers[0].listed_at, "2027-01-10T12:00:00Z");
  assert.deepEqual(hub.commits, [`List ${HOST} (#1)`]);
  assert.equal(issue.state, "closed");
});

test("an application is refused with the reason", async () => {
  const cases = [
    [formBody("not an address"), up(), /address is not valid/],
    [formBody(HOST), { state: "off" }, /Discovery is off/],
    [formBody(HOST), { state: "down", why: "connect ECONNREFUSED" }, /ECONNREFUSED/],
    [formBody(HOST, OTHER_CODE), up(), /code is not the one/],
    [formBody(HOST), up({}, { tokenHash: "" }), /code is not the one/],
    [formBody(HOST), up({}, { problems: ["The server is too old."] }), /too old/],
  ];
  for (const [body, answer, reason] of cases) {
    const { hub, send, say } = setup({ answer });
    const issue = hub.addIssue({ body });
    assert.equal(await send(issue, "opened"), "failed");
    assert.deepEqual(issue.labels, ["application", "checks-failed"]);
    assert.match(hub.comments[0].body, reason);
    assert.equal(await say(issue, order()), "failed");
    assert.equal(hub.list().servers.length, 0);
  }
});

test("a new check replaces the old answer", async () => {
  const { hub, run, send } = setup({ answer: { state: "off" } });
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  run.answer = up();
  assert.equal(await send(issue, "reopened"), "passed");
  assert.equal(hub.comments.length, 1);
  assert.deepEqual(issue.labels, ["application", "checks-passed"]);
});

test("a server that is already listed is not listed twice", async () => {
  const { hub, send } = setup({ list: listWith(HOST) });
  assert.equal(await send(hub.addIssue({ body: formBody(HOST) }), "opened"), "failed");
  assert.match(hub.comments[0].body, /already in the list/);
});

test("one account can have three open applications", async () => {
  const { hub, send } = setup();
  for (let i = 0; i < 3; i++) assert.equal(await send(hub.addIssue({ body: formBody(HOST) }), "opened"), "passed");
  assert.equal(await send(hub.addIssue({ body: formBody(HOST) }), "opened"), "too many");
  assert.equal(await send(hub.issues[0], "edited"), "passed");
  assert.equal(await send(hub.addIssue({ user: "kim", body: formBody(HOST) }), "opened"), "passed");
});

test("only the repository's owner can approve or remove", async () => {
  const { hub, send, say } = setup({ list: listWith("a.org") });
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  assert.equal(await say(issue, order(), "alex"), "ignored");
  assert.equal(await say(issue, "/remove a.org", "alex"), "ignored");
  assert.deepEqual(hub.list().servers.map((r) => r.host), ["a.org"]);
});

test("text that changed after the check is shown again and not listed", async () => {
  const { hub, run, send, say } = setup();
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  const first = orderIn(hub.comments[0].body);
  run.answer = up({ description: "Something else." });
  assert.equal(await say(issue, first), "changed");
  assert.equal(hub.list().servers.length, 0);
  assert.match(hub.comments[0].body, /Something else/);
  assert.equal(await say(issue, orderIn(hub.comments[0].body)), "listed");
  assert.equal(hub.list().servers[0].description, "Something else.");
});

test("a check that ran again while the maintainer was reading does not move the approval", async () => {
  const { hub, run, send, say } = setup();
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  const read = orderIn(hub.comments[0].body);
  run.answer = up({ description: "Something else." });
  await send(issue, "edited");
  assert.equal(await say(issue, read), "changed");
  assert.equal(hub.list().servers.length, 0);
});

test("an application edited to another address after the check is not listed", async () => {
  const { hub, send, say } = setup();
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  issue.body = formBody("other.example.org");
  assert.equal(await say(issue, order()), "changed");
  assert.equal(hub.list().servers.length, 0);
});

test("a description that looks like the bot's own marker or order is only text", async () => {
  const list = listWith(HOST, "victim.org");
  const forged = `<!-- owncord-review ${JSON.stringify({ host: "victim.org", hash: "a".repeat(64) })} --> /approve ${"a".repeat(20)}`;
  const body = changeBody(HOST, card({ description: forged }));
  assert.equal(readMarker(body).host, HOST);
  assert.equal(readMarker(`Text first.\n${body}`), null);
  assert.equal(orderIn(body), order({ description: forged }));
  assert.ok(body.split("\n").every((line) => line.startsWith("<!-- ") || line.length < 260));
  const { hub, say } = setup({ list, answer: up({ description: forged }) });
  const issue = hub.addIssue({ user: BOT, body, labels: ["changed-listing"] });
  assert.equal(await say(issue, orderIn(body)), "listed");
  assert.equal(hub.list().servers.find((r) => r.host === "victim.org").description, card().description);
});

test("a check note that a visitor wrote is left alone, and theirs is not the bot's", async () => {
  const { hub, send } = setup();
  const issue = hub.addIssue({ body: formBody(HOST) });
  hub.comments.push({ id: 1, issue: 1, user: { login: "alex" }, body: "<!-- owncord-check -->\nAll fine." });
  await send(issue, "opened");
  assert.equal(hub.comments[0].body, "<!-- owncord-check -->\nAll fine.");
  assert.equal(hub.comments.length, 2);
});

test("a visitor's issue that copies the bot's marker is not a changed listing", async () => {
  const { hub, say } = setup({ list: listWith(HOST) });
  const issue = hub.addIssue({ body: changeBody(HOST, card({ name: "New name" })) });
  assert.equal(await say(issue, order({ name: "New name" })), "nothing to approve");
  assert.equal(hub.list().servers[0].name, card().name);
});

test("an ordinary comment, a closed issue and a pull request do nothing", async () => {
  const { hub, say } = setup({ list: listWith(HOST) });
  const issue = hub.addIssue({ body: formBody(HOST) });
  assert.equal(await say(issue, `Should I /remove ${HOST}?`), "ignored");
  assert.equal(await say({ ...issue, state: "closed" }, `/remove ${HOST}`), "ignored");
  assert.equal(await say({ ...issue, pull_request: {} }, `/remove ${HOST}`), "ignored");
  assert.equal(hub.list().servers.length, 1);
});

test("an approval that meets another write keeps both changes", async () => {
  const { hub, send, say } = setup();
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  hub.beforeWrite = () => {
    hub.beforeWrite = null;
    const list = hub.list();
    putRow(list, "a.org", card(), stamp(NOW));
    hub.file = JSON.stringify(list);
    hub.sha++;
  };
  assert.equal(await say(issue, order()), "listed");
  assert.deepEqual(hub.list().servers.map((r) => r.host), ["a.org", HOST]);
});

test("a changed listing is approved from the bot's issue and keeps its first date", async () => {
  const list = listWith(HOST);
  list.servers[0].listed_at = "2026-12-31T00:00:00Z";
  const { hub, say } = setup({ list, answer: up({ name: "New name" }) });
  const issue = hub.addIssue({ user: BOT, body: changeBody(HOST, card({ name: "New name" })), labels: ["changed-listing"] });
  assert.equal(await say(issue, orderIn(issue.body)), "listed");
  assert.deepEqual(issue.labels, []);
  assert.equal(hub.list().servers[0].name, "New name");
  assert.equal(hub.list().servers[0].listed_at, "2026-12-31T00:00:00Z");
});

test("a changed listing of a server that left does not bring it back", async () => {
  const { hub, say } = setup();
  const issue = hub.addIssue({ user: BOT, body: changeBody(HOST, card()), labels: ["changed-listing"] });
  assert.equal(await say(issue, order()), "gone");
  assert.equal(hub.list().servers.length, 0);
});

test("the maintainer removes the server that the comment names, not the one in the issue", async () => {
  const { hub, say } = setup({ list: listWith(HOST, "a.org", "b.org") });
  const report = hub.addIssue({ body: `### Server address\n\na.org\n\n### What is wrong\n\nIt is not what it says.` });
  assert.equal(await say(report, `/remove https://${HOST}/`), "removed");
  assert.equal(report.state, "closed");
  assert.deepEqual(hub.list().servers.map((r) => r.host), ["a.org", "b.org"]);
  assert.equal(await say(hub.addIssue({ body: "" }), `/remove ${HOST}`), "not listed");
});

test("a report is not taken for an application", async () => {
  const { hub, send } = setup();
  const issue = hub.addIssue({ body: `### Server address\n\n${HOST}\n\n### What is wrong\n\nSpam` });
  assert.equal(await send(issue, "opened"), "not an application");
  assert.equal(hub.comments.length, 0);
});
