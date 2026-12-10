import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export interface AppConfig {
  port: number;
  /** Absolute path to the SQLite file, or ":memory:" for tests. */
  databasePath: string;
  nodeEnv: "development" | "test" | "production";
  /**
   * Staff sign-in codes (UC-02). Both modes email the code through the mail adapter.
   * "email": a random 6-digit code (default in production).
   * "dev":   always 123456, for local demos and tests. Refused in production.
   */
  mfaMode: "email" | "dev";
  smtp?: { url: string; from: string };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = (env.NODE_ENV ?? "development") as AppConfig["nodeEnv"];
  const rawDbPath = env.DATABASE_PATH ?? "./data/pharmacy.db";
  const mfaMode = env.MFA_MODE === "email" || env.MFA_MODE === "dev" ? env.MFA_MODE : nodeEnv === "production" ? "email" : "dev";
  if (nodeEnv === "production" && mfaMode === "dev") {
    throw new Error("MFA_MODE=dev is not allowed in production");
  }
  const smtpUrl = env.SMTP_URL?.trim();
  const smtpFrom = env.SMTP_FROM?.trim();
  if (Boolean(smtpUrl) !== Boolean(smtpFrom)) throw new Error("Configure SMTP_URL and SMTP_FROM together");
  if (smtpUrl && !/^smtps?:\/\//.test(smtpUrl)) throw new Error("SMTP_URL must use smtp:// or smtps://");
  return {
    smtp: smtpUrl && smtpFrom ? { url: smtpUrl, from: smtpFrom } : undefined,
    port: Number(env.PORT ?? 3000),
    databasePath:
      nodeEnv === "test" || rawDbPath === ":memory:"
        ? ":memory:"
        : path.resolve(SERVER_ROOT, rawDbPath),
    nodeEnv,
    mfaMode,
  };
}
