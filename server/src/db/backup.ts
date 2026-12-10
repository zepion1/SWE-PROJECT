import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import type { Db } from "./connection";

/** Write a consistent snapshot to a new file, even while the app writes in WAL mode. */
export async function backupDatabase(db: Db, destination: string): Promise<void> {
  const filename = path.resolve(destination);
  await mkdir(path.dirname(filename), { recursive: true });
  const reserved = await open(filename, "wx", 0o600);
  await reserved.close();
  try {
    await db.backup(filename);
  } catch (error) {
    await rm(filename, { force: true });
    throw error;
  }
}
