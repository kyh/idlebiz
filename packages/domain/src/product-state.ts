import type { ProductStatus } from "./integrations.ts";

/** The deployment a product serves from, or null while it has none. */
export const deploymentOf = (status: ProductStatus | undefined) =>
  status?.deploy?.kind === "deployed" ? status.deploy.deployment : null;

/** Where a product stands, in a word or two: LIVE, a deploy under way, a local build or nothing yet. */
export const productStateOf = (status: ProductStatus | undefined) => {
  if (status?.deploy?.kind === "refused") {
    return "vercel refused: reconnect it";
  }

  const deploy = deploymentOf(status);

  if (deploy) {
    return deploy.state === "READY" ? "LIVE" : deploy.state.toLowerCase();
  }

  return status?.entry ? "local build" : "unshipped";
};
