import { createHash } from "node:crypto";
import { github } from "../scripts/lib/github.mjs";
import { putRow, serialize, stamp } from "../scripts/lib/list.mjs";

export const NOW = new Date("2027-01-10T12:00:00.000Z");
export const CODE = "ab".repeat(32);
export const OTHER_CODE = "cd".repeat(32);
export const BOT = "github-actions[bot]";

export const card = (change = {}) => ({
  name: "Example Gaming",
  description: "Friday game nights.",
  tags: ["gaming", "community"],
  languages: ["nl", "en"],
  region: "EU",
  registration: "open",
  icon_hash: "3f9a",
  cert_sha256: Array(32).fill("ab").join(":"),
  protocol_epoch: 2,
  ...change,
});

export const up = (change, extra = {}) => ({
  state: "up",
  card: card(change),
  problems: [],
  tokenHash: createHash("sha256").update(CODE).digest("hex"),
  ...extra,
});

export const listWith = (...hosts) => {
  const list = { schema: 1, generated_at: stamp(NOW), servers: [] };
  for (const host of hosts) putRow(list, host, card(), stamp(NOW));
  return list;
};

export const formBody = (host, code = CODE) =>
  `### Server address\n\n${host}\n\n### Code from the admin panel\n\n${code}\n\n### Rules\n\n- [X] My server follows the rules`;

/** GitHub's REST answers for one repository, kept in memory. */
export function fakeGithub(list = listWith()) {
  const state = { file: serialize(list), sha: 1, issues: [], comments: [], commits: [], beforeWrite: null };
  const reply = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status });
  const issue = (n) => state.issues.find((i) => i.number === Number(n));
  const routes = [
    ["GET", /^\/contents\/servers\.json$/, () => reply(200, { content: Buffer.from(state.file).toString("base64"), sha: String(state.sha) })],
    ["PUT", /^\/contents\/servers\.json$/, (_, body) => {
      state.beforeWrite?.();
      if (body.sha !== String(state.sha)) return reply(409, {});
      state.file = Buffer.from(body.content, "base64").toString();
      state.sha++;
      state.commits.push(body.message);
      return reply(200, {});
    }],
    ["GET", /^\/issues\/(\d+)\/comments$/, (m) => reply(200, state.comments.filter((c) => c.issue === Number(m[1])))],
    ["POST", /^\/issues\/(\d+)\/comments$/, (m, body) => {
      state.comments.push({ id: state.comments.length + 1, issue: Number(m[1]), user: { login: BOT }, body: body.body });
      return reply(201, {});
    }],
    ["PATCH", /^\/issues\/comments\/(\d+)$/, (m, body) => {
      state.comments.find((c) => c.id === Number(m[1])).body = body.body;
      return reply(200, {});
    }],
    ["POST", /^\/issues\/(\d+)\/labels$/, (m, body) => {
      const i = issue(m[1]);
      i.labels = [...new Set([...i.labels, ...body.labels])];
      return reply(200, []);
    }],
    ["DELETE", /^\/issues\/(\d+)\/labels\/(.+)$/, (m) => {
      const i = issue(m[1]);
      const label = decodeURIComponent(m[2]);
      if (!i.labels.includes(label)) return reply(404, {});
      i.labels = i.labels.filter((l) => l !== label);
      return reply(200, []);
    }],
    ["PATCH", /^\/issues\/(\d+)$/, (m, body) => reply(200, Object.assign(issue(m[1]), body))],
    ["POST", /^\/issues$/, (_, body) => {
      state.addIssue({ user: BOT, ...body });
      return reply(201, {});
    }],
    ["GET", /^\/issues$/, (_, __, query) =>
      reply(200, state.issues.filter((i) => i.state === query.get("state") &&
        (!query.get("creator") || i.user.login === query.get("creator")) &&
        (!query.get("labels") || i.labels.includes(query.get("labels")))))],
  ];
  state.addIssue = ({ user = "alex", body = "", labels = [], title = "" }) => {
    const made = { number: state.issues.length + 1, state: "open", user: { login: user }, body, labels, title };
    state.issues.push(made);
    return made;
  };
  state.list = () => JSON.parse(state.file);
  state.gh = github({
    token: "t",
    repository: "J3vb/OwnCord-Directory",
    apiUrl: "https://api.test",
    fetchFn: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      const path = pathname.replace("/repos/J3vb/OwnCord-Directory", "");
      for (const [method, pattern, run] of routes) {
        const m = method === init.method && pattern.exec(path);
        if (m) return run(m, init.body && JSON.parse(init.body), searchParams);
      }
      throw new Error(`no fake for ${init.method} ${path}`);
    },
  });
  return state;
}
