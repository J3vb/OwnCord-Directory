import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isPublicAddress, parseHost, resolvePublic } from "../scripts/lib/host.mjs";
import { listProblems } from "../scripts/lib/list.mjs";
import * as options from "../scripts/lib/options.mjs";
import { getJson, probe, readPages } from "../scripts/lib/probe.mjs";
import { cardText } from "../scripts/lib/review.mjs";
import { codeBlock, visibleTextProblem } from "../scripts/lib/text.mjs";
import { card, listWith } from "./fakes.mjs";

test("an address is read the way people type it", () => {
  for (const [typed, host] of [
    ["chat.example.org", "chat.example.org"],
    [" https://Chat.Example.org:443/ ", "chat.example.org"],
    ["chat.example.org:8443", "chat.example.org:8443"],
    ["8.8.8.8:8443", "8.8.8.8:8443"],
    ["[2606:4700::1]:8443", "[2606:4700::1]:8443"],
  ])
    assert.equal(parseHost(typed)?.host, host, typed);
  for (const typed of ["", "localhost", "chat.example.org:0", "chat.example.org:70000", "a b.org", "999.1.1.1",
    "chat.example.org -->", "user@chat.example.org", "-a.org", "[::1", "x`y.org"])
    assert.equal(parseHost(typed), null, typed);
});

test("only public addresses are contacted", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "168.63.129.16",
    "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "2002:a00:1::"])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ["8.8.8.8", "2606:4700::1"]) assert.equal(isPublicAddress(address), true, address);
  const answers = (...list) => async () => list.map((address) => ({ address }));
  assert.equal(await resolvePublic("a.org", answers("8.8.8.8")), "8.8.8.8");
  await assert.rejects(resolvePublic("a.org", answers("8.8.8.8", "10.0.0.1")), /not on the public internet/);
  assert.deepEqual(await probe("192.168.1.1"), { state: "down", why: "the address is not on the public internet" });
});

test("text follows the server's rule for one visible line", () => {
  for (const ok of ["Friday games", "Café 🎮 ❤️ 1️⃣", "👩‍💻 team", "नमस्ते"]) assert.equal(visibleTextProblem(ok), "", ok);
  for (const bad of ["a\nb", "a\u202eb", "a\u200bb", "a\u3164", "a\u0301\u0301\u0301", "a\ufe0f", "a\u200db", "a\u2028b"])
    assert.notEqual(visibleTextProblem(bad), "", JSON.stringify(bad));
});

test("a listing cannot close its code block", () => {
  assert.equal(codeBlock("a ``` b\n@someone"), "````text\na ``` b\n@someone\n````");
});

