import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addUsage, zeroUsage } from "@repo/agent-driver/events";
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { isDeepStrictEqual } from "node:util";
import type { AuthFlowEvent, RunOutcome } from "@repo/domain/domain";
import { SANDBOX } from "@repo/sandbox/fixture";
import type { Sandbox } from "@repo/sandbox/profile";
import type { SandboxState } from "./sandbox.ts";
import { SKILLS, found } from "../test-support/runs.ts";
import { freshSave } from "../test-support/save.ts";
import * as store from "../store/store.ts";
import { createRunnerPool, outcomeOf, sessionFor, sessionsAfter } from "./runner-pool.ts";
import type { RunnerPoolDeps } from "./runner-pool.ts";
import { askBox } from "./ask-box.ts";
import { signInCommand } from "@repo/sandbox/profile";
import { controlPlane } from "../control-plane.ts";
import { startLogin } from "./onboarding.ts";

const root = freshSave();

const failed = {
  class: "other",
  error: "exceeded the 45m session limit — killed",
  kind: "failed",
} as const;

const limited = {
  class: "usage-limit",
  error: "You've hit your session limit",
  kind: "failed",
  reportedReset: null,
} as const;

const overloaded = {
  class: "overloaded",
  error: "API Error: 529 Overloaded",
  kind: "failed",
} as const;

const accessRefused = {
  class: "access-denied",
  error: "Your organization must verify before using the API.",
  kind: "failed",
} as const;

const refusedLogin = { class: "auth", error: "Failed to authenticate", kind: "failed" } as const;

const untilOf = (outcome: RunOutcome) => (outcome.kind === "resting" ? outcome.until : 0);

describe("addUsage", () => {
  it("counts both attempts of a retried turn, dollars as already priced", () => {
    const stale = { cachedTokens: 1, costUsd: 0.02, inputTokens: 10, outputTokens: 0 };
    const fresh = { cachedTokens: 5, costUsd: 0.5, inputTokens: 200, outputTokens: 40 };
    assert.deepEqual(addUsage(stale, fresh), {
      cachedTokens: 6,
      costUsd: 0.52,
      inputTokens: 210,
      outputTokens: 40,
    });
    assert.deepEqual(addUsage(zeroUsage(), fresh), fresh);
  });
});

describe("outcomeOf", () => {
  const resting = {
    cause: "usage-limit",
    error: limited.error,
    kind: "resting",
    until: 99,
  } as const;

  const failure = { error: failed.error, kind: "failed" } as const;
  const signedOut = { error: refusedLogin.error, kind: "signedOut" } as const;

  it("is how the turn left its runner when nothing was asked", () => {
    assert.deepEqual(outcomeOf({ kind: "done" }, null, false), { kind: "done" });
    assert.deepEqual(outcomeOf(resting, null, false), resting);
    assert.deepEqual(outcomeOf(failure, null, false), failure);
    assert.deepEqual(outcomeOf(signedOut, null, false), signedOut);
  });

  it("waits on the founder whenever something was asked, however the turn ended", () => {
    const ask = { question: "Ship it?", type: "question" } as const;
    assert.deepEqual(outcomeOf(resting, ask, false), { ask, kind: "blocked" });
    assert.deepEqual(outcomeOf(failure, ask, true), { ask, kind: "blocked" });
  });

  it("does not hold the task to a turn the app stopped, unless it finished anyway", () => {
    assert.deepEqual(outcomeOf(failure, null, true), { kind: "interrupted" });
    assert.deepEqual(outcomeOf(signedOut, null, true), { kind: "interrupted" });
    assert.deepEqual(outcomeOf({ kind: "done" }, null, true), { kind: "done" });
  });
});

const poolOf = (deps: Partial<RunnerPoolDeps> = {}) =>
  createRunnerPool({
    checkSandbox: () => Promise.resolve({ kind: "sandboxed" }),
    resolveSandbox: () => Promise.resolve(SANDBOX),
    restFile: () => null,
    skills: () => SKILLS,
    ...deps,
  });

