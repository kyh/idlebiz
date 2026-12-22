import type { Integrations } from "../tools/define.ts";

const unasked = (what: string) => () =>
  Promise.reject(new Error(`${what} without a test asking for it`));

/** No test calls out with a founder's key: one that means to overrides that call alone. */
export const unaskedIntegrations: Integrations = {
  attachDomain: unasked("attached a domain"),
  checkVercelToken: unasked("checked the Vercel token"),
  createDatabase: unasked("made a database"),
  createPaymentLink: unasked("made a payment link"),
  createPrintLink: unasked("listed a print"),
  deploy: unasked("deployed"),
  domainOffer: unasked("priced a domain"),
  openUnlockPage: unasked("opened an unlock page"),
  printCatalog: unasked("read the catalog"),
  productionHosts: unasked("read domains"),
  quotePrint: unasked("priced a print"),
  readPrintFile: unasked("fetched a print file"),
  sellOnWhop: unasked("sold on Whop"),
  sendEmail: unasked("sent a mail"),
  setEnv: unasked("set a variable"),
  stripeAccess: unasked("read Stripe's grants"),
  whopMissing: unasked("read Whop's grants"),
};
