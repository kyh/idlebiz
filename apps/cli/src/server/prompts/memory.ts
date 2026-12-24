import { MEMORY_FILE } from "@repo/domain/library";
import type { MemoryBrief } from "../company/memory.ts";
import { keptFile, listedFiles } from "./library.ts";

/** An employee's own memory as each of their tasks opens with it, and what to add to it before the run ends. */
export const memoryPreamble = (memoryDir: string, { entries, memory }: MemoryBrief) =>
  [
    `YOUR MEMORY (${memoryDir}, yours alone; this session holds nothing of your other tasks but what is written here and in the library). Other files in it: ${listedFiles(entries)}`,
    keptFile(MEMORY_FILE, memory, "Start it with the first thing worth remembering."),
    `As you learn something the next run would pay to learn again, write it down where "What you remember" says, before you end your turn. A run that taught nothing new writes nothing.`,
  ].join("\n\n");
