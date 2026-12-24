import { implement } from "@orpc/server";
import { contract } from "@repo/contract/contract";
import { isOutOfBudget, spriteSeedFor } from "@repo/domain/domain";
import { runnerPool } from "../agents/runner-pool.ts";
import { cancelLogin, generateCandidates, startLogin } from "../agents/onboarding.ts";
import { notingSandbox } from "../agents/sandbox.ts";
import {
  haltForBudget,
  killBet,
  retireProduct,
  setAutopilot,
  startProduct,
} from "../company/actions.ts";
import type { FounderActions } from "./founder-actions.ts";
import { host } from "../host.ts";
import { takeOpening } from "../app/inbox-opening.ts";
import { answerOf } from "../lib/answers.ts";
import { broadcast, pageEvents } from "../lib/broadcast.ts";
import { report } from "../lib/report.ts";
import { addFounderNote, libraryView, readLibraryFile } from "../company/library.ts";
import { launchAtLogin, setLaunchAtLogin } from "../app/login-item.ts";
import { installUpdate, updateStatus } from "../app/updates.ts";
import { pulse } from "../pulse.ts";
import { rootDir } from "../paths.ts";
import { printfulTokenStatus, removePrintfulToken, savePrintfulToken } from "../printful/token.ts";
import { listContacts } from "../mail/contacts.ts";
import { emailStatus, removeEmailSetup, saveEmailSetup } from "../mail/email.ts";
import { neonKeyStatus, removeNeonKey, saveNeonKey } from "../neon/neon.ts";
import { openProduct, openWorkspacePath, productStatus } from "../company/product.ts";
import { chatOptions } from "../prompts/chat-options.ts";
import { RefusalError } from "../refusal.ts";
import * as store from "../store/store.ts";
import { removeStripeKey, saveStripeKey, stripeKeyStatus } from "../stripe/key.ts";
import { removeWhopKey, saveWhopKey, whopKeyStatus } from "../whop/key.ts";
import {
  connectVercel,
  disconnectVercel,
  listVercelProjects,
  saveCompanyVercelToken,
  saveVercelToken,
  vercelTokenStatus,
} from "../vercel/connect.ts";
import type { VercelConnection } from "../vercel/connect.ts";

/** What the router acts through that only the server's boot makes. */
export interface PageRouterDeps {
  founder: FounderActions;
  /** Deletes the save, then starts the app again. */
  resetGame: () => Promise<void>;
}

const os = implement(contract).use(async ({ next, path }) => {
  try {
    return await next();
  } catch (error) {
    throw answerOf(error, path.join("."));
  }
});

