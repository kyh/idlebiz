import type { Product, VercelBinding } from "@repo/domain/domain";
import { unreachable } from "@repo/domain/errors";
import { randomBytes } from "node:crypto";
import { keyEnding, keysNamed, provision } from "../stripe-projects/resources.ts";
import type { Provisioned } from "../stripe-projects/resources.ts";
import * as store from "../store/store.ts";
import { vercelTokenName } from "../vault/names.ts";
import { getSecret, setSecret } from "../vault/vault.ts";

type ProductRef = Pick<Product, "id">;

const resourceOf = ({ id }: ProductRef) => `site-${id}`;

/** The token of the product's own Vercel project, which reaches no other; null while it has none. */
export const vercelTokenOf = (productId: string): string | null =>
  getSecret(vercelTokenName(productId));

/** Every product's Vercel token, for what asks Vercel about none of them, such as a domain's price. */
export const anyVercelToken = (): string | null =>
  store.listProducts().flatMap(({ id }) => vercelTokenOf(id) ?? [])[0] ?? null;

type Without = Exclude<Provisioned, { kind: "made" }>;

const NO_KEY: Without = {
  kind: "failed",
  reason: "Stripe handed over no key to the product's Vercel project",
};

export type ProjectMade = { kind: "made"; binding: VercelBinding; token: string } | Without;

const NAME_TAKEN = /already|conflict|exists|taken/iu;

/**
 * Makes the Vercel project `product` deploys to, named after it, keeps its token and binds the
 * product to it. One already made for it, by a call whose answer was lost, is the one bound. A name
 * another project of the founder's holds gets a few letters of its own.
 */
export const makeVercelProject = async (product: ProductRef): Promise<ProjectMade> => {
  const { id } = product;
  let name = id;
  let made = await provision("vercel/project", resourceOf(product), { name });

  if (made.kind === "failed" && NAME_TAKEN.test(made.reason)) {
    name = `${id}-${randomBytes(2).toString("hex")}`;
    made = await provision("vercel/project", resourceOf(product), { name });
  }

  if (made.kind !== "made") {
    return made;
  }

  const token = keyEnding(made.keys, "_TOKEN");
  const projectId = keyEnding(made.keys, "_PROJECT_ID");

  if (token === null || projectId === null) {
    return NO_KEY;
  }

  const binding = { projectId, projectName: name, teamId: keyEnding(made.keys, "_TEAM_ID") };
  await setSecret(vercelTokenName(id), token);
  store.setProductVercel(id, binding);

  return { binding, kind: "made", token };
};

export type TokenRenewed = { kind: "renewed"; token: string } | Without;

const renewedFrom = async (product: ProductRef, anew: boolean): Promise<TokenRenewed> => {
  const held = await keysNamed(resourceOf(product), anew);

  switch (held.kind) {
    case "made": {
      const token = keyEnding(held.keys, "_TOKEN");

      return token === null ? NO_KEY : { kind: "renewed", token };
    }

    case "failed":
    case "signed-out": {
      return held;
    }

    default: {
      return unreachable(held);
    }
  }
};

/** Another token for the product's Vercel project after Vercel turned `spent` away: the one Stripe holds now, or a new one. */
export const renewVercelToken = async (
  product: ProductRef,
  spent: string | null,
): Promise<TokenRenewed> => {
  let renewed = await renewedFrom(product, false);

  if (renewed.kind === "renewed" && renewed.token === spent) {
    renewed = await renewedFrom(product, true);
  }

  if (renewed.kind === "renewed") {
    await setSecret(vercelTokenName(product.id), renewed.token);
  }

  return renewed;
};
