import type { Product } from "@repo/domain/domain";
import { keyEnding, provision } from "../stripe-projects/resources.ts";
import type { Provisioned } from "../stripe-projects/resources.ts";

/** A Postgres database for one product: the pooled URL its server connects with, or why there is none. */
export type DatabaseResult =
  | { kind: "created"; url: string }
  | Exclude<Provisioned, { kind: "made" }>;

const POOLER = "-pooler";

const pooled = (uri: string) => {
  const url = new URL(uri);
  const [endpoint = "", ...region] = url.hostname.split(".");

  if (!endpoint.endsWith(POOLER)) {
    url.hostname = [`${endpoint}${POOLER}`, ...region].join(".");
  }

  return url.href;
};

/** The database of `product`, made on the founder's Neon account unless an earlier call made it. */
export const createDatabase = async ({ id }: Pick<Product, "id">): Promise<DatabaseResult> => {
  const made = await provision("neon/postgres", `db-${id}`);

  if (made.kind !== "made") {
    return made;
  }

  const uri = keyEnding(made.keys, "_CONNECTION_STRING");

  return uri === null || !URL.canParse(uri)
    ? { kind: "failed", reason: "Stripe handed over no address for the database" }
    : { kind: "created", url: pooled(uri) };
};

export type DatabaseMaker = typeof createDatabase;
