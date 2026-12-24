import { isDeepStrictEqual } from "node:util";
import { setImmediate as settle } from "node:timers/promises";
import { QueryObserver } from "@tanstack/react-query";
import type { DataTag, QueryKey, QueryObserverOptions } from "@tanstack/react-query";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import type { ActivityEvent } from "@repo/domain/activity";
import type {
  AuthFlowEvent,
  Company,
  Employee,
  RestingRunners,
  Task,
  TeamMessage,
} from "@repo/domain/domain";
import type { RunnerId } from "@repo/domain/runners";
import { ORPCError } from "@orpc/client";
import { implement } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { contract } from "@repo/contract/contract";
import type { PageEvent } from "@repo/contract/events";
import { RPC_PREFIX } from "@repo/contract/routes";
import { orpc } from "#/renderer/api.ts";
import { createPageEvents } from "#/renderer/page-events.ts";
import { createFaultReporter } from "#/renderer/report-fault.ts";
import type { Office, OfficeMessages } from "#/renderer/game/office-port.ts";
import { FEED_LINES } from "#/renderer/state/activity-reducer.ts";
import type { Boot } from "#/renderer/state/boot.ts";
import * as cached from "#/renderer/state/queries.ts";
import { createStore } from "#/renderer/state/store.ts";

const company: Company = {
  autopilot: true,
  budget: { mode: "infinite" },
  businessType: "software",
  createdAt: 0,
  founderName: "Kai",
  founderSpriteSeed: "kai",
  id: "co",
  leaderId: "lead",
  maxAgents: 4,
  mission: "",
  name: "Co",
  revenueUsd: null,
  ships: 0,
  spentUsd: 0,
  standingSignOffs: [],
  users: null,
  workspaceDir: "/tmp/co",
};

const employee = (id: string, status: Employee["status"] = "idle"): Employee => ({
  createdAt: 0,
  deskIndex: 0,
  id,
  lastRunMetrics: null,
  lastShip: null,
  name: id,
  persona: "",
  role: "engineer",
  runner: "claude",
  sessions: [],
  spriteSeed: id,
  status,
  title: "Engineer",
});

const stamp = { createdAt: 0, id: 1, runId: "r1", taskId: "t1" };

const started = (employeeId: string): ActivityEvent => ({
  ...stamp,
  employeeId,
  kind: "run.start",
});

const napping = (runner: "claude" | "codex", until: number): ActivityEvent => ({
  ...stamp,
  employeeId: "lead",
  kind: "runner.resting",
  payload: { cause: "usage-limit", error: "You've hit your limit", runner, until },
});

const refused = (employeeId: string): ActivityEvent => ({
  ...stamp,
  employeeId,
  kind: "run.end",
  payload: {
    costUsd: 0,
    outcome: { error: "Failed to authenticate", kind: "signedOut" },
    settled: "queued",
    summary: "",
  },
});

const hired = (employeeId: string): ActivityEvent => ({
  createdAt: 0,
  employeeId,
  id: 1,
  kind: "org.hired",
  payload: { by: "lead", name: employeeId, title: "Engineer" },
});

const asking = (assigneeId: string): Task => ({
  answers: null,
  assigneeId,
  attempts: 0,
  betId: null,
  completedAt: null,
  createdAt: 0,
  description: null,
  id: `ask-${assigneeId}`,
  origin: "work",
  priority: "medium",
  productId: null,
  state: { ask: { question: "Ship it?", type: "question" }, kind: "blocked", summary: null },
  title: "Ship it",
});

const raised = (employeeId: string): ActivityEvent => ({
  ...stamp,
  employeeId,
  kind: "run.ask",
  payload: { ask: { question: "Ship it?", type: "question" } },
});

const said = (id: number, text: string): ActivityEvent => ({
  createdAt: id,
  employeeId: null,
  id: 100 + id,
  kind: "chat",
  message: text,
  payload: { from: { kind: "founder" }, line: id, to: null },
});

type Late = "employees.list" | "agents.resting" | "company.get";

interface Stream {
  events: AsyncGenerator<PageEvent>;
  push: (event: PageEvent) => void;
  drop: () => void;
}

