import assert from "node:assert/strict";
import { test } from "node:test";
import { changeBody, handleIssue } from "../scripts/apply.mjs";
import { putRow, stamp } from "../scripts/lib/list.mjs";
import { BOT, NOW, OTHER_CODE, card, fakeGithub, formBody, listWith, up } from "./fakes.mjs";

const HOST = "chat.example.org:8443";
const OWNER = "J3vb";

function setup({ list, answer = up() } = {}) {
  const hub = fakeGithub(list);
  const run = { answer };
  const deps = { gh: hub.gh, probe: async () => run.answer, now: () => NOW };
  const send = (issue, action, label, sender = OWNER) =>
    handleIssue({ action, issue: { ...issue }, label: { name: label }, sender: { login: sender }, repository: { owner: { login: OWNER } } }, deps);
  /** The maintainer adds a label. */
  const label = (issue, name, sender) => {
    issue.labels.push(name);
    return send(issue, "labeled", name, sender);
  };
  return { hub, run, send, label };
}

test("a good application is checked, approved and listed", async () => {
  const { hub, send, label } = setup();
  const issue = hub.addIssue({ body: formBody("https://Chat.Example.org:8443/") });
  assert.equal(await send(issue, "opened"), "passed");
  assert.deepEqual(issue.labels, ["application", "checks-passed"]);
  assert.match(hub.comments[0].body, /Example Gaming/);
  assert.equal(hub.list().servers.length, 0);

  assert.equal(await label(issue, "approved"), "listed");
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
    const { hub, send, label } = setup({ answer });
    const issue = hub.addIssue({ body });
    assert.equal(await send(issue, "opened"), "failed");
    assert.deepEqual(issue.labels, ["application", "checks-failed"]);
    assert.match(hub.comments[0].body, reason);
    assert.equal(await label(issue, "approved"), "not checked");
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
  assert.equal(await send(hub.addIssue({ user: "kim", body: formBody(HOST) }), "opened"), "passed");
});

test("only the repository's owner can approve or remove", async () => {
  const { hub, send, label } = setup({ list: listWith("a.org") });
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  assert.equal(await label(issue, "approved", "alex"), "ignored");
  assert.equal(await label(hub.addIssue({ body: formBody("a.org") }), "removed", "alex"), "ignored");
  assert.deepEqual(hub.list().servers.map((r) => r.host), ["a.org"]);
});

test("text that changed after the check is shown again and not listed", async () => {
  const { hub, run, send, label } = setup();
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  run.answer = up({ description: "Something else." });
  assert.equal(await label(issue, "approved"), "changed");
  assert.equal(hub.list().servers.length, 0);
  assert.ok(!issue.labels.includes("approved"));
  assert.match(hub.comments[0].body, /Something else/);
  assert.equal(await label(issue, "approved"), "listed");
  assert.equal(hub.list().servers[0].description, "Something else.");
});

test("an application edited to another address after the check is not listed", async () => {
  const { hub, send, label } = setup();
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  issue.body = formBody("other.example.org");
  assert.equal(await label(issue, "approved"), "changed");
  assert.equal(hub.list().servers.length, 0);
});

test("a check note that a visitor wrote does not count", async () => {
  const { hub, label } = setup();
  const issue = hub.addIssue({ body: formBody(HOST) });
  hub.comments.push({ id: 1, issue: 1, user: { login: "alex" }, body: `<!-- owncord-check -->\n${changeBody(HOST, card())}` });
  assert.equal(await label(issue, "approved"), "not checked");
});

test("an approval that meets another write keeps both changes", async () => {
  const { hub, send, label } = setup();
  const issue = hub.addIssue({ body: formBody(HOST) });
  await send(issue, "opened");
  hub.beforeWrite = () => {
    hub.beforeWrite = null;
    const list = hub.list();
    putRow(list, "a.org", card(), stamp(NOW));
    hub.file = JSON.stringify(list);
    hub.sha++;
  };
  assert.equal(await label(issue, "approved"), "listed");
  assert.deepEqual(hub.list().servers.map((r) => r.host), ["a.org", HOST]);
});

test("a changed listing is approved from the bot's issue and keeps its first date", async () => {
  const list = listWith(HOST);
  list.servers[0].listed_at = "2026-12-31T00:00:00Z";
  const { hub, label } = setup({ list, answer: up({ name: "New name" }) });
  const issue = hub.addIssue({ user: BOT, body: changeBody(HOST, card({ name: "New name" })), labels: ["changed-listing"] });
  assert.equal(await label(issue, "approved"), "listed");
  assert.equal(hub.list().servers[0].name, "New name");
  assert.equal(hub.list().servers[0].listed_at, "2026-12-31T00:00:00Z");
});

test("a changed listing of a server that left does not bring it back", async () => {
  const { hub, label } = setup();
  const issue = hub.addIssue({ user: BOT, body: changeBody(HOST, card()), labels: ["changed-listing"] });
  assert.equal(await label(issue, "approved"), "gone");
  assert.equal(hub.list().servers.length, 0);
});

test("the maintainer removes a server from any issue that holds its address", async () => {
  const { hub, label } = setup({ list: listWith(HOST, "a.org") });
  const report = hub.addIssue({ body: `### Server address\n\n${HOST}\n\n### What is wrong\n\nIt is not what it says.` });
  assert.equal(await label(report, "removed"), "removed");
  assert.deepEqual(hub.list().servers.map((r) => r.host), ["a.org"]);
  assert.equal(await label(hub.addIssue({ body: report.body }), "removed"), "not listed");
});

test("a report is not taken for an application", async () => {
  const { hub, send } = setup();
  const issue = hub.addIssue({ body: `### Server address\n\n${HOST}\n\n### What is wrong\n\nSpam` });
  assert.equal(await send(issue, "opened"), "not an application");
  assert.equal(hub.comments.length, 0);
});