describe("a limit a turn hit", () => {
  const hour = 3_600_000;

  it("parks a runner until the reset its provider reported, and only that runner", () => {
    const pool = poolOf();
    const until = Date.now() + 60_000;
    pool.heed("claude", { ...limited, reportedReset: until });
    assert.equal(pool.restingRunner("claude"), until);
    assert.equal(pool.restingRunner("codex"), null);
    assert.deepEqual(pool.restingRunners(), { claude: until });
  });

  it("wakes a runner once its limit has lifted", () => {
    const pool = poolOf();
    pool.heed("codex", { ...limited, reportedReset: Date.now() - 1 });
    assert.equal(pool.restingRunner("codex"), null);
    assert.ok(!("codex" in pool.restingRunners()));
  });

  it("rests a runner half an hour when its provider named no reset", () => {
    const pool = poolOf();
    const before = Date.now();
    const outcome = pool.heed("claude", limited);
    assert.partialDeepStrictEqual(outcome, {
      cause: "usage-limit",
      error: limited.error,
      kind: "resting",
    });
    assert.ok(untilOf(outcome) >= before + hour / 2);
    assert.ok(untilOf(outcome) <= Date.now() + hour / 2);
    assert.equal(pool.restingRunner("claude"), untilOf(outcome));
  });

  it("never rests a runner past 12 hours, whatever reset was named", () => {
    const pool = poolOf();
    const before = Date.now();
    const outcome = pool.heed("claude", { ...limited, reportedReset: before + 72 * hour });
    assert.ok(untilOf(outcome) >= before + 12 * hour);
    assert.ok(untilOf(outcome) <= Date.now() + 12 * hour);
  });

  it("fails the task, resting no runner, on any failure that is not the runner's", () => {
    const pool = poolOf();
    assert.deepEqual(pool.heed("codex", failed), { error: failed.error, kind: "failed" });
    const spent = { class: "context", error: "context window exceeded", kind: "failed" } as const;
    assert.deepEqual(pool.heed("codex", spent), { error: spent.error, kind: "failed" });
    assert.deepEqual(pool.restingRunners(), {});
    assert.deepEqual(pool.heed("codex", { kind: "completed" }), { kind: "done" });
  });
});

describe("an overloaded provider", () => {
  const minute = 60_000;
  const pool = poolOf();

  const restAfterOverload = () => {
    const before = Date.now();
    const until = untilOf(pool.heed("codex", overloaded));
    assert.equal(pool.restingRunner("codex"), until);

    return Math.round((until - before) / minute);
  };

  it("rests the runner for a minute, doubling with each in a row up to a quarter hour", () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6].map(restAfterOverload), [1, 2, 4, 8, 15, 15]);
  });

  it("starts at a minute again once a turn ends another way", () => {
    const fresh = poolOf();

    const rest = () => {
      const before = Date.now();

      return Math.round((untilOf(fresh.heed("claude", overloaded)) - before) / minute);
    };

    assert.equal(rest(), 1);
    assert.equal(rest(), 2);
    const held = fresh.restingRunner("claude");
    fresh.heed("claude", failed);
    assert.equal(untilOf(fresh.heed("claude", overloaded)), held);
    assert.equal(rest(), 2);
  });

  it("never shortens a usage limit's rest, which a turn still in flight may end under", () => {
    const fresh = poolOf();
    const lifts = Date.now() + 3 * 3_600_000;
    fresh.heed("claude", { ...limited, reportedReset: lifts });
    assert.partialDeepStrictEqual(fresh.heed("claude", overloaded), { until: lifts });
    assert.partialDeepStrictEqual(outcomeOf(fresh.heed("claude", overloaded), null, false), {
      kind: "resting",
      until: lifts,
    });
  });
});

describe("a provider refusing access no sign-in repairs", () => {
  const minute = 60_000;

  const restOf = (outcome: RunOutcome, before: number) =>
    Math.round((untilOf(outcome) - before) / minute);

  it("rests the runner on an overload's backoff, never signing it out or spending the session", () => {
    const pool = poolOf();

    const signedInClaude = {
      authed: true,
      bin: "claude",
      id: "claude",
      installed: true,
      version: "1.0.0",
    } as const;

    const rests = [1, 2, 3, 4, 5].map(() => restOf(pool.heed("claude", accessRefused), Date.now()));
    assert.deepEqual(rests, [1, 2, 4, 8, 15]);
    assert.equal(pool.needsSignIn(signedInClaude), false);
    assert.partialDeepStrictEqual(outcomeOf(pool.heed("claude", accessRefused), null, false), {
      cause: "access-denied",
      error: accessRefused.error,
      kind: "resting",
    });
  });

  it("shares one streak with an overload, which a turn ending another way starts over", () => {
    const pool = poolOf();
    assert.equal(restOf(pool.heed("codex", overloaded), Date.now()), 1);
    assert.equal(restOf(pool.heed("codex", accessRefused), Date.now()), 2);
    pool.heed("codex", failed);
    const held = pool.restingRunner("codex");
    assert.partialDeepStrictEqual(pool.heed("codex", accessRefused), { until: held });
  });
});

