import type { Product } from "@repo/domain/domain";
import { errorMessage } from "@repo/domain/errors";
import { report } from "../lib/report.ts";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import { makingPaymentLink } from "../stripe/reset-links.ts";
import { TOOL_SPECS } from "../tool-specs.ts";
import type { ToolName } from "../tool-specs.ts";
import { heldKeys } from "../vault/vault.ts";
import type { Unshippable } from "../vercel/deploy.ts";
import { unshippableEnvValues } from "../vercel/env.ts";
import { inWhopSandbox } from "../../env.ts";
import type { WhopCredential } from "../whop/api.ts";
import { whopCredential } from "../whop/key.ts";
import { MAX_PAGE_BYTES, readLessonFile, refuseUnshippable } from "../whop/lesson-files.ts";
import type { LessonFile } from "../whop/lesson-files.ts";
import type { WhopOffer } from "../whop/offer-record.ts";
import { closeWhopOffer, openWhopOffer, pendingOffer } from "../whop/offers.ts";
import type { Lesson } from "../whop/offers.ts";
import { define, needIntegration, post, requireSignOff } from "./define.ts";
import type { RunContext, Tool } from "./define.ts";
import { madeWhileRetiring, priceOf, productToCharge } from "./money.ts";

const RESUMES = "this task resumes automatically once a key that can is saved.";

const requireWhop = (ctx: RunContext, reason: string) =>
  whopCredential() ??
  needIntegration(
    ctx,
    "whop",
    reason,
    `IdleBiz has no Whop key to sell with: the founder has a Whop card waiting that takes them to the Setup window to add one. Continue with what you can — ${RESUMES}`,
    "IdleBiz has no Whop key to sell with.",
  );

const whopTurnedAway = (ctx: RunContext, { key }: WhopCredential, reason: string): never =>
  needIntegration(
    ctx,
    "whop",
    `Whop won't let IdleBiz's key put products up for sale (${reason}): in the Setup window, paste over it an Account API key with the Admin role`,
    `Whop won't let IdleBiz's key put products up for sale: the founder has a Whop card waiting to replace the key. Continue with what you can — ${RESUMES}`,
    "Whop won't let IdleBiz's key put products up for sale.",
    key,
  );

const requireWhopAccess = async (ctx: RunContext, credential: WhopCredential) => {
  const missing = await ctx.whopMissing(credential);

  if (missing.kind === "refused") {
    return whopTurnedAway(ctx, credential, missing.reason);
  }

  if (missing.kind !== "ok") {
    throw new RefusalError(
      `Whop could not be asked what IdleBiz's key may do (${missing.reason}); try again.`,
    );
  }

  if (missing.value.length > 0) {
    whopTurnedAway(ctx, credential, `it lacks ${missing.value.join(", ")}`);
  }
};

interface NamedLesson {
  title: string;
  page?: string | undefined;
  files?: readonly string[] | undefined;
}

interface ReadLesson {
  lesson: Lesson;
  signed: string;
}

const signedFile = (named: string, { sha256 }: LessonFile) => `${named} sha256:${sha256}`;

const readPage = async (workspace: string, page: string, unshippable: readonly Unshippable[]) => {
  const file = await readLessonFile(workspace, page, unshippable);

  if (file.data.length > MAX_PAGE_BYTES) {
    throw new RefusalError(
      `${page} is longer than one page should be (${MAX_PAGE_BYTES / 1024} KB of text): split it into several lessons.`,
    );
  }

  return file;
};

