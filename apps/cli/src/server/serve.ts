import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { RPCHandler } from "@orpc/server/node";
import { RequestLimitHandlerPlugin } from "@orpc/server/plugins";
import { z } from "zod";
import { endAllAgents } from "@repo/agent-driver/acp-session";
import { RPC_PREFIX } from "@repo/contract/routes";
import { inheritedEnv, startedShell } from "../env.ts";
import { packageFile } from "../paths.ts";
import { activityEvents } from "./company/activity.ts";
import { bundledSkillsDir, layOutSkills } from "./agents/bundled-skills.ts";
import { writeAgentLauncher } from "./app/agent-launcher.ts";
import { runnerPool } from "./agents/runner-pool.ts";
import { logRunDenials } from "./agents/sandbox.ts";
import { setAutopilot } from "./company/actions.ts";
import { switchOffBeforeReset } from "./stripe/reset-links.ts";
import { controlPlane } from "./control-plane.ts";
import { deployToVercel } from "./vercel/deploy.ts";
import { attachDomain, domainOffer } from "./vercel/domains.ts";
import { sendEmail } from "./mail/email.ts";
import { createDatabase } from "./neon/neon.ts";
import { founderActions } from "./page/founder-actions.ts";
import { askForInbox } from "./app/inbox-opening.ts";
import { host, hostOver, launchSchema, setHost, trayClickSchema, windowSchema } from "./host.ts";
import type { Handoff, Launch, WindowChange } from "./host.ts";
import { keepAwake } from "./app/keep-awake.ts";
import { broadcast } from "./lib/broadcast.ts";
import { identityRefusal } from "./lib/founder-env.ts";
import { suspendWrites } from "./lib/fs.ts";
import { initLog } from "./lib/log.ts";
import { guarded, report } from "./lib/report.ts";
import { adoptShellPath } from "./lib/shell-path.ts";
import { openedAtLogin } from "./app/login-item.ts";
import { pulse } from "./pulse.ts";
import { createPageRouter } from "./page/router.ts";
import { devPageOrigin, startPageServer } from "./page/server.ts";
import { closeFounderDoor, openFounderDoor } from "./page/founder-door.ts";
import type { PageServer, PageSource } from "./page/server.ts";
import { launchRoot, openSave, rootDir, runBinDir, runSkillsDir } from "./paths.ts";
import { readPrintFile } from "./printful/listing.ts";
import { printfulCatalog, printfulQuote } from "./printful/api.ts";
import { stdioPeer } from "./relay/stdio.ts";
import { claimSave } from "./app/save-claim.ts";
import type { SaveClaim } from "./app/save-claim.ts";
import { createScheduler } from "./scheduler.ts";
import { clearVault, openVault } from "./vault/vault.ts";
import * as store from "./store/store.ts";
import { tokenRenewalsEnded } from "./company/events.ts";
import { stopStripeCli } from "./stripe-projects/cli.ts";
import { createConnections } from "./stripe-projects/connect.ts";
import { stripeAccess, stripePaymentLink, stripeShippedLink } from "./stripe/links.ts";
import type { Integrations } from "./tools/define.ts";
import { openUnlockPage } from "./orders/unlock-page.ts";
import { appTray } from "./app/tray.ts";
import { installFromMenu, startUpdateChecks, updateStatus } from "./app/updates.ts";
import { makeVercelProject, renewVercelToken } from "./vercel/product-project.ts";
import { productionHosts, takesToken } from "./vercel/projects.ts";
import { setVercelEnv } from "./vercel/env.ts";
import { missingPermissions } from "./whop/key.ts";
import { sellOnWhop } from "./whop/offers.ts";

initLog();

openSave(launchRoot(inheritedEnv()));

const integrations: Integrations = {
  attachDomain,
  createDatabase,
  createPaymentLink: stripePaymentLink,
  createPrintLink: stripeShippedLink,
  deploy: deployToVercel,
  domainOffer,
  makeVercelProject,
  openUnlockPage,
  printCatalog: printfulCatalog,
  productionHosts,
  quotePrint: printfulQuote,
  readPrintFile,
  renewVercelToken,
  sellOnWhop,
  sendEmail,
  setEnv: setVercelEnv,
  stripeAccess,
  takesVercelToken: takesToken,
  whopMissing: missingPermissions,
};

const scheduler = createScheduler(
  runnerPool,
  keepAwake((on) => {
    host().keepAwake(on);
  }),
  integrations,
);

const founder = founderActions(scheduler);

const connections = createConnections({
  changed: (status) => {
    broadcast("connections", status);
  },
  connected: (service) => {
    pulse.now();
    founder.resumeIntegrationAsks(service);
  },
  open: (url) => host().open({ kind: "url", target: url }),
});

const stopAgents = async () => {
  connections.cancel();
  stopStripeCli();
  await scheduler.shutdown();
  await endAllAgents();
};