export const createPageRouter = ({ founder, resetGame }: PageRouterDeps) => {
  const vercelConnected = (connection: VercelConnection) => {
    pulse.now();
    founder.resumeVercelAsks(connection);
  };

  return os.router({
    agents: {
      cancelLogin: os.agents.cancelLogin.handler(() => {
        cancelLogin((e) => {
          broadcast("auth", e);
        });
      }),
      hasAuth: os.agents.hasAuth.handler(async () => ({
        ok: await runnerPool.hasAnyRunner(),
        signedOut: await runnerPool.signedOut(),
      })),
      resting: os.agents.resting.handler(() => runnerPool.restingRunners()),
      startLogin: os.agents.startLogin.handler(() => {
        void startLogin(runnerPool, (e) => {
          broadcast("auth", e);
        });

        return { started: true };
      }),
    },
    app: {
      copyText: os.app.copyText.handler(async ({ input }) => {
        await host().copyText(input.text);
      }),
      fault: os.app.fault.handler(({ input: { message, stack, where } }) => {
        report(`page:${where}`, stack === undefined ? message : `${message}\n${stack}`);
      }),
      installUpdate: os.app.installUpdate.handler(() => installUpdate()),
      launchAtLogin: os.app.launchAtLogin.handler(() => launchAtLogin()),
      setLaunchAtLogin: os.app.setLaunchAtLogin.handler(({ input }) => setLaunchAtLogin(input.on)),
      takeOpening: os.app.takeOpening.handler(() => takeOpening()),
      update: os.app.update.handler(() => updateStatus()),
    },
    bets: {
      kill: os.bets.kill.handler(({ input }) => killBet(input.betId, input.reason)),
      list: os.bets.list.handler(() => store.listBets()),
    },
    company: {
      get: os.company.get.handler(() => store.getCompany()),
      openPath: os.company.openPath.handler(({ input }) => openWorkspacePath(input.rel)),
      resetSpend: os.company.resetSpend.handler(() => store.resetSpend()),
      setAutopilot: os.company.setAutopilot.handler(({ input }) => setAutopilot(input.running)),
      setBudget: os.company.setBudget.handler(({ input }) => {
        const company = store.setBudget(input.budget);

        if (isOutOfBudget(company)) {
          haltForBudget(company);
        }

        return store.requireCompany();
      }),
      setMaxAgents: os.company.setMaxAgents.handler(({ input }) =>
        store.setMaxAgents(input.maxAgents),
      ),
      setStandingSignOff: os.company.setStandingSignOff.handler(({ input }) =>
        founder.setStandingSignOff(input.rule, input.on),
      ),
      takeDigest: os.company.takeDigest.handler(() => store.takeDigest()),
    },
    employees: {
      direct: os.employees.direct.handler(({ input }) =>
        founder.directEmployee(input.employeeId, input.instruction),
      ),
      list: os.employees.list.handler(() => store.listEmployees()),
      options: os.employees.options.handler(({ input }) => {
        const emp = store.getEmployee(input.employeeId);

        if (!emp) {
          throw new RefusalError(`no employee ${input.employeeId}`);
        }

        return chatOptions(emp, store.openTasksFor(input.employeeId));
      }),
    },
    events: os.events.handler(({ signal }) => pageEvents(signal)),
    library: {
      addNote: os.library.addNote.handler(({ input }) => {
        store.requireCompany();

        return { path: addFounderNote(input) };
      }),
      read: os.library.read.handler(({ input }) => {
        store.requireCompany();

        return readLibraryFile(input.path);
      }),
      view: os.library.view.handler(() => {
        store.requireCompany();

        return libraryView();
      }),
    },
    onboarding: {
      found: os.onboarding.found.handler(({ input: { hires, ...company } }) =>
        store.foundCompany({
          ...company,
          hires: hires.map((hire, i) => ({ runner: runnerPool.pickRunner(i), ...hire })),
        }),
      ),
      hires: os.onboarding.hires.handler(async ({ input }) => {
        const candidates = await generateCandidates(input);

        return candidates.map((candidate, i) =>
          Object.assign(candidate, {
            spriteSeed: spriteSeedFor(candidate.role, candidate.name, `-${i}`),
          }),
        );
      }),
    },
    contacts: {
      list: os.contacts.list.handler(() => listContacts(null, 200)),
    },
    email: {
      remove: os.email.remove.handler(() => removeEmailSetup()),
      save: os.email.save.handler(async ({ input }) => {
        await saveEmailSetup(input);
        founder.resumeIntegrationAsks("email");
      }),
      status: os.email.status.handler(() => emailStatus()),
    },
    neon: {
      keyStatus: os.neon.keyStatus.handler(() => neonKeyStatus()),
      removeKey: os.neon.removeKey.handler(() => removeNeonKey()),
      saveKey: os.neon.saveKey.handler(async ({ input }) => {
        await saveNeonKey(input.key);
        founder.resumeIntegrationAsks("neon");
      }),
    },
    printful: {
      removeToken: os.printful.removeToken.handler(() => removePrintfulToken()),
      saveToken: os.printful.saveToken.handler(async ({ input }) => {
        await savePrintfulToken(input.token);
        founder.resumeIntegrationAsks("printful");
      }),
      tokenStatus: os.printful.tokenStatus.handler(() => printfulTokenStatus()),
    },
    products: {
      create: os.products.create.handler(({ input }) => startProduct(input, null)),
      kill: os.products.kill.handler(({ input }) =>
        retireProduct(input.productId, input.reason, null),
      ),
      list: os.products.list.handler(() => store.listProducts()),
      open: os.products.open.handler(({ input }) => openProduct(input.productId)),
      status: os.products.status.handler(({ input }) => productStatus(input.productId)),
    },
    save: {
      openFolder: os.save.openFolder.handler(async () => {
        await host().open({ kind: "path", target: rootDir() });
      }),
      report: os.save.report.handler(async () => {
        const refusal = await runnerPool.sandboxRefusal();

        return notingSandbox(store.loadReport(), refusal);
      }),
      reset: os.save.reset.handler(() => resetGame()),
    },
    stripe: {
      keyStatus: os.stripe.keyStatus.handler(() => stripeKeyStatus()),
      removeKey: os.stripe.removeKey.handler(async () => {
        await removeStripeKey();
        pulse.now();
      }),
      saveKey: os.stripe.saveKey.handler(async ({ input }) => {
        await saveStripeKey(input.key);
        pulse.now();
        founder.resumeIntegrationAsks("stripe");
      }),
    },
    tasks: {
      answer: os.tasks.answer.handler(({ input }) =>
        founder.answerQuestion(input.taskId, input.answer),
      ),
      assign: os.tasks.assign.handler(({ input }) =>
        founder.assign(input.taskId, input.employeeId),
      ),
      list: os.tasks.list.handler(({ input }) => store.queryTasks(input)),
      resolveAction: os.tasks.resolveAction.handler(({ input }) =>
        founder.resolveAction(input.taskId, input.reply),
      ),
      resolveApproval: os.tasks.resolveApproval.handler(({ input }) =>
        founder.resolveApproval(input.taskId, input.approved),
      ),
      shipped: os.tasks.shipped.handler(() => store.shippingLog()),
    },
    team: {
      messages: os.team.messages.handler(({ input }) =>
        store.recentTeamMessages(input.limit ?? 30),
      ),
      post: os.team.post.handler(({ input }) => founder.founderMessage(input.text)),
    },
    vercel: {
      connect: os.vercel.connect.handler(async ({ input }) => {
        vercelConnected(await connectVercel(input));
      }),
      disconnect: os.vercel.disconnect.handler(({ input }) => disconnectVercel(input.productId)),
      projects: os.vercel.projects.handler(({ input }) => listVercelProjects(input.token)),
      saveCompanyToken: os.vercel.saveCompanyToken.handler(async ({ input }) => {
        vercelConnected(await saveCompanyVercelToken(input.token));
      }),
      saveToken: os.vercel.saveToken.handler(async ({ input }) => {
        vercelConnected(await saveVercelToken(input));
      }),
      tokenStatus: os.vercel.tokenStatus.handler(() => vercelTokenStatus()),
    },
    whop: {
      keyStatus: os.whop.keyStatus.handler(() => whopKeyStatus()),
      removeKey: os.whop.removeKey.handler(() => removeWhopKey()),
      saveKey: os.whop.saveKey.handler(async ({ input }) => {
        const added = whopKeyStatus().state === "unset";
        await saveWhopKey(input.key);

        if (added) {
          founder.askPaymentsAgain();
        }

        founder.resumeIntegrationAsks("whop");
      }),
    },
  });
};