const readLesson = async (
  workspace: string,
  { files = [], page, title }: NamedLesson,
  unshippable: readonly Unshippable[],
): Promise<ReadLesson> => {
  const text = page === undefined ? null : await readPage(workspace, page, unshippable);
  const read: LessonFile[] = [];

  for (const file of files) {
    read.push(await readLessonFile(workspace, file, unshippable));
  }

  const names = new Set(read.map(({ name }) => name));

  if (names.size < read.length) {
    throw new RefusalError(
      `${JSON.stringify(title)} holds two files of one name, which a buyer could not tell apart: rename one.`,
    );
  }

  const signed = [
    ...(page === undefined || text === null ? [] : [signedFile(page, text)]),
    ...read.map((file, i) => signedFile(files[i] ?? file.name, file)),
  ];

  return {
    lesson: { content: text === null ? null : text.data.toString("utf-8"), files: read, title },
    signed: `${JSON.stringify(title)} (${signed.join(", ")})`,
  };
};

const alreadySold = (product: Product, name: string, cents: number, every: WhopOffer["every"]) =>
  store
    .listWhopOffers()
    .find(
      (offer) =>
        offer.productId === product.id &&
        offer.name === name &&
        offer.cents === cents &&
        offer.every === every &&
        offer.livemode !== inWhopSandbox() &&
        offer.state.kind === "selling",
    );

const keepOffer = (offer: WhopOffer) => {
  if (whopCredential()?.accountId !== offer.accountId) {
    throw new RefusalError(
      `Nothing is for sale: the founder changed the Whop key while this was uploading. Ask them to delete ${offer.whopProductId} in the first account's Whop dashboard, then try again.`,
    );
  }

  try {
    store.recordWhopOffer(offer);
  } catch (error) {
    report(`whop offer ${offer.id}`, error);

    throw new RefusalError(
      `Nothing is for sale: IdleBiz could not save the offer (${errorMessage(error)}), so it never opened it. Ask the founder to delete ${offer.whopProductId} in Whop's dashboard before you try again.`,
    );
  }
};

const closeAgainIfRetired = (product: Product, offer: WhopOffer) => {
  if (store.isRetiredProduct(product.id)) {
    store.setLinkState({ kind: "whop", link: offer }, { kind: "selling" });
  }
};

const refuseRetired = async (product: Product, offer: WhopOffer) => {
  const retired = await madeWhileRetiring(product, offer.id);

  if (retired !== null) {
    throw new RefusalError(retired);
  }
};

const openOffer = async (key: string, product: Product, offer: WhopOffer) => {
  await refuseRetired(product, offer);
  const opened = await openWhopOffer(key, offer.id);

  if (opened.kind === "ok" && opened.value) {
    store.noteWhopOpened(offer.id);
    closeAgainIfRetired(product, offer);
    await refuseRetired(product, offer);

    return;
  }

  const why = opened.kind === "ok" ? "Whop still lists none to sell" : opened.reason;
  const closed = await closeWhopOffer(key, offer.id);

  if (closed.kind !== "ok" || !closed.value) {
    closeAgainIfRetired(product, offer);

    throw new RefusalError(
      `Whop did not say whether ${JSON.stringify(offer.name)} went on sale (${why}). IdleBiz kept it and counts what it sells: open ${offer.url} to see whether it can be bought before you share it.`,
    );
  }

  store.setLinkState(
    { kind: "whop", link: offer },
    { at: Date.now(), by: "idlebiz", kind: "switched-off" },
  );

  throw new RefusalError(
    `Nothing is for sale: Whop would not open the offer (${why}), so IdleBiz closed it. Ask the founder to delete ${offer.whopProductId} in Whop's dashboard before you try again.`,
  );
};

const finishOpening = async (product: Product, offer: WhopOffer) => {
  const credential = whopCredential();

  if (credential === null || offer.opened) {
    return;
  }

  const kept = makingPaymentLink();

  try {
    const pending = await pendingOffer(credential.key, offer.id);

    if (pending.kind !== "ok") {
      throw new RefusalError(
        `${JSON.stringify(offer.name)} is already kept at ${offer.url}, but Whop did not say whether it is on sale (${pending.reason}): try again before you share it.`,
      );
    }

    if (pending.value === "changed") {
      throw new RefusalError(
        `${JSON.stringify(offer.name)} is already on Whop at ${offer.url}, never opened by IdleBiz and changed there since: ask the founder whether it should sell.`,
      );
    }

    if (pending.value === "made") {
      await openOffer(credential.key, product, offer);
    } else {
      store.noteWhopOpened(offer.id);
    }
  } finally {
    kept();
  }
};

