import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const agentTag = process.argv[2] || "unknown-agent";
const summary = process.argv[3] || "Checkpoint pass";
const nextStep = process.argv[4] || "Continue next block in prompts/";
const testSummary = process.argv[5] || "not-run";

function run(cmd) {
  try {
    return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

const now = new Date().toISOString();
const branch = run("git rev-parse --abbrev-ref HEAD") || "uncommitted";
const commit = run("git rev-parse --short HEAD") || "no-commit";
const changedFiles = run("git status --porcelain")
  .split(/\r?\n/)
  .filter(Boolean);

const statePath = path.join(root, "state", "relay.json");
let state = { project: "XRPL-Sentinel", entries: [] };
if (fs.existsSync(statePath)) {
  try {
    state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {}
}

const entry = {
  passNumber: state.entries.length + 1,
  timestamp: now,
  agent: agentTag,
  branch,
  commit,
  testSummary,
  summary,
  nextStep,
  changedFiles
};

state.lastUpdated = now;
state.activeBranch = branch;
state.lastCommit = commit;
state.nextAction = nextStep;
state.entries.push(entry);

fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", "utf8");

const appendixPath = path.join(root, "docs", "RELAY_APPENDIX.md");
const header = `# XRPL SENTINEL — LIVE RELAY APPENDIX & HANDOFF LOG

> **Auto-maintained by \`scripts/relay-checkpoint.mjs\`.** Every model/account pass appends its branch, commit, test verification, and exact next action here. Never delete prior entries or branches.

- **Latest Branch:** \`${branch}\`
- **Latest Commit:** \`${commit}\`
- **Last Updated:** ${now}
- **Next Action:** ${nextStep}

---

## Chronological Pass Ledger
`;

const renderedEntries = state.entries
  .slice()
  .reverse()
  .map(
    (e) => `### Pass #${e.passNumber} — ${e.timestamp} (${e.agent})
- **Branch:** \`${e.branch}\` (\`${e.commit}\`)
- **Tests / Verification:** ${e.testSummary}
- **What Was Done:** ${e.summary}
- **Next Step for Following Account:** ${e.nextStep}
- **Changed Files (${e.changedFiles.length}):** ${e.changedFiles.length ? e.changedFiles.map((f) => `\`${f}\``).join(", ") : "Clean working tree"}
`
  )
  .join("\n---\n\n");

fs.writeFileSync(appendixPath, header + "\n" + renderedEntries, "utf8");
console.log(`[OK] Updated state/relay.json and docs/RELAY_APPENDIX.md (Pass #${entry.passNumber} on ${branch})`);
