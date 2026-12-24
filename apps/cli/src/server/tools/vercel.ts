import type { Product, VercelBinding } from "@repo/domain/domain";
import { errorMessage, unreachable } from "@repo/domain/errors";
import { formatUsd } from "@repo/domain/format";
import type { DnsRecord, DomainOffer } from "../vercel/domains.ts";
import { unshippableIn } from "../vercel/deploy.ts";
import type { DeployTarget, VisitorCount } from "../vercel/deploy.ts";
import { publicPrefixOf, publicValueRefusal } from "../vercel/env-name.ts";
import { RefusalError } from "../refusal.ts";
import { NEON_API_KEY, VERCEL_TOKEN } from "../vault/names.ts";
import { getSecret, heldKeyIn, heldKeys } from "../vault/vault.ts";
import * as store from "../store/store.ts";
import { holdsStripeSecretKey } from "../stripe/api.ts";
import { TOOL_SPECS } from "../tool-specs.ts";
import type { ToolName } from "../tool-specs.ts";
import {
  keepEnvValue,
  serverOnlyValueIn,
  teamSetEnv,
  unshippableEnvValues,
} from "../vercel/env.ts";
import {
  define,
  holdOnFounder,
  needIntegration,
  post,
  productFor,
  requireSignOff,
} from "./define.ts";
import type { RunContext, Tool } from "./define.ts";

const VERCEL_WAITING =
  "Vercel is not connected: the founder has a Vercel connect card waiting. Continue with what you can — this task resumes automatically once connected.";

const needVercel = (
  ctx: RunContext,
  productId: string,
  reason: string,
  sent: string,
  why: string,
  refused?: string,
): never =>
  holdOnFounder(
    ctx,
    { integration: "vercel", productId, reason, type: "integration" },
    sent,
    why,
    refused,
  );

/** The founder's Vercel token, or the call held on asking them for one for `productId`, saying `reason`. */
export const requireVercelToken = (ctx: RunContext, productId: string, reason: string) =>
  getSecret(VERCEL_TOKEN) ??
  needVercel(ctx, productId, reason, VERCEL_WAITING, "Vercel is not connected.");

const deployAction = (productId: string, target: DeployTarget) =>
  target.kind === "bound"
    ? `deploy ${productId} to production on Vercel project ${target.binding.projectName}`
    : `deploy ${productId} to production on a new Vercel project named ${target.name}`;

const vercelTurnedAway = (ctx: RunContext, product: Product, token: string, doing: string): never =>
  needVercel(
    ctx,
    product.id,
    `Vercel turned IdleBiz's token away ${doing}`,
    "Vercel turned IdleBiz's token away: the founder has a Vercel card waiting to connect it again. Continue with what you can — this task resumes automatically once connected.",
    "Vercel turned IdleBiz's token away.",
    token,
  );

const vercelTakes = async (ctx: RunContext, token: string) => {
  try {
    return await ctx.checkVercelToken(token);
  } catch (error) {
    throw new RefusalError(
      `Vercel could not be asked whether IdleBiz's token still works (${errorMessage(error)}); try again.`,
    );
  }
};

const requireLiveVercelToken = async (
  ctx: RunContext,
  product: Product,
  token: string,
  doing: string,
) => {
  const check = await vercelTakes(ctx, token);

  if (check.kind === "refused") {
    vercelTurnedAway(ctx, product, token, doing);
  }
};

/** The hosts `product` serves its production deploys on; a token Vercel turns away is asked for anew, which ends the call. */
export const productHosts = async (
  ctx: RunContext,
  product: Product,
  binding: VercelBinding,
  token: string,
) => {
  const read = await ctx.productionHosts(binding, token);

  if (read.kind === "refused") {
    return vercelTurnedAway(ctx, product, token, `while checking ${product.name}'s domains`);
  }

  if (read.kind === "unreachable") {
    throw new RefusalError(
      `Vercel could not say where ${product.name} is served (${read.reason}); try again.`,
    );
  }

  return read.hosts;
};

export const domainsLabel = (hosts: readonly string[]) =>
  hosts.length === 0 ? "none yet" : hosts.join(", ");

const productNamed = (ctx: RunContext, named: string | undefined) => {
  const productId = productFor(ctx, named);

  if (productId === null) {
    throw new RefusalError("There is no product yet — create_product first.");
  }

  const product = store.getProduct(productId);

  if (!product) {
    throw new RefusalError(store.noSuchProduct(productId));
  }

  return product;
};

