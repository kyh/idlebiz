import {
  CancelledError,
  QueryCache,
  QueryClient,
  QueryObserver,
  skipToken,
  useQuery,
} from "@tanstack/react-query";
import type { DataTag, QueryExecuteOptions, QueryKey } from "@tanstack/react-query";
import { taskIn } from "@repo/domain/domain";
import type {
  Company,
  Employee,
  LoadReport,
  RestingRunners,
  Task,
  TeamMessage,
} from "@repo/domain/domain";
import type { RunnerId } from "@repo/domain/runners";
import { errorMessage } from "@repo/domain/errors";
import type { StripeKeyStatus } from "@repo/domain/integrations";
import { orpc } from "#/renderer/api.ts";
import { FEED_LINES } from "#/renderer/state/activity-reducer.ts";
import { bootOf } from "#/renderer/state/boot.ts";

/** A cache with the window's defaults: an answer stays until main says it moved. */
export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: Number.POSITIVE_INFINITY,
        networkMode: "always",
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
    queryCache: new QueryCache({
      onError: (error, query) => {
        console.error("Could not read", query.queryKey[0], error);
      },
    }),
  });

export const companyQuery = orpc.company.get.queryOptions();
const saveReportQuery = orpc.save.report.queryOptions();

/** Whether a coding CLI is signed in, by main's probe. */
export const authQuery = orpc.agents.hasAuth.queryOptions();
export const restingQuery = orpc.agents.resting.queryOptions();
export const employeesQuery = orpc.employees.list.queryOptions();

/** Every ask awaiting the founder and every dead letter: the inbox's, the HUD's and the office's. */
export const openTasksQuery = orpc.tasks.list.queryOptions({
  input: { status: ["blocked", "dead"] },
});

const productsQuery = orpc.products.list.queryOptions();
const betsQuery = orpc.bets.list.queryOptions();
const roomQuery = orpc.team.messages.queryOptions({ input: { limit: FEED_LINES } });
export const stripeKeyQuery = orpc.stripe.keyStatus.queryOptions();
export const printfulTokenQuery = orpc.printful.tokenStatus.queryOptions();
export const emailStatusQuery = orpc.email.status.queryOptions();
export const whopKeyQuery = orpc.whop.keyStatus.queryOptions();

/** The founder's accounts and how connecting one goes, which main's `connections` event moves. */
export const connectionsQuery = orpc.connections.status.queryOptions();

/** IdleBiz's own update status, which main's `update` event moves (Settings' Updates row). */
export const updateQuery = orpc.app.update.queryOptions();

type Keyed<T, E> = QueryExecuteOptions<T, E, T, T, DataTag<QueryKey, T, E>>;

/** The cache's answers outside React, over one client. */
export interface Answers {
  /** The answer the cache holds, or undefined before one lands. */
  held: <T, E>(options: Keyed<T, E>) => T | undefined;
  /**
   * An event's change to a held answer, outranking any read in flight as `setAnswer` does. With
   * nothing held there is nothing to change: the refetch the event asks for answers.
   */
  patchAnswer: <T>(queryKey: DataTag<QueryKey, T, unknown>, patch: (held: T) => T) => Promise<void>;
  queryClient: QueryClient;
  /** Main's answer: the cache's while it is fresh, else the read in flight, else a new one. */
  read: <T, E>(options: Keyed<T, E>) => Promise<T>;
  /**
   * Main's own answer to a change, held at once: newer than any read of it still in flight, which
   * is cancelled rather than let land over it.
   */
  setAnswer: <T>(queryKey: DataTag<QueryKey, T, unknown>, answer: T) => Promise<void>;
  /** Asks main ahead of whoever will want the answer; a failure is theirs to see when they read it. */
  warm: <T, E>(options: Keyed<T, E>) => Promise<void>;
  /** Hears `select` of an answer now and each time it moves, until the returned function is called. */
  watch: <T, E, S>(
    options: Keyed<T, E>,
    select: (answer: T) => S,
    heard: (selected: S) => void,
  ) => () => void;
}

/** The cache's answers outside React, read and written over `queryClient`. */
export const answersOf = (queryClient: QueryClient): Answers => {
  const held = <T, E>(options: Keyed<T, E>) => queryClient.getQueryData(options.queryKey);

  const read: <T, E>(options: Keyed<T, E>) => Promise<T> = async (options) => {
    try {
      return await queryClient.query(options);
    } catch (error) {
      if (error instanceof CancelledError) {
        return await read(options);
      }

      throw error;
    }
  };

  const warm = async <T, E>(options: Keyed<T, E>) => {
    await read(options).catch(() => null);
  };

  const watch = <T, E, S>(
    options: Keyed<T, E>,
    select: (answer: T) => S,
    heard: (selected: S) => void,
  ) => {
    const observer = new QueryObserver(queryClient, {
      ...options,
      notifyOnChangeProps: ["data"],
      select,
    });

    const hearData = ({ data }: { data: S | undefined }) => {
      if (data !== undefined) {
        heard(data);
      }
    };

    const stop = observer.subscribe(hearData);
    hearData(observer.getCurrentResult());

    return stop;
  };

  const setAnswer = async <T>(queryKey: DataTag<QueryKey, T, unknown>, answer: T) => {
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, answer);
  };

  const patchAnswer = async <T>(queryKey: DataTag<QueryKey, T, unknown>, patch: (held: T) => T) => {
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, (current) =>
      current === undefined ? undefined : patch(current),
    );
  };

  return { held, patchAnswer, queryClient, read, setAnswer, warm, watch };
};