describe("a rest the last launch left", () => {
  const box = mkdtempSync(path.join(tmpdir(), "idlebiz-rest-"));
  const file = path.join(box, "state", "runner-rest.json");
  after(() => rmSync(box, { force: true, recursive: true }));

  it("holds after a restart, so no parked task spawns once to be refused", async () => {
    const lifts = Date.now() + 3_600_000;
    poolOf({ restFile: () => file }).heed("claude", { ...limited, reportedReset: lifts });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf-8")), { claude: lifts });

    const restarted = poolOf({ restFile: () => file });
    restarted.init();
    await restarted.sandboxRefusal();
    assert.deepEqual(restarted.restingRunners(), { claude: lifts });
  });

  it("drops a rest that lifted while the app was closed, and reads a missing or broken file as none", async () => {
    writeFileSync(file, JSON.stringify({ claude: Date.now() - 1, codex: Date.now() + 60_000 }));
    const restarted = poolOf({ restFile: () => file });
    restarted.init();
    await restarted.sandboxRefusal();
    assert.deepEqual(Object.keys(restarted.restingRunners()), ["codex"]);

    writeFileSync(file, "{ not json");
    const broken = poolOf({ restFile: () => file });
    broken.init();
    assert.deepEqual(broken.restingRunners(), {});

    const missing = poolOf({ restFile: () => path.join(box, "missing", "runner-rest.json") });
    missing.init();
    assert.deepEqual(missing.restingRunners(), {});

    const none = poolOf();
    none.init();
    assert.deepEqual(none.restingRunners(), {});
    assert.equal(
      none.heed("codex", { ...limited, reportedReset: Date.now() + 60_000 }).kind,
      "resting",
    );
  });
});

const sessionOf = (id: string, taskId: string, workspace = "/save/products/a/workspace") => ({
  id,
  instructionsDigest: "told",
  taskId,
  workspace,
});

describe("sessionsAfter", () => {
  const kept = sessionOf("kept", "pricing");
  const { id: _id, ...ran } = sessionOf("ran", "launch");
  const completed = { end: { kind: "completed" }, sessionId: "ran" } as const;

  it("keeps the session of a task still unfinished, ahead of the others", () => {
    assert.deepEqual(sessionsAfter(completed, [kept], ran, false), [{ ...ran, id: "ran" }, kept]);
    assert.deepEqual(sessionsAfter({ end: failed, sessionId: "ran" }, [kept], ran, false), [
      { ...ran, id: "ran" },
      kept,
    ]);
  });

  it("forgets it once the task is done, so the next one starts fresh", () => {
    assert.deepEqual(sessionsAfter(completed, [kept], ran, true), [kept]);
    assert.deepEqual(sessionsAfter(completed, [{ ...ran, id: "ran" }, kept], ran, true), [kept]);
  });

  it("hands a session on to the task that carries it on, never keeping it twice", () => {
    const asked = { ...ran, id: "ran", taskId: "asked" };
    assert.deepEqual(sessionsAfter(completed, [asked], ran, false), [{ ...ran, id: "ran" }]);
  });

  it("leaves what was stored when the turn opened no session", () => {
    assert.deepEqual(sessionsAfter({ end: failed }, [kept], ran, false), [kept]);
  });

  it("forgets a session only a new one can follow", () => {
    const spent = { class: "context", error: "context window exceeded", kind: "failed" } as const;
    const turn = { end: spent, sessionId: "ran" };
    assert.deepEqual(sessionsAfter(turn, [{ ...ran, id: "ran" }, kept], ran, false), [kept]);
  });
});

describe("sessionFor", () => {
  const sessions = [sessionOf("s1", "launch"), sessionOf("s2", "pricing")];
  const workspace = "/save/products/a/workspace";

  it("resumes the session its task left, or the one that asked what it answers", () => {
    const retried = { answers: null, id: "pricing", workspace };
    const answered = { answers: "launch", id: "continue-launch", workspace };
    assert.equal(sessionFor(sessions, retried)?.id, "s2");
    assert.equal(sessionFor(sessions, answered)?.id, "s1");
  });

  it("starts a new task fresh", () => {
    assert.equal(sessionFor(sessions, { answers: null, id: "teaser", workspace }), null);
  });

  it("starts fresh in any other folder, where claude could not record the turn", () => {
    const elsewhere = { answers: null, id: "launch", workspace: "/save/products/b/workspace" };
    assert.equal(sessionFor(sessions, elsewhere), null);
  });
});