const resetGame = async () => {
  pulse.stop();
  suspendWrites();

  try {
    const [, linksLeft] = await Promise.all([stopAgents(), switchOffBeforeReset()]);
    await Promise.all([connections.ended(), tokenRenewalsEnded()]);

    try {
      await clearVault();
    } catch (error) {
      report("reset vault", error);
    }

    await rm(rootDir(), { force: true, maxRetries: 5, recursive: true, retryDelay: 200 });

    if (linksLeft) {
      await host().messageBox({
        detail: linksLeft,
        kind: "warning",
        message: "Some of the company's sales need you in Stripe, Whop or Printful",
      });
    }
  } finally {
    setImmediate(() => {
      host().relaunch();
    });
  }
};

const MARK_THROTTLE_MS = 60_000;
let markedAt = 0;

const markSeen = (throttled: boolean) => {
  const now = Date.now();

  if (throttled && now - markedAt < MARK_THROTTLE_MS) {
    return;
  }

  const company = store.getCompany();

  if (company) {
    store.markSeen(now);
    markedAt = now;
  }
};

const windowChanged = ({ state }: WindowChange) => {
  if (state !== "shown") {
    markSeen(state === "blurred");
  }

  if (state === "hidden" || state === "shown") {
    appTray.setWindowless(state === "hidden");
  }
};

let booting: Promise<void> | null = null;

const bootSettled = async () => {
  await booting?.catch(() => null);
};

let claim: SaveClaim | null = null;

let page: PageServer | null = null;

let quitting: Promise<void> | null = null;

const quit = async () => {
  quitting ??= (async () => {
    await bootSettled();
    pulse.stop();

    try {
      await stopAgents();
    } finally {
      controlPlane.stop();

      if (page !== null) {
        closeFounderDoor(rootDir());
      }

      await page?.stop();
      claim?.release();
    }
  })();
  await quitting;
};

const quitAndExit = () => {
  void (async () => {
    await quit();
    process.exit(0);
  })();
};

const peer = stdioPeer(quitAndExit);

for (const signal of ["SIGTERM", "SIGINT"] satisfies NodeJS.Signals[]) {
  process.once(signal, quitAndExit);
}

const pageSourceOf = (launch: Launch): PageSource => {
  if (launch.pageDevUrl === null) {
    const dir = packageFile("dist/page");

    if (!existsSync(path.join(dir, "index.html"))) {
      throw new Error(`the window's page is not built: ${dir} holds no index.html`);
    }

    return { dir, kind: "built" };
  }

  if (launch.packaged) {
    throw new Error("a packaged IdleBiz serves only the page it ships");
  }

  return { kind: "dev", origin: devPageOrigin(launch.pageDevUrl) };
};

const boot = async (launch: Launch) => {
  setHost(hostOver(peer), launch);

  if (launch.packaged) {
    const refused = identityRefusal(homedir(), startedShell(), userInfo());

    if (refused !== null) {
      throw new Error(refused);
    }
  }

  claim = await claimSave(rootDir(), homedir());
  const vaultProblem = openVault(launch, host());
  store.initStore();

  if (vaultProblem) {
    store.noteUnreadable("secrets", vaultProblem.where, vaultProblem.cause);
  }

  runnerPool.init(adoptShellPath(launch.packaged));
  logRunDenials();
  writeAgentLauncher(runBinDir(), process.execPath, packageFile("dist/index.js"));
  layOutSkills(bundledSkillsDir(), runSkillsDir());
  await controlPlane.start();

  const rpc = new RPCHandler(createPageRouter({ connections, founder, resetGame }), {
    plugins: [new RequestLimitHandlerPlugin({ maxBodySize: 1024 * 1024 })],
  });

  const served = await startPageServer({
    handleRpc: async (request, response) => {
      const { matched } = await rpc.handle(request, response, { context: {}, prefix: RPC_PREFIX });

      return matched;
    },
    page: pageSourceOf(launch),
  });

  page = served;
  openFounderDoor(rootDir(), {
    origin: served.origin,
    pid: process.pid,
    token: served.founderToken,
  });

  activityEvents.on("activity", (e) => {
    broadcast("activity", e);

    if (e.kind === "run.end" && e.payload.settled === "blocked") {
      founder.answerWaiting();
    }
  });
  scheduler.start();
  founder.answerWaiting();

  pulse.start();

  appTray.start();

  if (openedAtLogin()) {
    appTray.startWindowless();
  }

  startUpdateChecks(() => {
    appTray.refresh();
    broadcast("update", updateStatus());
  });

  void (async () => {
    await runnerPool.sandboxRefusal();
    guarded("drain queue", () => scheduler.tick());
  })();
};

peer.handle("hello", launchSchema, async (launch) => {
  try {
    booting = boot(launch);
    await booting;
  } catch (error) {
    report("boot", error);
    throw error;
  }

  return null;
});

peer.handle("handoff", z.null(), (): Handoff => {
  if (page === null) {
    throw new Error("IdleBiz is still starting.");
  }

  const { handoffUrl, origin } = page.handoff();

  return { handoffUrl, origin };
});

peer.handle("quit", z.null(), async () => {
  await quit();

  return null;
});

peer.on("window", windowSchema, windowChanged);

peer.on("tray", trayClickSchema, ({ on }) => {
  if (store.getCompany()) {
    guarded("tray autopilot", () => setAutopilot(on));
  }
});

peer.on("inbox", z.null(), () => {
  askForInbox();
  broadcast("opening", null);
});

peer.on("update", z.null(), () => {
  void installFromMenu();
});