/** The window's one cache, which its React tree and the office scene share. */
export const queryClient = createQueryClient();

/** The window's own cache, read and written outside React. */
export const answers = answersOf(queryClient);

export const { held, read, setAnswer, watch } = answers;

const NOTHING: never[] = [];
const NO_REST: RestingRunners = {};
const UNSET: StripeKeyStatus = { state: "unset" };

export const useCompany = () => useQuery(companyQuery).data ?? null;

const useHasCompany = () => useCompany() !== null;

export const useEmployees = () => {
  const enabled = useHasCompany();

  return useQuery({ ...employeesQuery, enabled }).data ?? NOTHING;
};

const useOpenTasks = <T>(select: (tasks: Task[]) => T[]) => {
  const enabled = useHasCompany();

  return useQuery({ ...openTasksQuery, enabled, select }).data ?? NOTHING;
};

const blockedOf = (tasks: Task[]) => tasks.filter(taskIn("blocked"));
const deadOf = (tasks: Task[]) => tasks.filter(taskIn("dead"));

/** Awaiting the founder's answer. */
export const usePendingAsks = () => useOpenTasks(blockedOf);

/** Dead-lettered, needing a retry. */
export const useStuckTasks = () => useOpenTasks(deadOf);

/** Everything the company builds, oldest first. */
export const useProducts = () => {
  const enabled = useHasCompany();

  return useQuery({ ...productsQuery, enabled }).data ?? NOTHING;
};

/** Where a product really is: its entry and latest deploy. */
export const useProductStatus = (productId: string | undefined) =>
  useQuery(
    orpc.products.status.queryOptions({
      input: productId === undefined ? skipToken : { productId },
    }),
  ).data;

/** Every bet the company has made, oldest first. */
export const useBets = () => {
  const enabled = useHasCompany();

  return useQuery({ ...betsQuery, enabled }).data ?? NOTHING;
};

interface Room {
  messages: TeamMessage[];
  failure: string | null;
}

/** The room as main keeps it, its newest lines last. */
export const useRoom = (): Room => {
  const enabled = useHasCompany();
  const { data, error } = useQuery({ ...roomQuery, enabled });

  return {
    failure: data === undefined && error !== null ? errorMessage(error) : null,
    messages: data ?? NOTHING,
  };
};

export const useResting = () => useQuery(restingQuery).data ?? NO_REST;

interface SignIn {
  authed: boolean | null;
  signedOut: RunnerId[];
}

export const useAuth = () => {
  const { data, isError } = useQuery(authQuery);

  const signIn: SignIn = data
    ? { authed: data.ok, signedOut: data.signedOut }
    : { authed: isError ? false : null, signedOut: NOTHING };

  return signIn;
};

/** The key the team charges with and revenue is read with; unset until main answers. */
export const useStripeKey = () => useQuery(stripeKeyQuery).data ?? UNSET;

/** Packages boot could not read. A skipped company blocks the office (see Boot). */
export const useSaveIssues = () => useQuery(saveReportQuery).data?.skipped ?? NOTHING;

/** What the window waits on to open: the save, the company and, with one, its team and their work. */
export const BOOT_QUERIES = [saveReportQuery, companyQuery, employeesQuery, openTasksQuery];

/** A read the window waits on, as it stands: main's answer once one lands, else why it failed. */
interface Asked<T> {
  data: T | undefined;
  error: Error | null;
}

/** What the window shows, from where the reads it waits on stand: `useBoot`'s, outside React. */
export const bootOfReads = ({
  authed,
  company,
  employees,
  report,
  tasks,
}: {
  /** Null until main's CLI probe answers. */
  authed: boolean | null;
  report: Asked<LoadReport>;
  company: Asked<Company | null>;
  employees: Asked<Employee[]>;
  tasks: Asked<Task[]>;
}) => {
  const hasCompany = company.data !== undefined && company.data !== null;

  const awaited: Asked<unknown>[] = hasCompany
    ? [report, company, employees, tasks]
    : [report, company];

  const failed = awaited.find(({ data, error }) => data === undefined && error !== null);

  return bootOf({
    authed,
    bootFailure: failed?.error ? errorMessage(failed.error) : null,
    booted: awaited.every(({ data }) => data !== undefined),
    hasCompany,
    saveIssues: report.data?.skipped ?? NOTHING,
  });
};

/** What the window shows, re-rendered only when one of its inputs moves. */
export const useBoot = () => {
  const report = useQuery(saveReportQuery);
  const company = useQuery(companyQuery);
  const hasCompany = company.data !== undefined && company.data !== null;
  const employees = useQuery({ ...employeesQuery, enabled: hasCompany });
  const tasks = useQuery({ ...openTasksQuery, enabled: hasCompany });
  const { authed } = useAuth();

  return bootOfReads({ authed, company, employees, report, tasks });
};