const offerLine = (offer: Exclude<DomainOffer, { kind: "refused" }>) => {
  switch (offer.kind) {
    case "taken": {
      return `${offer.domain}: taken.`;
    }

    case "free": {
      const term = offer.years === 1 ? "the first year" : `the first ${offer.years} years`;

      return `${offer.domain}: free, ${formatUsd(offer.priceUsd)} for ${term}, then ${formatUsd(offer.renewalUsd)} a year.`;
    }

    case "unreadable": {
      return `${offer.domain}: Vercel could not say (${offer.reason}).`;
    }

    default: {
      return unreachable(offer);
    }
  }
};

const visitorNote = (product: Product, project: string, visitors: VisitorCount) => {
  switch (visitors.kind) {
    case "script-found": {
      return `\nWeb Analytics is on and a file here names its script, which is no proof that a page loads it: check that every page of ${product.name} does, or its visits go uncounted.`;
    }

    case "next-deploy": {
      return `\nVisitors are not counted yet: Web Analytics came on after this deploy was made. Deploy ${product.name} once more before you link to it.`;
    }

    case "no-script": {
      return `\nVisitors may go uncounted: no file here names Vercel's analytics script, so a users bet on ${product.name} would read 0. Unless its pages load the script from the project's own path, add it to every page, then deploy again.`;
    }

    case "off": {
      return `\nNo visitor is counted: Vercel would not turn Web Analytics on for ${project} (${visitors.reason}), so a users bet on ${product.name} would read 0. Ask the founder, with an ask_boss action, to press Enable in that project's Analytics tab on Vercel, then deploy again.`;
    }

    default: {
      return unreachable(visitors);
    }
  }
};

const DATABASE_URL = "DATABASE_URL";

const makingDatabase = new Set<string>();

const recordLine = (record: DnsRecord) => `${record.type} ${record.domain} → ${record.value}`;