const openStream = (): Stream => {
  const queue: (PageEvent | "dropped")[] = [];
  let wake: (() => void) | null = null;

  const push = (next: PageEvent | "dropped") => {
    queue.push(next);
    wake?.();
    wake = null;
  };

  const arrival = () =>
    // oxlint-disable-next-line promise/avoid-new -- the test feeds the stream by hand
    new Promise<void>((resolve) => {
      wake = resolve;
    });

  const events = async function* events() {
    for (;;) {
      const next = queue.shift();

      if (next === "dropped") {
        throw new Error("main went away");
      }

      if (next === undefined) {
        await arrival();
      } else {
        yield next;
      }
    }
  };

  return { drop: () => push("dropped"), events: events(), push };
};

interface MainHolds {
  authed: boolean;
  signedOut: RunnerId[];
  employees: Employee[];
  resting: RestingRunners;
  room: TeamMessage[];
  tasks: Task[];
  down: boolean;
}

const PAGE_ORIGIN = "http://127.0.0.1:1";

const os = implement(contract);

interface Fault {
  where: string;
  message: string;
  stack?: string | undefined;
}

const fakeMain = (late: readonly Late[]) => {
  const main: MainHolds = {
    authed: true,
    down: false,
    employees: [employee("lead")],
    resting: {},
    room: [],
    signedOut: [],
    tasks: [],
  };

  const waiting: { method: Late; release: () => void }[] = [];
  const streams: Stream[] = [];
  const asked = new Map<string, number>();
  const order: string[] = [];
  const faults: Fault[] = [];

  const count = (method: string) => {
    asked.set(method, (asked.get(method) ?? 0) + 1);
    order.push(method);
  };

  const open = async (event: PageEvent | "dropped") => {
    const stream = streams.at(-1);

    if (!stream) {
      throw new Error("the page opened no stream of main's events");
    }

    if (event === "dropped") {
      stream.drop();
    } else {
      stream.push(event);
    }

    await settle();
  };

  const answerOf = <T>(method: Late, value: T) => {
    count(method);

    if (!late.includes(method)) {
      return Promise.resolve(value);
    }

    const answer = Promise.withResolvers<T>();
    waiting.push({ method, release: () => answer.resolve(value) });

    return answer.promise;
  };

  const counted = <T>(method: string, value: T) => {
    count(method);

    return value;
  };

  const router = {
    agents: {
      hasAuth: os.agents.hasAuth.handler(() =>
        counted("agents.hasAuth", { ok: main.authed, signedOut: main.signedOut }),
      ),
      resting: os.agents.resting.handler(() => answerOf("agents.resting", main.resting)),
    },
    app: {
      fault: os.app.fault.handler(({ input }) => {
        faults.push(input);
      }),
    },
    bets: { list: os.bets.list.handler(() => counted("bets.list", [])) },
    company: {
      get: os.company.get.handler(async () => {
        if (main.down) {
          throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "main went away" });
        }

        return await answerOf("company.get", company);
      }),
      setMaxAgents: os.company.setMaxAgents.handler(({ input }) => ({
        ...company,
        maxAgents: input.maxAgents,
      })),
    },
    connections: {
      status: os.connections.status.handler(() =>
        counted("connections.status", { connected: [], connecting: { kind: "idle" as const } }),
      ),
    },
    email: {
      status: os.email.status.handler(() => counted("email.status", { state: "unset" as const })),
    },
    employees: {
      list: os.employees.list.handler(() => answerOf("employees.list", main.employees)),
    },
    events: os.events.handler(() => {
      const stream = openStream();
      streams.push(stream);
      order.push("events");

      return stream.events;
    }),
    products: { list: os.products.list.handler(() => counted("products.list", [])) },
    save: {
      report: os.save.report.handler(() => counted("save.report", { skipped: [] })),
    },
    stripe: {
      keyStatus: os.stripe.keyStatus.handler(() => ({ state: "unset" as const })),
    },
    tasks: { list: os.tasks.list.handler(() => counted("tasks.list", main.tasks)) },
    team: {
      messages: os.team.messages.handler(({ input }) =>
        counted("team.messages", main.room.slice(-(input.limit ?? 30))),
      ),
    },
  };

  const handler = new RPCHandler(router, {
    toFetchResponse: { eventStream: { keepAlive: false } },
  });

  const api = async (url: string, init: RequestInit): Promise<Response> => {
    const { response } = await handler.handle(new Request(new URL(url, PAGE_ORIGIN), init), {
      context: {},
      prefix: RPC_PREFIX,
    });

    return response ?? new Response(null, { status: 404 });
  };

  const answer = async (method: Late) => {
    await settle();
    const at = waiting.findIndex((call) => call.method === method);
    const [call] = at === -1 ? [] : waiting.splice(at, 1);

    if (!call) {
      throw new Error(`nothing is waiting on ${method}`);
    }

    call.release();
    await settle();
  };

  return {
    answer,
    answerAll: async (method: Late) => {
      while (waiting.some((call) => call.method === method)) {
        await answer(method);
      }
    },
    api,
    asked: (method: string) => asked.get(method) ?? 0,
    calls: () => [...order],
    drop: () => open("dropped"),
    emit: (e: ActivityEvent) => open({ data: e, name: "activity" }),
    faults,
    login: (e: AuthFlowEvent) => open({ data: e, name: "auth" }),
    main,
    opened: () => streams.length,
  };
};

