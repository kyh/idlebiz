import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { RefusalError } from "../refusal.ts";
import { MIN_SECRET_LENGTH } from "../vault/vault.ts";
import type { Unshippable } from "../vercel/deploy.ts";

const MAX_LESSON_FILE_BYTES = 100 * 1024 * 1024;

/** The most text one lesson's page may hold, in bytes. */
export const MAX_PAGE_BYTES = 100 * 1024;

/** A file buyers download, read whole as the founder signs off on it. */
export interface LessonFile {
  name: string;
  data: Buffer;
  sha256: string;
}

/** Refuse `text`, which `where` names, when a buyer would read in it a value nobody outside may. */
export const refuseUnshippable = (
  text: string | Buffer,
  where: string,
  unshippable: readonly Unshippable[],
) => {
  const held = unshippable.find(
    ({ value }) => value.length >= MIN_SECRET_LENGTH && text.includes(value),
  );

  if (held !== undefined) {
    throw new RefusalError(
      `${where} holds the value of ${held.name}, which every buyer would read: take it out first.`,
    );
  }
};

// oxlint-disable-next-line no-bitwise -- open(2) takes its flags as one bit set
const READ_IN_PLACE = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

const notPlain = (file: string) =>
  new RefusalError(
    `${file} is no plain file in the product's workspace: name one by its path from there, such as "guide/handbook.pdf", with no link on the way.`,
  );

const plainFileAt = async (workspace: string, file: string) => {
  const at = path.resolve(workspace, file);

  try {
    const [root, real, stat] = await Promise.all([realpath(workspace), realpath(at), lstat(at)]);
    const inside = path.join(root, path.relative(workspace, at));

    return real === inside &&
      real.startsWith(`${root}${path.sep}`) &&
      stat.isFile() &&
      stat.nlink === 1
      ? real
      : null;
  } catch {
    return null;
  }
};

/**
 * Read `file` of a product's workspace to sell it. Main reads it unsandboxed and any run writes
 * there, so only a plain file inside is read: no link on the way, which could lead outside, and
 * no hard link to a file the sandbox keeps from runs. One holding a value in `unshippable` is
 * refused, since every buyer would read it.
 */
export const readLessonFile = async (
  workspace: string,
  file: string,
  unshippable: readonly Unshippable[],
): Promise<LessonFile> => {
  const at = await plainFileAt(workspace, file);

  if (at === null) {
    throw notPlain(file);
  }

  const handle = await open(at, READ_IN_PLACE);

  try {
    const stat = await handle.stat();

    if (!stat.isFile() || stat.nlink !== 1) {
      throw notPlain(file);
    }

    if (stat.size === 0 || stat.size > MAX_LESSON_FILE_BYTES) {
      throw new RefusalError(
        stat.size === 0
          ? `${file} is empty: buyers would download nothing.`
          : `${file} weighs more than ${MAX_LESSON_FILE_BYTES / 1024 / 1024} MB, the most IdleBiz uploads: split it, or shrink it.`,
      );
    }

    const data = await handle.readFile();
    refuseUnshippable(data, file, unshippable);

    return {
      data,
      name: path.basename(file),
      sha256: createHash("sha256").update(data).digest("hex"),
    };
  } finally {
    await handle.close();
  }
};
