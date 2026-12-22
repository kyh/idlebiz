import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, orpc } from "#/renderer/api.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { setAnswer, updateQuery, useCompany, useSaveIssues } from "#/renderer/state/queries.ts";
import { setMaxAgents, setStandingSignOff } from "#/renderer/state/store.ts";
import { Failure } from "#/renderer/ui/failure.tsx";
import { Modal } from "#/renderer/ui/modal.tsx";
import { Picker } from "#/renderer/ui/picker.tsx";
import type { PickerOption } from "#/renderer/ui/picker.tsx";
import { SaveIssues } from "#/renderer/ui/save-issues.tsx";
import { MAX_AGENTS, MaxAgentsSchema } from "@repo/domain/domain";
import type { Company, LaunchAtLogin, UpdateStatus } from "@repo/domain/domain";
import { HOLD_RULE_IDS, describeRule } from "@repo/domain/hold-rules";
import type { HoldRuleId } from "@repo/domain/hold-rules";
import { errorMessage, unreachable } from "@repo/domain/errors";

const LOGIN_CHOICES: readonly PickerOption<"off" | "on">[] = [
  { label: "Off", value: "off" },
  { label: "On", value: "on" },
];

const LOGIN_PRESSED: Record<Exclude<LaunchAtLogin, "unavailable">, "off" | "on" | null> = {
  "not-found": null,
  off: "off",
  on: "on",
  "requires-approval": null,
};

const LOGIN_LINES: Record<LaunchAtLogin, string> = {
  "not-found":
    "macOS could not register IdleBiz. Add it under System Settings → General → Login Items.",
  off: "IdleBiz opens only when you open it.",
  on: "IdleBiz starts in the menu bar when you log in, and the office picks up where it left off.",
  "requires-approval":
    "IdleBiz is switched off under System Settings → General → Login Items. Only you can switch it back on there.",
  unavailable: "Only the installed app can open at login.",
};

const SIGN_OFF_CHOICES: readonly PickerOption<"ask" | "auto">[] = [
  { label: "Ask me", value: "ask" },
  { label: "Approve", value: "auto" },
];

const SIGN_OFF_NAMES = {
  deploy: "Deploys",
  email: "Email",
  payments: "Payments",
} satisfies Record<HoldRuleId, string>;

const SIGN_OFF_WARNINGS = {
  email:
    "A run that reads a page or an email telling it what to write can mail anyone as your company. Resend can close an account that sends spam.",
  deploy:
    "A run that reads a page or an email telling it what to ship can put it live under your Vercel account.",
  payments:
    "A run that reads a page or an email telling it what to sell can put it up for sale on your Stripe or Whop account. Either can close an account over a sale it forbids.",
} satisfies Record<HoldRuleId, string>;

const StandingSignOff = ({ company, rule }: { company: Company; rule: HoldRuleId }) => {
  const setting = useSubmission(async (on: boolean) => {
    await setStandingSignOff(rule, on);
  });

  const on = company.standingSignOffs.includes(rule);

  return (
    <div className="mt-3">
      <div className="text-xs text-fg">
        {SIGN_OFF_NAMES[rule]}: {describeRule(rule)}
      </div>
      <Picker
        options={SIGN_OFF_CHOICES}
        value={on ? "auto" : "ask"}
        onChange={(choice) => setting.submit(choice === "auto")}
        disabled={setting.submission.kind === "sending"}
        label={`${SIGN_OFF_NAMES[rule]} sign-off`}
        className="mt-2 grid grid-cols-2 gap-2"
      />
      {on ? (
        <div role="note" className="px-hint px-hint-danger mt-2">
          {SIGN_OFF_WARNINGS[rule]}
        </div>
      ) : null}
      <Failure submission={setting.submission} doing="change the sign-off" />
    </div>
  );
};

