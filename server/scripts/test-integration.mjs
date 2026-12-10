import { spawnSync } from "node:child_process";

const stages = [
  ["I1", "I1 audit writer"],
  ["I2", "I2 identity and catalog"],
  ["I3", "I3 stock and ordering"],
  ["I4", "I4 expiration prerequisite"],
  ["I4", "I4 receiving"],
  ["I5", "I5 foundation"],
  ["I5", "I5 dependents"],
  ["I5", "I5 follow-up"],
  ["I6", "Full application"],
];

const target = (process.argv[2] ?? "I4").toUpperCase();
const targetIndex = stages.findLastIndex(([stage]) => stage === target);
if (targetIndex === -1) {
  console.error("Choose I1, I2, I3, I4, I5, or I6.");
  process.exit(1);
}

function runVitest(args) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, "exec", "--", "vitest", "run", ...args], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const completed = [];
for (const [stage, suite] of stages.slice(0, targetIndex + 1)) {
  if (stage === "I6") {
    console.log("\nI6 — full backend checks after the staged module tests");
    runVitest([]);
    continue;
  }
  completed.push(suite);
  console.log(`\n${suite} — run this group and rerun the earlier groups`);
  runVitest(["tests/bottom-up.test.ts", "--testNamePattern", `^(?:${completed.join("|")})`]);
}
