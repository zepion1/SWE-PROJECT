// M01 Identity and Authorization: driver for beginSignIn(username, password) then verifyCode(challengeId, otp) -> Session
import { SEED_PASSWORD } from "../db/seed";
import { DEV_SIGN_IN_CODE } from "../adapters/stubs";
import { defineDriver } from "./harness";

const sampleInput = { username: "manager", password: SEED_PASSWORD, code: DEV_SIGN_IN_CODE };

export default defineDriver("M01 Identity and Authorization", sampleInput, async (ctx, input) => {
  const challenge = await ctx.identity.beginSignIn({ username: input.username, password: input.password }, "driver");
  return ctx.identity.verifyCode({ challengeId: challenge.challengeId, code: input.code }, "driver");
});