test("a long description is shown in full, without scrolling sideways", () => {
  const shown = cardText("a.org", card({ description: `${"x".repeat(299)}y`, name: "a ```` b" }));
  assert.ok(shown.split("\n").filter((l) => /^ *x|^Desc/.test(l)).every((l) => l.length <= 94));
  assert.match(shown, /xy$/m);
  assert.match(shown, /^`{5}text\n/);
});

test("a server is asked at the address that was checked, under its own name", async () => {
  const asked = [];
  const get = async (at) => {
    asked.push(at);
    return at.path === "/api/v1/discovery" ? discovery() : info();
  };
  assert.equal((await probe("chat.example.org:8443", { resolve: async () => "8.8.8.8", get })).state, "up");
  for (const at of asked) assert.deepEqual([at.address, at.name, at.port], ["8.8.8.8", "chat.example.org", 8443]);
  assert.equal(asked.length, 2);
});

const discovery = (change = {}) => ({
  status: 200,
  cert: card().cert_sha256,
  body: { description: "Friday game nights.", tags: ["gaming"], languages: ["nl"], region: "EU", accepts_new_members: true, apply_token_hash: "aa", ...change },
});
const info = (change = {}) => ({ status: 200, body: { name: "Example", registration_mode: "open", protocol_epoch: 2, icon: "3f", ...change } });

test("the server's pages become a listing or a reason", () => {
  assert.deepEqual(readPages(discovery(), info()).problems, []);
  assert.equal(readPages({ status: 404, body: { message: "discovery is off" } }, info()).state, "off");
  assert.equal(readPages({ status: 404, body: null }, info()).state, "down");
  assert.equal(readPages({ status: 500, body: { message: "internal server error" } }, info()).state, "down");
  for (const [d, i, pattern] of [
    [{ accepts_new_members: false }, {}, /without an invite/],
    [{}, { registration_mode: "invite" }, /without an invite/],
    [{}, { protocol_epoch: 1 }, /too old/],
    [{ description: "x".repeat(301) }, {}, /description is too long/],
    [{ description: "" }, {}, /description is empty/],
    [{ tags: ["nsfw"] }, {}, /tags/],
    [{ tags: "gaming" }, {}, /tags/],
    [{ languages: ["en", "nl", "de", "fr"] }, {}, /languages/],
    [{ region: "MARS" }, {}, /region/],
    [{}, { name: 5 }, /name is empty/],
  ])
    assert.match(readPages(discovery(d), info(i)).problems.join(" "), pattern);
});

test("a page is read over a self-signed certificate, with its fingerprint, a size limit and a time limit", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "directory-"));
  t.after(() => rmSync(dir, { recursive: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test",
    "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem")], { stdio: "ignore" });
  const cert = readFileSync(join(dir, "c.pem"));
  const server = createServer({ key: readFileSync(join(dir, "k.pem")), cert }, (req, res) => {
    if (req.url === "/slow") return;
    if (req.url === "/switch") return res.socket.write("HTTP/1.1 101 Go\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n");
    if (req.url === "/moved") return res.writeHead(302, { location: "/ok" }).end();
    res.end(req.url === "/large" ? "x".repeat(100_000) : JSON.stringify({ host: req.headers.host }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.closeAllConnections());
  t.after(() => server.close());
  const at = { address: "127.0.0.1", name: "chat.example.org", port: server.address().port };
  const ok = await getJson({ ...at, path: "/ok" });
  assert.deepEqual(ok.body, { host: `chat.example.org:${at.port}` });
  assert.equal(ok.cert, new X509Certificate(cert).fingerprint256.toLowerCase());
  assert.equal((await getJson({ ...at, path: "/moved" })).status, 302);
  await assert.rejects(getJson({ ...at, path: "/large" }), /too large/);
  await assert.rejects(getJson({ ...at, path: "/switch" }), /closed the connection/);
  await assert.rejects(getJson({ ...at, path: "/slow", timeoutMs: 100 }), /did not answer in time/);
});

test("the published list and the schema agree with the scripts", () => {
  const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  assert.deepEqual(listProblems(read("../servers.json")), []);
  const row = read("../schema/servers.schema.json").$defs.server;
  assert.deepEqual(row.properties.tags.items.enum, options.TAGS);
  assert.deepEqual(row.properties.region.enum, options.REGIONS);
  assert.deepEqual(row.properties.status.enum, options.STATUS);
  assert.deepEqual(row.properties.registration.enum, options.REGISTRATION);
  assert.equal(row.properties.tags.maxItems, options.MAX_TAGS);
  assert.equal(row.properties.languages.maxItems, options.MAX_LANGUAGES);
  assert.equal(row.properties.description.maxLength, options.MAX_DESCRIPTION);
  assert.deepEqual(Object.keys(listWith("a.org").servers[0]).sort(), [...row.required].sort());
});

test("a broken list is noticed", () => {
  assert.deepEqual(listProblems(listWith("a.org", "b.org:8443")), []);
  for (const change of [{ host: "A.org" }, { id: "00000000" }, { status: "fine" }, { extra: 1 }, { last_seen: "now" },
    { cert_sha256: "" }, { registration: "invite" }]) {
    const list = listWith("a.org");
    Object.assign(list.servers[0], change);
    assert.notDeepEqual(listProblems(list), [], JSON.stringify(change));
  }
});