export const StandingSignOffs = ({ company }: { company: Company }) => (
  <div className="px-inset p-3 text-sm text-fg">
    <div className="px-label text-fg-dim">Sign-offs</div>
    <div className="mt-1 text-xs text-fg-dim">
      What your team holds for you. Approve signs off on each one in advance, so the office keeps
      going while you are away; every one approved so is posted in #team.
    </div>
    {HOLD_RULE_IDS.map((rule) => (
      <StandingSignOff key={rule} company={company} rule={rule} />
    ))}
  </div>
);

const launchAtLogin = orpc.app.launchAtLogin.queryOptions({ staleTime: 0 });

const LaunchAtLoginSetting = () => {
  const { data: state, error } = useQuery(launchAtLogin);

  const setting = useSubmission(async (on: boolean) => {
    await setAnswer(launchAtLogin.queryKey, await api.app.setLaunchAtLogin({ on }));
  });

  return (
    <div className="px-inset p-3 text-sm text-fg">
      <div className="px-label text-fg-dim">Open at login</div>
      {state === undefined && error !== null ? (
        <div role="alert" className="mt-1 text-xs text-danger">
          Could not read the login item: {errorMessage(error)}
        </div>
      ) : null}
      {state === undefined ? null : (
        <>
          <div className="mt-1 text-xs text-fg-dim">{LOGIN_LINES[state]}</div>
          {state === "unavailable" ? null : (
            <Picker
              options={LOGIN_CHOICES}
              value={LOGIN_PRESSED[state]}
              onChange={(choice) => setting.submit(choice === "on")}
              disabled={setting.submission.kind === "sending"}
              label="Open at login"
              className="mt-2 grid grid-cols-2 gap-2"
            />
          )}
        </>
      )}
      <Failure submission={setting.submission} doing="change the login item" />
    </div>
  );
};

const updateLine = (status: UpdateStatus) => {
  switch (status.kind) {
    case "off": {
      return status.why;
    }

    case "checking": {
      return "Checking for a newer IdleBiz…";
    }

    case "current": {
      return "IdleBiz is up to date. It checks again every six hours.";
    }

    case "available": {
      return `IdleBiz ${status.version} is ready. Updating stops the office's runs, installs it and opens IdleBiz again.`;
    }

    case "installing": {
      return `Downloading IdleBiz ${status.version}. IdleBiz opens again on it shortly.`;
    }

    case "failed": {
      return `Couldn't check for updates: ${status.reason}`;
    }

    default: {
      return unreachable(status);
    }
  }
};

const UpdateSetting = () => {
  const { data: status, error } = useQuery(updateQuery);

  const installing = useSubmission(async () => {
    await api.app.installUpdate();
  });

  const pressed = installing.submission.kind === "sending" || installing.submission.kind === "sent";

  return (
    <div className="px-inset p-3 text-sm text-fg">
      <div className="px-label text-fg-dim">Updates</div>
      {status === undefined && error !== null ? (
        <div role="alert" className="mt-1 text-xs text-danger">
          Could not read the update status: {errorMessage(error)}
        </div>
      ) : null}
      {status === undefined ? null : (
        <>
          <div className="mt-1 text-xs text-fg-dim">
            {pressed && status.kind === "available"
              ? updateLine({ kind: "installing", version: status.version })
              : updateLine(status)}
          </div>
          {status.kind === "available" && !pressed ? (
            <button type="button" onClick={() => installing.submit()} className="px-btn mt-2">
              Update and relaunch
            </button>
          ) : null}
        </>
      )}
      <Failure submission={installing.submission} doing="update IdleBiz" />
    </div>
  );
};

