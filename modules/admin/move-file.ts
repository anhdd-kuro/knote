// Moves a file, also onto another file system (#161): a backups folder
// mounted from an SMB/NFS share or another volume makes rename() fail with
// EXDEV. Then the file is copied next to its destination first and renamed
// there – so a half-written file never carries the final name – and the
// source is removed afterwards.
import { copyFileSync, renameSync, rmSync } from "node:fs";
import { copyFile } from "node:fs/promises";

const hasCode = (cause: unknown): cause is { code: unknown } => cause != null && "code" in Object(cause);

export function copyIntoPlace(from: string, to: string) {
  const part = `${to}.${process.pid}.part`;
  try {
    copyFileSync(from, part);
    renameSync(part, to);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
}

export function moveFile(from: string, to: string, rename: (a: string, b: string) => void = renameSync) {
  try {
    rename(from, to);
  } catch (error) {
    if (!hasCode(error) || error.code !== "EXDEV") throw error;
    copyIntoPlace(from, to);
    rmSync(from, { force: true });
  }
}

export async function moveFileAsync(from: string, to: string) {
  try {
    renameSync(from, to);
  } catch (error) {
    if (!hasCode(error) || error.code !== "EXDEV") throw error;
    const part = `${to}.${process.pid}.part`;
    try {
      await copyFile(from, part);
      renameSync(part, to);
    } catch (copyError) {
      rmSync(part, { force: true });
      throw copyError;
    }
    rmSync(from, { force: true });
  }
}