export const VERCEL_TOOLS = {
  deploy: define(TOOL_SPECS.deploy, async (ctx) => {
    const { productId } = ctx.run;

    if (productId === null) {
      throw new RefusalError(
        "Your run is on no product, so it has no folder to deploy: a deploy ships the folder of the run's own product, which that run builds and checks right before the call. Hand the deploy to a teammate on the product with delegate.",
      );
    }

    const product = store.getProduct(productId);

    if (!product) {
      throw new RefusalError(store.noSuchProduct(productId));
    }

    const token = requireVercelToken(ctx, product.id, `to deploy ${product.name}`);

    const target: DeployTarget =
      product.vercel === null
        ? { kind: "new", name: product.id }
        : { binding: product.vercel, kind: "bound" };

    const unshippable = [...unshippableEnvValues(), ...heldKeys()];
    const leak = await unshippableIn(product.workspaceDir, unshippable);

    if (leak !== null) {
      throw new RefusalError(leak);
    }

    await requireLiveVercelToken(ctx, product, token, `while deploying ${product.name}`);
    requireSignOff(ctx, deployAction(product.id, target), "deploy");
    const deployed = await ctx.deploy({ cwd: product.workspaceDir, target, token, unshippable });

    if (deployed.kind === "name-taken") {
      const refused = `Nothing was deployed: Vercel already has a project named "${deployed.name}", and ${product.name} is not bound to it.`;

      return needVercel(
        ctx,
        product.id,
        `to bind ${product.name} to its Vercel project: one named "${deployed.name}" already exists`,
        `${refused} The founder has a Vercel card waiting to bind ${product.name} to its project; this task resumes once they do. Continue with what you can.`,
        refused,
      );
    }

    const made = target.kind === "new" ? deployed.project : null;
    const binds = made !== null && store.getProduct(product.id)?.vercel === null ? made : null;

    if (binds !== null) {
      store.setProductVercel(product.id, binds);
    }

    const bindNote =
      binds === null
        ? ""
        : `\n${product.name} is now bound to the new Vercel project ${binds.projectName}.`;

    if (deployed.kind === "failed") {
      throw new RefusalError(`The deploy of ${product.name} failed: ${deployed.reason}${bindNote}`);
    }

    const live =
      deployed.alias === null
        ? deployed.url
        : `${deployed.alias} (this deployment: ${deployed.url})`;

    const countNote = visitorNote(product, deployed.project.projectName, deployed.visitors);

    return `Deployed ${product.name} to production: ${live}${bindNote}${countNote}`;
  }),
  find_domain: define(TOOL_SPECS.find_domain, async (ctx, { domains }) => {
    const product = productNamed(ctx, undefined);
    const token = requireVercelToken(ctx, product.id, `to look up domains for ${product.name}`);
    const scope = { teamId: product.vercel?.teamId ?? null, token };
    const offers = await Promise.all(domains.map((domain) => ctx.domainOffer(scope, domain)));
    const lines: string[] = [];

    for (const offer of offers) {
      if (offer.kind === "refused") {
        return vercelTurnedAway(ctx, product, token, "while looking up domains");
      }

      lines.push(offerLine(offer));
    }

    return `${lines.join("\n")}\nNo tool buys a domain: hand the founder an ask_boss action to buy the one you pick on Vercel, at the price above, then attach_domain it.`;
  }),
  attach_domain: define(TOOL_SPECS.attach_domain, async (ctx, { domain, product: named }) => {
    const product = productNamed(ctx, named);

    if (product.vercel === null) {
      throw new RefusalError(
        `${product.name} has no Vercel project yet: deploy it first, which makes one, then attach ${domain}.`,
      );
    }

    const binding = product.vercel;
    const token = requireVercelToken(ctx, product.id, `to attach ${domain} to ${product.name}`);
    await requireLiveVercelToken(ctx, product, token, `while attaching ${domain}`);
    requireSignOff(
      ctx,
      `serve ${product.id} at ${domain} on Vercel project ${binding.projectName}`,
      "deploy",
    );

    const attached = await ctx.attachDomain(binding, token, domain);

    switch (attached.kind) {
      case "refused": {
        return vercelTurnedAway(ctx, product, token, `while attaching ${domain}`);
      }

      case "failed": {
        throw new RefusalError(`${domain} was not attached to ${product.name}: ${attached.reason}`);
      }

      case "verified": {
        post(ctx, `🌐 ${product.name} is served at ${domain}`);

        return `${domain} now serves ${product.name}'s production deploys. Link to https://${domain} from now on, and set PRODUCT.md's entry to it.`;
      }

      case "unverified": {
        post(ctx, `🌐 ${domain} added to ${product.name}, waiting on DNS`);

        const records =
          attached.records.length === 0
            ? "Vercel named no record: the founder points the domain's nameservers at Vercel, or adds the A or CNAME record Vercel's dashboard shows for it."
            : `The founder adds this DNS record where the domain is registered:\n${attached.records.map(recordLine).join("\n")}`;

        return `${domain} was added to ${product.name}'s Vercel project, but Vercel cannot verify it yet. ${records}\nHand that to the founder as an ask_boss action; Vercel serves the domain once it sees the record.`;
      }

      default: {
        return unreachable(attached);
      }
    }
  }),
  create_database: define(TOOL_SPECS.create_database, async (ctx, { product: named }) => {
    const product = productNamed(ctx, named);

    if (product.vercel === null) {
      throw new RefusalError(
        `${product.name} has no Vercel project yet: deploy it first, which makes one, then create its database.`,
      );
    }

    const binding = product.vercel;

    if (teamSetEnv(product, binding.projectId, DATABASE_URL)) {
      throw new RefusalError(
        `${product.name} already has a database: its server reads process.env.${DATABASE_URL}.`,
      );
    }

    const key =
      getSecret(NEON_API_KEY) ??
      needIntegration(
        ctx,
        "neon",
        `to give ${product.name} a Postgres database`,
        "IdleBiz has no Neon key: the founder has a Neon card waiting that takes them to the Setup window to add one. Continue with what you can — this task resumes automatically once it is saved.",
        "IdleBiz has no Neon key.",
      );

    const token = requireVercelToken(ctx, product.id, `to set ${product.name}'s database URL`);

    if (makingDatabase.has(product.id)) {
      throw new RefusalError(
        `Another run is already making ${product.name}'s database: call create_database again in a minute to see that it has one.`,
      );
    }

    makingDatabase.add(product.id);

    try {
      await requireLiveVercelToken(ctx, product, token, `while giving ${product.name} a database`);

      const made = await ctx.createDatabase(key, `idlebiz-${product.id}`);

      if (made.kind === "refused") {
        return needIntegration(
          ctx,
          "neon",
          "Neon turned IdleBiz's key away: paste a new one",
          "Neon turned IdleBiz's key away: the founder has a Neon card waiting to paste a new one. Continue with what you can — this task resumes automatically once it is saved.",
          "Neon turned IdleBiz's key away.",
          key,
        );
      }

      if (made.kind === "failed") {
        throw new RefusalError(`No database was made for ${product.name}: ${made.reason}`);
      }

      const set = await ctx.setEnv({
        binding,
        name: DATABASE_URL,
        replaces: false,
        token,
        value: made.url,
      });

      if (!set.ok) {
        throw new RefusalError(
          `Neon made ${product.name}'s database (project ${made.projectId}), but Vercel did not take its URL: ${set.error}. Ask the founder, with an ask_boss action, to copy its pooled connection URL from the Neon Console into ${binding.projectName}'s ${DATABASE_URL} on Vercel.`,
        );
      }

      await keepEnvValue(product, binding.projectId, DATABASE_URL, made.url);
      post(ctx, `🗄️ ${product.name} has a Postgres database`);

      return `${product.name} has a Postgres database (Neon project ${made.projectId}). ${DATABASE_URL} is set on ${binding.projectName} for production and preview and takes effect on the next deploy; server code reads process.env.${DATABASE_URL}. Create its tables from code that runs on Vercel, and never write the URL into a file: deploy refuses a folder that holds it.`;
    } finally {
      makingDatabase.delete(product.id);
    }
  }),
  set_env: define(TOOL_SPECS.set_env, async (ctx, { name, value, product: named }) => {
    const productId = productFor(ctx, named);

    if (productId === null) {
      throw new RefusalError("There is no product to set it on — create_product first.");
    }

    const product = store.getProduct(productId);

    if (!product) {
      throw new RefusalError(store.noSuchProduct(productId));
    }

    if (product.vercel === null) {
      throw new RefusalError(
        `${product.name} has no Vercel project yet: deploy it first, which makes one, then set ${name}.`,
      );
    }

    const token = requireVercelToken(ctx, product.id, `to set ${name} on ${product.name}`);

    const held = heldKeyIn(value);

    if (held !== null) {
      throw new RefusalError(
        `${name} was not set: that value is IdleBiz's own ${held}, which never leaves IdleBiz. What needs it is a tool IdleBiz runs itself (create_payment_link, sell_print, deploy); a key the product needs of its own is one the founder makes for it, which an ask_boss action can ask them for.`,
      );
    }

    if (holdsStripeSecretKey(value)) {
      throw new RefusalError(
        `${name} was not set: that value is a Stripe secret key (sk_), which can charge, refund and pay out on the founder's whole account, and no product holds one. Charging is create_payment_link's; a product that reads Stripe itself gets a restricted key (rk_) from the founder, granted only what it reads (see "Checking who paid").`,
      );
    }

    const exposed = publicValueRefusal(name, value);

    if (exposed !== null) {
      throw new RefusalError(exposed);
    }

    const prefix = publicPrefixOf(name);
    const kept = prefix === undefined ? null : serverOnlyValueIn(value);

    if (kept !== null) {
      throw new RefusalError(
        `${name} was not set: that value is the one set_env keeps as ${kept.name} on ${kept.product}, server-only, and a ${prefix} name would build it into the page, where every visitor reads it. Server code reads it as process.env.${kept.name}; a public name is only for what any visitor may see, such as a Stripe publishable key (pk_).`,
      );
    }

    await requireLiveVercelToken(ctx, product, token, `while setting ${name} on ${product.name}`);
    const replaces = teamSetEnv(product, product.vercel.projectId, name);
    const set = await ctx.setEnv({ binding: product.vercel, name, replaces, token, value });

    if (!set.ok) {
      const notOurs = replaces
        ? ""
        : `\nset_env only replaces a variable the team set: if ${product.vercel.projectName} already has ${name}, it is the founder's, so hand them an ask_boss action to change it.`;

      throw new RefusalError(`${name} was not set on ${product.name}: ${set.error}${notOurs}`);
    }

    await keepEnvValue(product, product.vercel.projectId, name, value);
    post(ctx, `🔑 set ${name} on ${product.name}`);
    const where = `Set ${name} on ${product.name}'s Vercel project ${product.vercel.projectName}, for production and preview.`;

    return prefix === undefined
      ? `${where} It takes effect on the next deploy; server code reads it as process.env.${name}. Never write its value into a file: deploy refuses a folder that holds it.`
      : `${where} It takes effect on the next deploy, built into the page for every visitor to read only by a framework that reads the ${prefix} prefix: Next.js as process.env.NEXT_PUBLIC_…, Vite as import.meta.env.VITE_…, SvelteKit and Astro a PUBLIC_ name. Under any other framework it stays server-only, read as process.env.${name}, and no deploy refuses a file that holds it.`;
  }),
} satisfies Partial<Record<ToolName, Tool>>;
