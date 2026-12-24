import { asyncIteratorObject, oc } from "@orpc/contract";
import { agentsContract } from "./agents-contract.ts";
import { appContract } from "./app-contract.ts";
import { betsContract } from "./bets-contract.ts";
import { companyContract } from "./company-contract.ts";
import { contactsContract } from "./contacts-contract.ts";
import { emailContract } from "./email-contract.ts";
import { employeesContract } from "./employees-contract.ts";
import { PageEventSchema } from "./events.ts";
import { libraryContract } from "./library-contract.ts";
import { neonContract } from "./neon-contract.ts";
import { onboardingContract } from "./onboarding-contract.ts";
import { printfulContract } from "./printful-contract.ts";
import { productsContract } from "./products-contract.ts";
import { saveContract } from "./save-contract.ts";
import { stripeContract } from "./stripe-contract.ts";
import { tasksContract } from "./tasks-contract.ts";
import { teamContract } from "./team-contract.ts";
import { vercelContract } from "./vercel-contract.ts";
import { whopContract } from "./whop-contract.ts";

export const contract = {
  agents: agentsContract,
  app: appContract,
  bets: betsContract,
  company: companyContract,
  contacts: contactsContract,
  email: emailContract,
  employees: employeesContract,
  /** The server's events as they happen, until the page lets go: each checked as it is sent. */
  events: oc.output(asyncIteratorObject(PageEventSchema)),
  library: libraryContract,
  neon: neonContract,
  onboarding: onboardingContract,
  printful: printfulContract,
  products: productsContract,
  save: saveContract,
  stripe: stripeContract,
  tasks: tasksContract,
  team: teamContract,
  vercel: vercelContract,
  whop: whopContract,
};

export type Contract = typeof contract;
