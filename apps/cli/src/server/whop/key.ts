import { rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { WhopKeyStatus } from "@repo/domain/integrations";
import { inWhopSandbox } from "../../env.ts";
import { readJsonFile, writeJsonFile } from "../lib/fs.ts";
import type { VendorAnswer } from "../lib/vendor-call.ts";
import { rootDir } from "../paths.ts";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import { WHOP_API_KEY } from "../vault/names.ts";
import { deleteSecret, getSecret, hasSecret, setSecret } from "../vault/vault.ts";
import { answeringWhop, whopGet } from "./api.ts";
import type { WhopCredential } from "./api.ts";
import { WhopAccountIdSchema } from "./offer-record.ts";

const WHOP_KEY = /^[\w.-]{20,400}$/u;

/** What a key must be granted for IdleBiz to sell through it, as Whop names each. */
export const WHOP_PERMISSIONS = [
  "company:basic:read",
  "access_pass:create",
  "access_pass:update",
  "access_pass:delete",
  "experience:create",
  "experience:attach",
  "experience:delete",
  "courses:update",
  "plan:create",
  "plan:update",
  "plan:basic:read",
  "payment:basic:read",
  "member:basic:read",
  "member:email:read",
  "member:manage",
] as const;

const accountPath = () => path.join(rootDir(), "whop-account.json");

const AccountSchema = z.object({ id: WhopAccountIdSchema, title: z.string() });

type WhopAccount = z.infer<typeof AccountSchema>;

const savedAccount = () => readJsonFile(accountPath(), AccountSchema);

const keepAccount = (account: WhopAccount | null) => {
  if (account === null) {
    rmSync(accountPath(), { force: true });
  } else {
    writeJsonFile(accountPath(), account, { durable: true });
  }
};

/** The key and its account, or null while either is missing: neither sells alone. */
export const whopCredential = (): WhopCredential | null => {
  const key = getSecret(WHOP_API_KEY);
  const account = savedAccount();

  return key && account ? { accountId: account.id, key } : null;
};

/** Whether a key is kept that this launch cannot read, which a later one may. */
export const whopKeyWithheld = () => getSecret(WHOP_API_KEY) === null && hasSecret(WHOP_API_KEY);

let refusedKey: string | null = null;

/** What a read of the company's sales says of `key`; a refusal shows without deleting the key. */
export const noteWhopRead = (key: string, refused: boolean) => {
  if (refused) {
    refusedKey = key;
  } else if (refusedKey === key) {
    refusedKey = null;
  }
};

export const whopKeyStatus = (): WhopKeyStatus => {
  const key = getSecret(WHOP_API_KEY);
  const account = savedAccount();

  return key && account
    ? {
        account: account.title,
        last4: key.slice(-4),
        sandbox: inWhopSandbox(),
        state: key === refusedKey ? "refused" : "set",
      }
    : { state: "unset" };
};

const GrantsSchema = z.object({
  data: z.array(z.object({ action: z.string(), granted: z.boolean() })),
});

/** What of WHOP_PERMISSIONS the key lacks on its account. */
export const missingPermissions = ({
  accountId,
  key,
}: WhopCredential): Promise<VendorAnswer<string[]>> =>
  answeringWhop("permissions", async () => {
    const query = new URLSearchParams({
      actions: WHOP_PERMISSIONS.join(","),
      resource_id: accountId,
    });

    const { data } = GrantsSchema.parse(await whopGet(key, `/permissions?${query.toString()}`));
    const granted = new Set(data.flatMap(({ action, granted: is }) => (is ? [action] : [])));

    return WHOP_PERMISSIONS.filter((action) => !granted.has(action));
  });

const KEYS_PAGE = "whop.com/dashboard/developer";

const refuseOtherAccount = (account: WhopAccount) => {
  const offers = store.getCompany() === null ? [] : store.listWhopOffers();

  const elsewhere = offers.find(
    ({ accountId, livemode }) => livemode !== inWhopSandbox() && accountId !== account.id,
  );

  if (elsewhere !== undefined) {
    throw new RefusalError(
      `This key is for another Whop account, ${account.title}. The company sells ${JSON.stringify(elsewhere.name)} on ${elsewhere.accountId}, and only that account's key can count its sales or stop them: paste a key made there.`,
    );
  }
};

/**
 * Keep `key` once Whop shows it can sell as one account; refused, nothing is saved. A key for
 * another account than the one the company's offers are on is refused, since it could neither read
 * nor stop them.
 */
export const saveWhopKey = async (key: string) => {
  if (!WHOP_KEY.test(key)) {
    throw new RefusalError(
      `That isn't a Whop API key: create an Account API key at ${KEYS_PAGE} and paste it whole.`,
    );
  }

  const read = await answeringWhop("key check", async () =>
    AccountSchema.parse(await whopGet(key, "/accounts/me")),
  );

  if (read.kind !== "ok") {
    throw new RefusalError(
      read.kind === "refused"
        ? `Whop doesn't take this key (${read.reason}): create an Account API key at ${KEYS_PAGE} and paste it.`
        : `Nothing was saved, try again: ${read.reason}.`,
    );
  }

  const missing = await missingPermissions({ accountId: read.value.id, key });

  if (missing.kind !== "ok") {
    throw new RefusalError(`Nothing was saved, try again: ${missing.reason}.`);
  }

  if (missing.value.length > 0) {
    throw new RefusalError(
      `This key can't do all that selling takes. Give it these permissions at ${KEYS_PAGE}, or the Admin role, then paste it again: ${missing.value.join(", ")}.`,
    );
  }

  refuseOtherAccount(read.value);
  const before = savedAccount();
  keepAccount({ id: read.value.id, title: read.value.title });

  try {
    await setSecret(WHOP_API_KEY, key);
  } catch (error) {
    keepAccount(before);
    throw error;
  }

  refusedKey = null;
};

/** The key goes first: an account left by a failure is one no key sells through, which reads as none. */
export const removeWhopKey = async () => {
  await deleteSecret(WHOP_API_KEY);
  keepAccount(null);
};
