import path from "node:path";
import { z } from "zod";
import { readJsonFile, readJsonFileForUpdate, writeJsonFile } from "../lib/fs.ts";
import { stripeProjectsDir } from "../paths.ts";

const connectedFile = () => path.join(stripeProjectsDir(), "connected.json");

const ConnectedSchema = z.object({
  neon: z.number().optional(),
  vercel: z.number().optional(),
});

/** The accounts connected before IdleBiz makes anything in them, so no key says they are. */
export type Keyless = keyof z.infer<typeof ConnectedSchema>;

/** When the founder last connected `service`, which tells that connection from the next; null while they have not. */
export const connectedAt = (service: Keyless): number | null =>
  readJsonFile(connectedFile(), ConnectedSchema)?.[service] ?? null;

export const noteConnected = (service: Keyless) => {
  writeJsonFile(
    connectedFile(),
    { ...readJsonFileForUpdate(connectedFile(), ConnectedSchema), [service]: Date.now() },
    { durable: true },
  );
};