const SANDBOX =
  " This launch sells in Whop's sandbox: nobody pays real money there, and what it takes counts for nothing unless a developer's launch opts in to count test money.";

export const WHOP_TOOLS = {
  sell_on_whop: define(TOOL_SPECS.sell_on_whop, async (ctx, body) => {
    const { affiliatePercent = null, amountUsd, bet, description = null, name } = body;
    const product = productToCharge(ctx, body.product, bet);
    const cents = Math.round(amountUsd * 100);
    const every = body.every ?? null;
    const price = priceOf(cents, every);
    const sold = alreadySold(product, name, cents, every);

    if (sold !== undefined) {
      await finishOpening(product, sold);

      throw new RefusalError(
        `${product.name} already sells ${JSON.stringify(name)} at ${price} on Whop: ${sold.url}. Share that link, or give a new version a name of its own.`,
      );
    }

    const unshippable = [...unshippableEnvValues(), ...heldKeys()];
    refuseUnshippable(description ?? "", "The description", unshippable);
    const read: ReadLesson[] = [];

    for (const named of body.lessons) {
      read.push(await readLesson(product.workspaceDir, named, unshippable));
    }

    const credential = requireWhop(ctx, `to sell ${JSON.stringify(name)} at ${price} on Whop`);
    await requireWhopAccess(ctx, credential);

    requireSignOff(
      ctx,
      [
        `sell ${JSON.stringify(name)} at ${price} on Whop for ${product.id}`,
        bet === undefined ? "" : ` for bet ${bet}`,
        description === null ? "" : `, described as ${JSON.stringify(description)}`,
        affiliatePercent === null ? "" : `, paying affiliates ${affiliatePercent}% of each sale`,
        `, giving each buyer ${read.map(({ signed }) => signed).join("; ")}`,
      ].join(""),
      "payments",
    );

    const kept = makingPaymentLink();

    try {
      const made = await ctx.sellOnWhop({
        affiliatePercent,
        cents,
        credential,
        description,
        every,
        lessons: read.map(({ lesson }) => lesson),
        name,
      });

      if (made.kind === "refused") {
        return whopTurnedAway(ctx, credential, made.reason);
      }

      if (made.kind === "failed") {
        const left =
          made.left === null
            ? ""
            : ` IdleBiz could not take down what it had made: ask the founder to delete ${made.left} in Whop's dashboard, which sells nothing IdleBiz counts.`;

        throw new RefusalError(`Whop put nothing up for sale: ${made.reason}.${left}`);
      }

      const offer: WhopOffer = {
        accountId: credential.accountId,
        betId: bet ?? null,
        cents,
        createdAt: Date.now(),
        every,
        id: made.variantId,
        livemode: !inWhopSandbox(),
        name,
        opened: false,
        productId: product.id,
        state: { kind: "selling" },
        url: made.url,
        whopProductId: made.productId,
      };

      keepOffer(offer);
      await openOffer(credential.key, product, offer);

      post(ctx, `🛍️ listed "${name}" at ${price} on Whop for ${product.name}`);

      return `"${name}" is for sale at ${price} on Whop: ${made.url}\nWhop takes the payment, gives each buyer their access at once and emails them, so nobody has to deliver anything. IdleBiz reads the sales every half hour; read_orders shows them. Whop brings no visitors: link that checkout from the product's own page and posts.${inWhopSandbox() ? SANDBOX : ""}`;
    } finally {
      kept();
    }
  }),
} satisfies Partial<Record<ToolName, Tool>>;