type FakeMain = ReturnType<typeof fakeMain>;

const fakeOffice = (heard: (message: keyof OfficeMessages) => void = () => {}) => {
  const told: { message: keyof OfficeMessages; payload: unknown }[] = [];

  const game: Office = {
    events: {
      emit: (message, payload) => {
        told.push({ message, payload });
        heard(message);
      },
      off: () => {},
      on: () => {},
    },
  };

  const walkedIn = () => told.flatMap((m) => (m.message === "spawn-employee" ? [m.payload] : []));

  const toldOf = (message: keyof OfficeMessages) =>
    told.filter((m) => m.message === message).length;

  return { game, toldOf, walkedIn };
};

const stops: (() => void)[] = [];

const freshPage = (api: FakeMain["api"]) => {
  mock.method(globalThis, "fetch", api);

  const queries = { ...cached, ...cached.answersOf(cached.createQueryClient()) };
  const reportFault = createFaultReporter();

  const store = createStore({
    answers: queries,
    events: createPageEvents(reportFault),
    reportFault,
  });

  const mounted = <T, E>(options: QueryObserverOptions<T, E, T, T, DataTag<QueryKey, T, E>>) => {
    const observer = new QueryObserver(queries.queryClient, options);
    stops.push(observer.subscribe(() => {}));

    return () => observer.getCurrentResult();
  };

  const shown = <T, E>(
    options: QueryObserverOptions<T, E, T, T, DataTag<QueryKey, T, E>>,
  ): (() => T | undefined) => {
    const result = mounted(options);

    return () => result().data;
  };

  const windowShows = (): (() => Boot["kind"]) => {
    const saveRead = mounted(orpc.save.report.queryOptions());
    const companyRead = mounted(queries.companyQuery);
    const rosterRead = mounted(queries.employeesQuery);
    const tasksRead = mounted(queries.openTasksQuery);
    const authRead = mounted(queries.authQuery);

    return () =>
      queries.bootOfReads({
        authed: authRead().data?.ok ?? null,
        company: companyRead(),
        employees: rosterRead(),
        report: saveRead(),
        tasks: tasksRead(),
      }).kind;
  };

  return { queries, shown, store, windowShows };
};

const freshStore = async (api: FakeMain["api"]) => {
  const page = freshPage(api);
  page.store.initStore();
  await settle();

  return page;
};

const askersOf = (tasks: Task[]) => tasks.map((t) => t.assigneeId).join(" ");

const rosterOf = (employees: Employee[] | undefined) =>
  (employees ?? []).map((e) => `${e.id}:${e.status}`).join(" ");

const restOf = (resting: RestingRunners | undefined) =>
  Object.entries(resting ?? {})
    .map(([runner, until]) => `${runner}:${until}`)
    .toSorted()
    .join(" ");

