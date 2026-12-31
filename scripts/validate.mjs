import { readFileSync } from "node:fs";
import { listProblems } from "./lib/list.mjs";

const problems = listProblems(JSON.parse(readFileSync(new URL("../servers.json", import.meta.url), "utf8")));
for (const problem of problems) console.error(problem);
process.exitCode = problems.length > 0 ? 1 : 0;
