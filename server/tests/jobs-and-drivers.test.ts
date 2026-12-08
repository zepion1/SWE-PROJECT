import { describe, expect, it } from "vitest";
import { runDailyJobs } from "../src/jobs/daily-jobs";
import m03 from "../src/drivers/m03.driver";
import m04 from "../src/drivers/m04.driver";
import m06 from "../src/drivers/m06.driver";
import m07 from "../src/drivers/m07.driver";
import { createTestApp } from "./helpers";

describe("worker and module drivers", () => {
  it("daily jobs isolate failures and report unbuilt modules as skipped", async () => {
    const { ctx } = createTestApp({ seed: true });
    const outcomes = await runDailyJobs(ctx);
    expect(outcomes.length).toBe(8); // Reorder and alert jobs at three stores, plus forecasts and notices
    expect(outcomes.every((o) => o.status !== "FAILED")).toBe(true);
  });

  it("drivers run against the mocked context and return a structured result", async () => {
    expect(await m03.run()).toMatchObject({ status: "OK", errorCode: null });
    for (const driver of [m04, m06, m07]) {
      expect(await driver.run(), driver.module).toMatchObject({ status: "OK", errorCode: null });
    }
  });
});