export const Settings = ({ onClose, onSetup }: { onClose: () => void; onSetup: () => void }) => {
  const company = useCompany();
  const saveIssues = useSaveIssues();
  const [confirm, setConfirm] = useState("");
  const [cap, setCap] = useState<string | null>(null);

  const savingCap = useSubmission(async (n: number) => {
    await setMaxAgents(n);
    setCap(null);
  });

  const resetting = useSubmission(() => api.save.reset());

  if (!company) {
    return null;
  }

  const armed = confirm.trim() === company.name;
  const capValue = cap ?? String(company.maxAgents);
  const parsedCap = MaxAgentsSchema.safeParse(Number(capValue));
  const newCap = parsedCap.success && parsedCap.data !== company.maxAgents ? parsedCap.data : null;

  const demolishing =
    resetting.submission.kind === "sending" || resetting.submission.kind === "sent";

  return (
    <Modal title="Settings" onClose={onClose}>
      <div className="space-y-4">
        <div className="px-inset p-3 text-sm text-fg">
          <div className="px-label text-fg-dim">Company</div>
          <div className="mt-1">{company.name}</div>
          {company.mission === null ? null : (
            <div className="text-xs text-fg-dim">{company.mission}</div>
          )}
          <div className="mt-1 truncate text-xs text-fg-dim select-text">
            {company.workspaceDir}
          </div>
        </div>

        {saveIssues.length > 0 ? (
          <div className="px-inset p-3 text-sm text-fg">
            <div className="px-label text-danger">Skipped at boot</div>
            <div className="mt-1 text-xs text-fg-dim">
              Boot could not use these and went on without them. Fix them and relaunch.
            </div>
            <div className="mt-2">
              <SaveIssues issues={saveIssues} />
            </div>
          </div>
        ) : null}

        <div className="px-inset p-3 text-sm text-fg">
          <div className="px-label text-fg-dim">Team size cap</div>
          <div className="mt-1 text-xs text-fg-dim">
            The team lead hires and releases on their own — this is the hard ceiling, up to{" "}
            {MAX_AGENTS}.
          </div>
          <div className="mt-2 flex gap-2">
            <input
              aria-label="Team size cap"
              value={capValue}
              onChange={(e) => setCap(e.target.value)}
              inputMode="numeric"
              className="px-field w-20"
            />
            <button
              type="button"
              onClick={() => {
                if (newCap !== null) {
                  savingCap.submit(newCap);
                }
              }}
              disabled={newCap === null || savingCap.submission.kind === "sending"}
              className="px-btn"
            >
              Save
            </button>
          </div>
          <Failure submission={savingCap.submission} doing="save the cap" />
        </div>

        <div className="px-inset flex items-center justify-between gap-2 p-3 text-sm text-fg">
          <span>Connect what the company needs to run without you.</span>
          <button type="button" onClick={onSetup} className="px-btn">
            Setup
          </button>
        </div>

        <StandingSignOffs company={company} />

        <LaunchAtLoginSetting />

        <UpdateSetting />

        <div className="px-inset p-3 text-sm text-fg">
          <div className="px-label text-fg-dim">Controls</div>
          <div className="mt-1 text-xs text-fg-dim">
            WASD / arrows to move · walk up to someone and press E
          </div>
          <div className="mt-1 text-xs text-fg-dim">
            Closing this window keeps the office running — the 💼 in the menu bar shows status and
            is where you quit.
          </div>
        </div>

        <div className="px-inset px-inset-danger p-3">
          <div className="px-label text-danger">Danger zone</div>
          <div className="mt-1 text-sm leading-snug text-fg">
            Reset demolishes the office: every employee, task, and workspace file your team created,
            plus stored secrets and connections. Its live payment links are switched off at Stripe
            and Whop first, and its subscriptions stop at the end of the period each buyer paid for;
            any they would not stop, and paid prints not yet at Printful, are listed for you to
            handle by hand. The game restarts from scratch. There is no undo.
          </div>
          {demolishing ? (
            <div className="px-live-dot mt-3 text-sm text-danger">Demolishing the office…</div>
          ) : (
            <>
              <div className="mt-3 flex gap-2">
                <input
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder={`Type "${company.name}" to confirm`}
                  className="px-field min-w-0 flex-1"
                />
                <button
                  type="button"
                  onClick={() => resetting.submit()}
                  disabled={!armed}
                  className={armed ? "px-btn px-btn-danger" : "px-btn"}
                >
                  Reset everything
                </button>
              </div>
              <Failure submission={resetting.submission} doing="reset" />
            </>
          )}
        </div>
      </div>
    </Modal>
  );
};
