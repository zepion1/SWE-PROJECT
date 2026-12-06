import { spawnSync } from "node:child_process";

const stages = [
  ["I1", ["tests/m13-audit-writer.test.ts"]],
  ["I2", ["tests/t01-identity.test.ts", "tests/t02-catalog.test.ts", "tests/m13-audit-log.test.ts", "tests/access-gate.test.ts"]],
  ["I3", ["tests/domain.test.ts", "tests/schema.test.ts", "tests/t04-stock-ledger.test.ts", "tests/t07-ordering.test.ts"]],
  ["I4", ["tests/t03-receiving.test.ts"]],
];

const target = process.argv[2] ?? "I4";
const targetIndex = stages.findIndex(([stage]) => stage === target.toUpperCase());
if (targetIndex === -1) {
  console.error("Choose I1, I2, I3, or I4. Run I5 and I6 using the remaining cases in the Test Plan.");
  process.exit(1);
}

const suites = [];
for (const [stage, additions] of stages.slice(0, targetIndex + 1)) {
  suites.push(...additions);
  console.log(`\n${stage} — run new cases and rerun earlier stages`);
  const result = spawnSync(process.execPath, [process.env.npm_execpath, "exec", "--", "vitest", "run", ...suites], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
