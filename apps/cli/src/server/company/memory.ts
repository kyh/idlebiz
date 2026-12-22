import { MEMORY_FILE } from "@repo/domain/library";
import { BRIEF_FILE_MAX_BYTES, listPlainFiles, readPlainFile } from "../lib/plain-files.ts";
import { employeeMemoryDir } from "../paths.ts";

/** What `employeeId` wrote down for themselves, as each run of theirs is handed it. */
export const memoryBrief = (employeeId: string) => {
  const dir = employeeMemoryDir(employeeId);

  return {
    entries: listPlainFiles(dir)
      .map((e) => e.path)
      .filter((rel) => rel !== MEMORY_FILE),
    memory: readPlainFile(dir, MEMORY_FILE, BRIEF_FILE_MAX_BYTES),
  };
};

export type MemoryBrief = ReturnType<typeof memoryBrief>;