const storedLoginClaude = (exit: number) => {
  const cli = path.join(root, "claude");
  const script = `case "$1 $2" in --version*) echo 1.0.0 ;; "auth login") exit ${exit} ;; *) echo '{"loggedIn": true}' ;; esac`;
  writeFileSync(cli, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  process.env.CLAUDE_BIN = cli;
};

const signingIn = {
  message: "Signing in to Claude Code — your browser will open…",
  type: "progress",
};

const withoutClis = () => {
  const touched = ["CLAUDE_BIN", "CODEX_BIN"];
  const previous = Object.fromEntries(touched.map((key) => [key, process.env[key]]));
  beforeEach(() => {
    for (const key of touched) {
      process.env[key] = path.join(root, `no-${key}`);
    }
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        // oxlint-disable-next-line typescript/no-dynamic-delete -- process.env stringifies an assigned undefined; delete is the only unset
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
};

describe("a sandbox the boot check refuses", () => {
  withoutClis();

  const refused: SandboxState = {
    kind: "refused",
    reason: "sandbox-exec timed out, so none will start.",
  };

  const holding: SandboxState = { kind: "sandboxed" };

  it("starts no run and says why, then checks again when the CLIs are looked for again", async (t) => {
    const verdicts = [refused, holding];
    let checks = 0;

    const pool = poolOf({
      checkSandbox: () => {
        checks += 1;

        return Promise.resolve(verdicts[checks - 1] ?? holding);
      },
    });

    const logged = t.mock.method(console, "error");

    try {
      pool.init();
      assert.equal(pool.runsSandboxed(), false);
      assert.equal(await pool.sandboxRefusal(), "sandbox-exec timed out, so none will start.");
      assert.equal(pool.runsSandboxed(), false);
      assert.ok(
        logged.mock.calls.some(
          ({ arguments: [label, detail] }) =>
            label === "[sandbox]" && detail === "sandbox-exec timed out, so none will start.",
        ),
      );

      await pool.refresh();

      assert.equal(await pool.sandboxRefusal(), null);
      assert.equal(pool.runsSandboxed(), true);
      await pool.refresh();
      assert.equal(checks, 2);
    } finally {
      logged.mock.restore();
    }
  });
});

const onMac = process.platform === "darwin";

const anyRunnerUnder = async (resolveSandbox: () => Promise<Sandbox>) => {
  const pool = poolOf({ resolveSandbox });
  pool.init();

  return await pool.hasAnyRunner();
};

describe("the sandbox a run starts under", { skip: !onMac }, () => {
  withoutClis();
  let canary = "";
  beforeEach(() => {
    canary = path.join(realpathSync(root), "canary");
    writeFileSync(canary, "canary");
    const cli = path.join(root, "claude");
    const script = `[ "$1" = --version ] && { cat "${canary}" && exit 3; echo 1.0.0; } || echo '{"loggedIn": true}'`;
    writeFileSync(cli, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    process.env.CLAUDE_BIN = cli;
  });

  const sandboxing = (): Sandbox => ({
    ...SANDBOX,
    unreadable: [{ match: "subpath", path: canary }],
  });

  it("finds a CLI only under its sandbox, and none with no sandbox", async (t) => {
    assert.equal(await anyRunnerUnder(() => Promise.resolve(sandboxing())), true);
    assert.equal(
      await anyRunnerUnder(() => Promise.resolve({ ...SANDBOX, unreadable: [] })),
      false,
    );
    const logged = t.mock.method(console, "error");

    try {
      assert.equal(await anyRunnerUnder(() => Promise.reject(new Error("no sandbox"))), false);
      assert.ok(
        logged.mock.calls.some(
          ({ arguments: [label, detail] }) =>
            label === "[probe]" && isDeepStrictEqual(detail, new Error("no sandbox")),
        ),
      );
    } finally {
      logged.mock.restore();
    }
  });

  it("signs a CLI in under its runner's sandbox, free to open the browser, and not at all while the sandbox is refused", async (t) => {
    const sandboxed = poolOf({ resolveSandbox: () => Promise.resolve(sandboxing()) });
    sandboxed.init();
    assert.deepEqual(
      await sandboxed.sandboxedSignIn("codex", ["codex", "login"]),
      signInCommand(sandboxing(), "codex", ["codex", "login"]),
    );

    const refused = poolOf({
      checkSandbox: () => Promise.resolve({ kind: "refused", reason: "no sandbox-exec here." }),
      resolveSandbox: () => Promise.resolve(sandboxing()),
    });

    const logged = t.mock.method(console, "error");

    try {
      refused.init();
      await assert.rejects(
        refused.sandboxedSignIn("claude", ["claude", "auth", "login"]),
        /no sandbox-exec here\./u,
      );
      assert.equal(await refused.hasAnyRunner(), false);
    } finally {
      logged.mock.restore();
    }
  });

  it("checks the sandbox only once main's PATH has settled, and starts no run before", async () => {
    const shellAnswered = Promise.withResolvers<null>();
    let checked = 0;

    const pool = poolOf({
      checkSandbox: () => {
        checked += 1;

        return Promise.resolve({ kind: "sandboxed" });
      },
      resolveSandbox: () => Promise.resolve(sandboxing()),
    });

    pool.init(
      (async () => {
        await shellAnswered.promise;
      })(),
    );
    await Promise.resolve();
    assert.equal(checked, 0);
    assert.equal(pool.runsSandboxed(), false);

    shellAnswered.resolve(null);

    assert.equal(await pool.sandboxRefusal(), null);
    assert.equal(checked, 1);
    assert.equal(pool.runsSandboxed(), true);
  });

  it("is resolved again for every run, and none starts without one", async () => {
    let resolved = 0;

    const pool = poolOf({
      resolveSandbox: () => {
        resolved += 1;

        return resolved === 1
          ? Promise.resolve(sandboxing())
          : Promise.reject(new Error(`no sandbox ${resolved}`));
      },
    });

    pool.init();
    assert.equal(await pool.hasAnyRunner(), true);
    await assert.rejects(pool.completeOneShot("hire"), /no sandbox 2/u);
    await assert.rejects(pool.completeOneShot("hire"), /no sandbox 3/u);
  });

  it("reads a runner whose login a turn found refused as signed out, however often its stored login is read again", async () => {
    storedLoginClaude(0);
    const pool = poolOf();
    pool.init();
    assert.equal(await pool.hasAnyRunner(), true);
    assert.deepEqual(await pool.signedOut(), ["codex"]);

    pool.heed("claude", refusedLogin);

    assert.equal(pool.signedIn("claude"), false);
    assert.equal(await pool.hasAnyRunner(), false);
    await pool.refresh();
    assert.deepEqual(await pool.signedOut(), ["claude", "codex"]);
  });

  it("signs a refused login in again, though its stored login reads as signed in, and counts it only once that sign-in succeeds", async () => {
    const pool = poolOf();
    storedLoginClaude(1);
    pool.init();
    pool.heed("claude", refusedLogin);
    const heard: AuthFlowEvent[] = [];
    await startLogin(pool, (e) => heard.push(e));
    assert.ok(heard.some((item) => isDeepStrictEqual(item, signingIn)));
    assert.ok(!heard.some((item) => isDeepStrictEqual(item, { type: "done" })));
    assert.equal(pool.signedIn("claude"), false);

    storedLoginClaude(0);
    heard.length = 0;
    await startLogin(pool, (e) => heard.push(e));
    assert.ok(heard.some((item) => isDeepStrictEqual(item, signingIn)));
    assert.ok(heard.some((item) => isDeepStrictEqual(item, { type: "done" })));
    assert.deepEqual(await pool.signedOut(), ["codex"]);
  });

  it("lets a task's run write only its own folders in the save, and the hiring one-shot none", async () => {
    const asked: (readonly string[])[] = [];

    const pool = poolOf({
      resolveSandbox: (writable) => {
        asked.push(writable);

        return asked.length === 1
          ? Promise.resolve(sandboxing())
          : Promise.reject(new Error("no sandbox"));
      },
    });

    pool.init();
    await pool.hasAnyRunner();
    const company = found();
    const [emp] = store.listEmployees();
    const [product] = store.listProducts();

    if (emp === undefined || product === undefined) {
      throw new Error("founded without a hire or a product");
    }

    const task = {
      answers: null,
      description: "",
      id: "t",
      title: "work",
      workspace: product.workspaceDir,
    };

    const tools = {
      asks: askBox(() => {}),
      call: () => Promise.reject(new Error("called a tool without a test asking for it")),
    };

    await assert.rejects(pool.completeOneShot("hire"), /no sandbox/u);
    await controlPlane.start();

    try {
      await assert.rejects(
        pool.runTask(emp, company, task, () => {}, tools, new AbortController().signal),
        /no sandbox/u,
      );
    } finally {
      controlPlane.stop();
    }

    assert.deepEqual(asked, [
      [],
      [],
      [
        product.workspaceDir,
        company.workspaceDir,
        path.join(root, "company", "agents", emp.id, "memory"),
        path.join(root, "cache"),
      ],
    ]);
  });
});
