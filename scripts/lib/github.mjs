import { listProblems, serialize, stamp } from "./list.mjs";

const LIST_PATH = "servers.json";
const WRITE_ATTEMPTS = 6;

/** The few GitHub calls the workflows need, for one repository. */
export function github({ token, repository, apiUrl = "https://api.github.com", fetchFn = fetch }) {
  const call = async (method, path, body) => {
    const res = await fetchFn(`${apiUrl}/repos/${repository}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const err = new Error(`GitHub answered ${res.status} to ${method} ${path}`);
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  };
  const all = async (path) => {
    const items = [];
    for (let page = 1; ; page++) {
      const batch = await call("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      items.push(...batch);
      if (batch.length < 100) return items;
    }
  };
  return {
    comments: (issue) => all(`/issues/${issue}/comments`),
    comment: (issue, body) => call("POST", `/issues/${issue}/comments`, { body }),
    editComment: (id, body) => call("PATCH", `/issues/comments/${id}`, { body }),
    addLabels: (issue, labels) => call("POST", `/issues/${issue}/labels`, { labels }),
    removeLabel: (issue, label) =>
      call("DELETE", `/issues/${issue}/labels/${encodeURIComponent(label)}`).catch((err) => {
        if (err.status !== 404) throw err;
      }),
    editIssue: (issue, change) => call("PATCH", `/issues/${issue}`, change),
    openIssue: (issue) => call("POST", "/issues", issue),
    openIssues: (query) =>
      all(`/issues?state=open&${new URLSearchParams(query)}`).then((l) => l.filter((i) => !i.pull_request)),
    readList: async () => {
      const file = await call("GET", `/contents/${LIST_PATH}`);
      return { list: JSON.parse(Buffer.from(file.content, "base64").toString("utf8")), sha: file.sha };
    },
    /**
     * Changes the list in one commit. `change` edits the list it is given and returns the commit subject, or ""
     * to leave the list alone. When another run wrote first, GitHub refuses the write and `change` runs again on
     * the new list, so neither change is lost.
     */
    async updateList(change, now) {
      for (let attempt = 1; ; attempt++) {
        const { list, sha } = await this.readList();
        const message = change(list);
        if (!message) return false;
        list.generated_at = stamp(now);
        const problems = listProblems(list);
        if (problems.length > 0) throw new Error(`Refusing to write a broken list:\n${problems.join("\n")}`);
        const content = Buffer.from(serialize(list)).toString("base64");
        try {
          await call("PUT", `/contents/${LIST_PATH}`, { message, content, sha });
          return true;
        } catch (err) {
          if (err.status !== 409 || attempt === WRITE_ATTEMPTS) throw err;
        }
      }
    },
  };
}
