import type { Integrations } from "../tools/define.ts";

const unasked = (what: string) => () =>
  Promise.reject(new Error(`${what} without a test asking for it`));

/** No test calls out with a founder's key: one that means to overrides that call alone. */
export const unaskedIntegrations: Integrations = {
  attachDomain: unasked("attached a domain"),
  createDatabase: unasked("made a database"),
  createPaymentLink: unasked("made a payment link"),
  createPrintLink: unasked("listed a print"),
  deploy: unasked("deployed"),
  domainOffer: unasked("priced a domain"),
  makeVercelProject: unasked("made a Vercel project"),
  openUnlockPage: unasked("opened an unlock page"),
  printCatalog: unasked("read the catalog"),
  productionHosts: unasked("read domains"),
  quotePrint: unasked("priced a print"),
  readPrintFile: unasked("fetched a print file"),
  renewVercelToken: unasked("renewed a Vercel token"),
  sellOnWhop: unasked("sold on Whop"),
  sendEmail: unasked("sent a mail"),
  setEnv: unasked("set a variable"),
  stripeAccess: unasked("read Stripe's grants"),
  takesVercelToken: unasked("checked a Vercel token"),
  whopMissing: unasked("read Whop's grants"),
};