describe("store", () => {
  afterEach(() => {
    for (const stop of stops.splice(0)) {
      stop();
    }

    mock.restoreAll();
  });

  it("asks main once for the company, the roster and the tasks as the window and the office boot", async () => {
    const { api, asked } = fakeMain([]);
    const { queries, shown, store } = freshPage(api);
    shown(queries.companyQuery);
    store.initStore();
    const read = await queries.read(queries.companyQuery);
    assert.equal(read?.id, "co");
    shown(queries.employeesQuery);
    shown(queries.openTasksQuery);
    await settle();
    await Promise.all([queries.read(queries.employeesQuery), queries.read(queries.openTasksQuery)]);
    assert.equal(asked("company.get"), 1);
    assert.equal(asked("employees.list"), 1);
    assert.equal(asked("tasks.list"), 1);
  });

  it("asks main nothing again as its first stream opens, though the window's reads landed first", async () => {
    const { api, asked, opened } = fakeMain([]);
    const { queries, shown, store } = freshPage(api);
    shown(queries.companyQuery);
    shown(queries.employeesQuery);
    shown(queries.openTasksQuery);
    await Promise.all([
      queries.read(queries.companyQuery),
      queries.read(queries.employeesQuery),
      queries.read(queries.openTasksQuery),
    ]);
    store.initStore();
    await settle();
    assert.equal(opened(), 1);
    assert.equal(asked("company.get"), 1);
    assert.equal(asked("employees.list"), 1);
    assert.equal(asked("tasks.list"), 1);
  });

  it("keeps a run's patch when a read of the roster asked for before it lands after it", async () => {
    const { answer, api, emit, main } = fakeMain(["employees.list"]);
    const { queries, shown, store } = await freshStore(api);
    const roster = shown(queries.employeesQuery);
    await answer("employees.list");
    assert.equal(rosterOf(roster()), "lead:idle");

    const refreshed = store.refresh();
    await settle();
    main.employees = [employee("lead", "working")];
    await emit(started("lead"));
    assert.equal(rosterOf(roster()), "lead:working");
    await answer("employees.list");
    await refreshed;
    assert.equal(rosterOf(roster()), "lead:working");
    await answer("employees.list");
    assert.equal(rosterOf(roster()), "lead:working");
  });

  it("answers a rest heard during the first read of it with the read the rest asked for", async () => {
    const { answer, api, emit, main } = fakeMain(["agents.resting"]);
    main.resting = { codex: 9 };
    const { queries, shown } = await freshStore(api);
    const resting = shown(queries.restingQuery);
    main.resting = { claude: 5, codex: 9 };
    await emit(napping("claude", 5));
    await answer("agents.resting");
    assert.equal(restOf(resting()), "");
    await answer("agents.resting");
    assert.equal(restOf(resting()), "claude:5 codex:9");
  });

  it("keeps a cap the founder saved while a read of the company asked for earlier is in flight", async () => {
    const { answer, api } = fakeMain(["company.get"]);
    const { queries, shown, store } = await freshStore(api);
    const held = shown(queries.companyQuery);
    await answer("company.get");

    const refreshed = store.refresh();
    await settle();
    await store.setMaxAgents(6);
    assert.equal(held()?.maxAgents, 6);
    await answer("company.get");
    await refreshed;
    assert.equal(held()?.maxAgents, 6);
  });

  it("walks a hire in when a run's patch cancelled the read that found them", async () => {
    const { answer, answerAll, api, emit, main } = fakeMain(["employees.list"]);
    const { queries, shown, store } = await freshStore(api);
    const roster = shown(queries.employeesQuery);
    await answer("employees.list");
    const { game, walkedIn } = fakeOffice();
    store.setGame(game);

    main.employees = [employee("lead"), employee("mae")];
    await emit(hired("mae"));
    main.employees = [employee("lead", "working"), employee("mae")];
    await emit(started("lead"));
    assert.equal(rosterOf(roster()), "lead:working");
    await answerAll("employees.list");
    assert.deepEqual(walkedIn(), [employee("mae")]);
    assert.equal(rosterOf(roster()), "lead:working mae:idle");
  });

  it("logs an event it could not apply, and sends it to main's log, never leaving it unhandled", async (t) => {
    const { api, emit, faults, main } = fakeMain([]);
    const { store } = await freshStore(api);
    const fault = new Error("the scene is gone");
    store.setGame({
      events: {
        emit: (message) => {
          if (message === "spawn-employee") {
            throw fault;
          }
        },
        off: () => {},
        on: () => {},
      },
    });
    const logged = t.mock.method(console, "error");

    try {
      main.employees = [employee("lead"), employee("mae")];
      await emit(hired("mae"));
      assert.ok(
        logged.mock.calls.some(
          ({ arguments: [label, detail] }) =>
            label === "Could not apply an activity event" && isDeepStrictEqual(detail, fault),
        ),
      );
      await settle();
      assert.deepEqual(
        faults.map(({ message, where }) => `${where}: ${message}`),
        ["activity: the scene is gone"],
      );
      assert.ok(faults[0]?.stack?.includes("store.test"));
    } finally {
      logged.mock.restore();
    }
  });

  it("reads the room again for each line said, so the team panel shows it whole", async () => {
    const { api, emit, main } = fakeMain([]);
    const { shown } = await freshStore(api);
    const room = shown(orpc.team.messages.queryOptions({ input: { limit: FEED_LINES } }));
    await settle();
    assert.deepEqual(room(), []);
    main.room = [{ createdAt: 1, from: { kind: "founder" }, id: 1, text: "hi" }];
    await emit(said(1, "hi"));
    assert.deepEqual(
      room()?.map((m) => m.text),
      ["hi"],
    );
  });

  it("tells the office who waits on the founder each time an event moves the tasks", async () => {
    const { api, emit, main } = fakeMain([]);
    const { queries } = await freshStore(api);
    const heard: string[] = [];
    stops.push(queries.watch(queries.openTasksQuery, askersOf, (now) => heard.push(now)));
    await settle();
    main.tasks = [asking("lead")];
    await emit(raised("lead"));
    main.tasks = [];
    await emit({ ...stamp, employeeId: "lead", kind: "status", message: "queued" });
    assert.deepEqual(heard, ["", "lead", ""]);
  });

  it("opens the office once a login finishes, though the launch probe found no CLI", async () => {
    const { api, login, main } = fakeMain([]);
    main.authed = false;
    const { queries, shown } = await freshStore(api);
    const auth = shown(queries.authQuery);
    await settle();
    assert.equal(auth()?.ok, false);
    await login({ message: "No signed-in coding CLI yet.", type: "error" });
    assert.equal(auth()?.ok, false);
    main.authed = true;
    await login({ type: "done" });
    assert.equal(auth()?.ok, true);
  });

  it("names a runner a turn found refused while another is still signed in, until a sign-in clears it", async () => {
    const { api, emit, login, main } = fakeMain([]);
    const { queries, shown } = await freshStore(api);
    const auth = shown(queries.authQuery);
    main.signedOut = ["codex"];
    await emit(refused("lead"));
    assert.deepEqual(auth(), { ok: true, signedOut: ["codex"] });
    await login({ type: "done" });
    assert.deepEqual(auth()?.signedOut, ["codex"]);
    main.signedOut = [];
    await login({ type: "done" });
    assert.deepEqual(auth()?.signedOut, []);
  });

  it("refuses a retry while main still cannot read the company, and holds it once one lands", async (t) => {
    const { api, main } = fakeMain([]);
    main.down = true;
    const logged = t.mock.method(console, "error");

    try {
      const { queries, shown, store } = await freshStore(api);
      const held = shown(queries.companyQuery);
      await settle();
      assert.equal(held(), undefined);
      await assert.rejects(store.refresh(), /main went away/u);
      main.down = false;
      await store.refresh();
      assert.equal(held()?.id, "co");
    } finally {
      logged.mock.restore();
    }
  });

  it("boots the office again, once, when main answers after the window could not reach it", async (t) => {
    const { api, main } = fakeMain([]);
    main.down = true;
    const logged = t.mock.method(console, "error");

    try {
      const { store, windowShows } = await freshStore(api);
      const { game, toldOf } = fakeOffice();
      store.setGame(game);
      const shows = windowShows();
      await settle();
      store.bootShown(shows());
      assert.equal(shows(), "unreachable");
      await assert.rejects(store.refresh(), /main went away/u);
      store.bootShown(shows());
      main.down = false;
      const retried = store.refresh();
      store.bootShown(shows());
      assert.equal(shows(), "loading");
      await retried;
      store.bootShown(shows());
      assert.equal(shows(), "office");
      assert.equal(toldOf("company-ready"), 1);
      store.bootShown(shows());
      assert.equal(toldOf("company-ready"), 1);
    } finally {
      logged.mock.restore();
    }
  });

  it("leaves the office alone when the window opens on main's first answers", async () => {
    const { api } = fakeMain([]);
    const { store, windowShows } = await freshStore(api);
    const { game, toldOf } = fakeOffice();
    store.setGame(game);
    const shows = windowShows();
    store.bootShown(shows());
    await settle();
    store.bootShown(shows());
    assert.equal(shows(), "office");
    assert.equal(toldOf("company-ready"), 0);
  });

  it("asks main for everything again once its events come back, since what it sent meanwhile is lost", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const logged = t.mock.method(console, "error");

    try {
      const { api, calls, drop, main, opened } = fakeMain([]);
      const { queries, shown } = await freshStore(api);
      const roster = shown(queries.employeesQuery);
      const auth = shown(queries.authQuery);
      await settle();
      assert.equal(rosterOf(roster()), "lead:idle");
      await drop();
      assert.ok(
        logged.mock.calls.some(
          ({ arguments: [label, detail] }) =>
            label === "Lost main's events" && detail instanceof Error,
        ),
      );
      main.employees = [employee("lead", "working")];
      main.signedOut = ["codex"];
      const before = calls().length;
      t.mock.timers.tick(999);
      await settle();
      assert.equal(opened(), 1);
      t.mock.timers.tick(1);
      await settle();
      await settle();
      assert.equal(opened(), 2);
      const reopened = calls().slice(before);
      assert.equal(reopened[0], "events");
      assert.ok(reopened.includes("employees.list"));
      assert.equal(rosterOf(roster()), "lead:working");
      assert.deepEqual(auth()?.signedOut, ["codex"]);
    } finally {
      logged.mock.restore();
    }
  });

  it("sets the office right by main's roster and tasks once its events come back", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const logged = t.mock.method(console, "error");

    try {
      const { api, drop, main } = fakeMain([]);
      main.employees = [employee("lead"), employee("bob")];
      const { queries, shown, store } = await freshStore(api);
      shown(queries.companyQuery);
      shown(queries.employeesQuery);
      shown(queries.openTasksQuery);
      await settle();
      const resynced: string[] = [];

      const { game } = fakeOffice((message) => {
        if (message === "resynced") {
          const roster = rosterOf(queries.held(queries.employeesQuery));
          resynced.push(`${roster} | ${askersOf(queries.held(queries.openTasksQuery) ?? [])}`);
        }
      });

      store.setGame(game);
      assert.deepEqual(resynced, []);
      await drop();
      main.employees = [employee("lead", "working"), employee("mae")];
      main.tasks = [asking("mae")];
      t.mock.timers.tick(1000);
      await settle();
      await settle();
      assert.deepEqual(resynced, ["lead:working mae:idle | mae"]);
    } finally {
      logged.mock.restore();
    }
  });

  it("asks again how the founder's accounts stand once its stream is back", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const logged = t.mock.method(console, "error");

    try {
      const { api, asked, drop } = fakeMain([]);
      const { queries, shown } = await freshStore(api);
      shown(queries.connectionsQuery);
      shown(queries.emailStatusQuery);
      await settle();
      await drop();
      t.mock.timers.tick(1000);
      await settle();
      await settle();
      assert.deepEqual([asked("connections.status"), asked("email.status")], [2, 2]);
    } finally {
      logged.mock.restore();
    }
  });

  it("sets the office right only once the events its stream brought meanwhile are applied", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const logged = t.mock.method(console, "error");

    try {
      const { answerAll, api, drop, emit, main } = fakeMain(["employees.list"]);
      const { queries, shown, store } = await freshStore(api);
      shown(queries.companyQuery);
      shown(queries.employeesQuery);
      shown(queries.openTasksQuery);
      await answerAll("employees.list");
      const told: string[] = [];

      const { game } = fakeOffice((message) => {
        if (message === "spawn-employee" || message === "resynced") {
          told.push(`${message} ${rosterOf(queries.held(queries.employeesQuery))}`);
        }
      });

      store.setGame(game);
      await drop();
      main.employees = [employee("lead"), employee("mae")];
      t.mock.timers.tick(1000);
      await settle();
      await emit(hired("mae"));
      await answerAll("employees.list");
      await settle();
      assert.deepEqual(told, ["spawn-employee lead:idle mae:idle", "resynced lead:idle mae:idle"]);
    } finally {
      logged.mock.restore();
    }
  });
});
