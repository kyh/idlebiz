import { useEffect, useEffectEvent, useReducer } from "react";
import { preload } from "react-dom";
import { cn } from "cn";
import { useAuthFlow } from "#/renderer/hooks/use-auth-flow.ts";
import type { Auth } from "#/renderer/hooks/use-auth-flow.ts";
import { useKeyedState } from "#/renderer/hooks/use-keyed-state.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { useTypewriter } from "#/renderer/hooks/use-typewriter.ts";
import { api } from "#/renderer/api.ts";
import { sheetUrl } from "#/renderer/character-art.ts";
import { companyFounded } from "#/renderer/state/store.ts";
import { AuthStep } from "#/renderer/ui/auth-step.tsx";
import { EmployeeTag } from "#/renderer/ui/employee-tag.tsx";
import { useModal } from "#/renderer/ui/modal.tsx";
import {
  BACK_STEP,
  LOOKS,
  START,
  capOf,
  castingAsk,
  failureOf,
  foundingAsk,
  nextFounding,
  sceneOf,
  seedOf,
} from "#/renderer/ui/onboarding-flow.ts";
import type { Draft, Flow, Step } from "#/renderer/ui/onboarding-flow.ts";
import {
  BIZ_ITEMS,
  CAP_ITEMS,
  CAST_ITEMS,
  FAILED_ITEMS,
  FOUNDING_STEPS,
  LOOK_ITEMS,
  OPEN_FAILED_ITEMS,
  STEP_LABELS,
  completedSteps,
  hintFor,
  scriptFor,
} from "#/renderer/ui/onboarding-script.ts";
import {
  BudgetMeter,
  Backdrop,
  FounderSprite,
  Narrator,
  OfficeBackdrop,
  TeamParade,
} from "#/renderer/ui/onboarding-stage.tsx";
import { ChoiceMenu } from "#/renderer/ui/choice-menu.tsx";
import type { Menu } from "#/renderer/ui/choice-menu.tsx";
import { ConfirmLink } from "#/renderer/ui/confirm-link.tsx";
import { TypeCursor } from "#/renderer/ui/type-cursor.tsx";
import { BUSINESS_TYPES, businessTypeById, missionFromPitch } from "@repo/domain/domain";
import { errorMessage, unreachable } from "@repo/domain/errors";
import type { HireProposal } from "@repo/domain/hire";

const useScript = (key: string, pages: readonly string[]) => {
  const [page, setPage] = useKeyedState(key, 0);
  const last = page >= pages.length - 1;
  const writer = useTypewriter(pages[page] ?? "");
  const promptOpen = last && writer.done;

  const advance = () => {
    if (!writer.done) {
      writer.skip();

      return false;
    }

    if (last) {
      return true;
    }

    setPage(page + 1);

    return false;
  };

  const skip = () => setPage(pages.length - 1);

  return { advance, done: writer.done, last, promptOpen, shown: writer.shown, skip };
};

const TitleScreen = ({ onStart }: { onStart: () => void }) => (
  <div className="ob-title-screen">
    <div className="ob-title-art">
      <img className="ob-title-props" src="/onboarding/founding-props.webp" alt="" />
      <img className="ob-title-logo" src="/onboarding/idlebiz-wordmark.webp" alt="IdleBiz" />
    </div>
    <p className="ob-tagline">A little office. A big idea. Your company.</p>
    <button type="button" className="px-btn ob-start" onClick={onStart}>
      Start your company
    </button>
    <span className="ob-start-hint">or press Enter ↵</span>
  </div>
);

const Textbox = ({
  shown,
  done,
  last,
  onAdvance,
  hint,
  problem,
  children,
}: {
  shown: string;
  done: boolean;
  last: boolean;
  onAdvance: () => void;
  hint: string | null;
  problem: string | null;
  children: React.ReactNode;
}) => (
  <div className="ob-box">
    <EmployeeTag name="Chad Runwayson" title="Your first investor" />
    <button type="button" className="ob-box-text" onClick={onAdvance}>
      {shown}
      <TypeCursor done={done} more={!last} />
    </button>
    {children}
    {problem ? <div className="px-hint px-hint-danger">{problem}</div> : null}
    {hint && !problem ? <div className="px-hint">{hint}</div> : null}
  </div>
);

type Prompt =
  | { kind: "text"; value: string; placeholder: string; onChange: (v: string) => void }
  | { kind: "long"; value: string; placeholder: string; onChange: (v: string) => void }
  | { kind: "auth" };

const PromptField = ({
  prompt,
  auth,
  onLogin,
}: {
  prompt: Prompt;
  auth: Auth;
  onLogin: () => void;
}) => {
  switch (prompt.kind) {
    case "auth": {
      return (
        <AuthStep
          auth={auth}
          onLogin={onLogin}
          aside={
            <ConfirmLink
              label="↺ start over"
              confirmLabel="delete saves"
              title="Delete the save and restart"
              onConfirm={() => api.save.reset()}
            />
          }
        />
      );
    }

    case "text": {
      return (
        <input
          value={prompt.value}
          onChange={(e) => prompt.onChange(e.target.value)}
          placeholder={prompt.placeholder}
          className="px-field ob-field"
          autoFocus
        />
      );
    }

    case "long": {
      return (
        <textarea
          value={prompt.value}
          onChange={(e) => prompt.onChange(e.target.value)}
          rows={2}
          placeholder={prompt.placeholder}
          className="px-field ob-field resize-none"
          autoFocus
        />
      );
    }

    default: {
      return unreachable(prompt);
    }
  }
};

const OnboardingActions = ({
  step,
  last,
  promptOpen,
  prompt,
  auth,
  menu,
  onLogin,
  onSkip,
  onBack,
}: {
  step: Step;
  last: boolean;
  promptOpen: boolean;
  prompt: Prompt | null;
  auth: Auth;
  menu: Menu | null;
  onLogin: () => void;
  onSkip: () => void;
  onBack: () => void;
}) => (
  <div className="ob-actions">
    {promptOpen && prompt?.kind === "auth" ? (
      <div className="ob-auth">
        <PromptField prompt={prompt} auth={auth} onLogin={onLogin} />
      </div>
    ) : null}
    {menu ? <ChoiceMenu menu={menu} className="ob-menu" /> : null}
    {last ? null : (
      <button type="button" onClick={onSkip} className="px-link" title="Tab">
        skip ▸
      </button>
    )}
    {promptOpen && BACK_STEP[step] !== null ? (
      <button type="button" onClick={onBack} className="px-link" title="Esc">
        ← back
      </button>
    ) : null}
  </div>
);

const promptFor = (
  step: Step,
  draft: Draft,
  edit: (edit: Partial<Draft>) => void,
): Prompt | null => {
  switch (step) {
    case "auth": {
      return { kind: "auth" };
    }

    case "founder": {
      return {
        kind: "text",
        onChange: (founderName) => edit({ founderName }),
        placeholder: "Ada",
        value: draft.founderName,
      };
    }

    case "company": {
      return {
        kind: "text",
        onChange: (companyName) => edit({ companyName }),
        placeholder: "Acme AI",
        value: draft.companyName,
      };
    }

    case "pitch": {
      return {
        kind: "long",
        onChange: (pitch) => edit({ pitch }),
        placeholder: businessTypeById(draft.biz ?? "custom").pitchPlaceholder,
        value: draft.pitch,
      };
    }

    case "background": {
      return {
        kind: "long",
        onChange: (background) => edit({ background }),
        placeholder: "I run a woodworking Discord (2k people), post on X, did payroll for 10 years",
        value: draft.background,
      };
    }

    case "title":
    case "intro":
    case "look":
    case "biztype":
    case "team":
    case "budget":
    case "finalize": {
      return null;
    }

    default: {
      return unreachable(step);
    }
  }
};

const LookArrow = ({ side, onClick }: { side: "l" | "r"; onClick: () => void }) => (
  <button
    type="button"
    className={cn("ob-arrow", side === "l" ? "ob-arrow-l" : "ob-arrow-r")}
    tabIndex={-1}
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    aria-label={side === "l" ? "previous look" : "next look"}
  >
    {side === "l" ? "◀" : "▶"}
  </button>
);

const Encounter = ({
  flow,
  seed,
  looks,
  capUsd,
  founderName,
  companyName,
  onPrevLook,
  onNextLook,
}: {
  flow: Flow;
  seed: string;
  looks: number;
  capUsd: number | null;
  founderName: string;
  companyName: string;
  onPrevLook: () => void;
  onNextLook: () => void;
}) => {
  const { step } = flow;
  const pickingLook = step === "look";
  const team = step === "team" ? flow.team : null;
  const showingPanel = team?.kind === "cast" || step === "budget";

  return (
    <div className="ob-stage" data-look={pickingLook}>
      <OfficeBackdrop />
      <div className="ob-status ob-status-guide px-plate">
        <strong>Chad Runwayson</strong>
        <span>Your first investor</span>
      </div>
      {pickingLook ? (
        <>
          {looks > 1 ? <LookArrow side="l" onClick={onPrevLook} /> : null}
          <FounderSprite seed={seed} facing="front" />
          {looks > 1 ? <LookArrow side="r" onClick={onNextLook} /> : null}
        </>
      ) : (
        <>
          <Narrator thinking={team?.kind === "casting"} />
          {showingPanel ? null : <FounderSprite seed={seed} facing="back" />}
        </>
      )}
      {showingPanel ? (
        <div className="ob-panel">
          {team?.kind === "cast" ? <TeamParade hires={team.hires} /> : null}
          {step === "budget" ? <BudgetMeter capUsd={capUsd} /> : null}
        </div>
      ) : null}
      <div className="ob-status ob-status-founder px-plate">
        <div className="ob-status-row">
          <strong>{companyName || founderName || "New founder"}</strong>
          <div className="ob-progress">
            <span className="sr-only">{`${completedSteps(step)} of ${FOUNDING_STEPS.length} founding steps complete`}</span>
            {FOUNDING_STEPS.map((item, index) => (
              <span key={item} data-lit={index < completedSteps(step)} aria-hidden />
            ))}
          </div>
        </div>
        <span>{STEP_LABELS[step]}</span>
      </div>
    </div>
  );
};

/** The founding, from the title card to the office; `onFounded` hears once the company exists. */
export const Onboarding = ({ onFounded }: { onFounded: () => void }) => {
  const [{ flow, draft }, dispatch] = useReducer(nextFounding, START);
  const { step } = flow;
  const { founderName, companyName, look } = draft;
  const opening = useSubmission(companyFounded);
  const scene = sceneOf(flow);
  const [cursor, setCursor] = useKeyedState(scene, 0);

  const capUsd = capOf(draft);
  const edit = (change: Partial<Draft>) => dispatch({ edit: change, kind: "edited" });

  useModal();

  for (const seed of LOOKS) {
    preload(sheetUrl(seed), { as: "image" });
  }

  const { auth, login } = useAuthFlow(() =>
    window.setTimeout(() => dispatch({ kind: "signed-in" }), 700),
  );

  const pitched = missionFromPitch(draft.pitch) !== null;
  const script = useScript(scene, scriptFor(flow, founderName, companyName, pitched));

  const cast = useEffectEvent(async () => {
    try {
      const hires = await api.onboarding.hires(castingAsk(draft));

      dispatch({ hires, kind: "cast" });
    } catch (error) {
      dispatch({ kind: "cast-failed", message: errorMessage(error) });
    }
  });

  const casting = step === "team" && flow.team.kind === "casting";
  useEffect(() => {
    if (casting) {
      void cast();
    }
  }, [casting]);

  const found = useEffectEvent(async (hires: HireProposal[]) => {
    try {
      await api.onboarding.found(foundingAsk(draft, hires));
    } catch (error) {
      dispatch({ kind: "found-failed", message: errorMessage(error) });

      return;
    }

    onFounded();
    opening.submit();
  });

  const founding = step === "finalize" ? flow.hires : null;
  useEffect(() => {
    if (founding) {
      void found(founding);
    }
  }, [founding]);

  const forward = () => dispatch({ auth: auth.phase, kind: "next" });
  const back = () => dispatch({ kind: "back" });

  const looks = LOOKS.length;
  const nextLook = () => dispatch({ by: 1, kind: "looked" });
  const prevLook = () => dispatch({ by: -1, kind: "looked" });

  const menuFor = (): Menu | null => {
    switch (flow.step) {
      case "look": {
        return {
          cursor,
          items: LOOK_ITEMS,
          pick: (i) => (i === 0 ? forward() : nextLook()),
          setCursor,
        };
      }

      case "biztype": {
        return {
          cursor,
          items: BIZ_ITEMS,
          pick: (i) => {
            const b = BUSINESS_TYPES[i];

            if (b) {
              edit({ biz: b.id });
              forward();
            }
          },
          setCursor,
        };
      }

      case "team": {
        if (flow.team.kind === "cast") {
          return {
            cursor,
            items: CAST_ITEMS,
            pick: (i) => (i === 0 ? forward() : dispatch({ kind: "recast" })),
            setCursor,
          };
        }

        if (flow.team.kind === "failed") {
          return {
            cursor,
            items: FAILED_ITEMS,
            pick: (i) => dispatch({ kind: i === 0 ? "recast" : "rewrite" }),
            setCursor,
          };
        }

        return null;
      }

      case "budget": {
        return {
          cursor: draft.capIndex,
          items: CAP_ITEMS,
          pick: (capIndex) => {
            edit({ capIndex });
            forward();
          },
          setCursor: (capIndex) => edit({ capIndex }),
        };
      }

      case "finalize": {
        if (opening.submission.kind !== "failed") {
          return null;
        }

        return {
          cursor,
          items: OPEN_FAILED_ITEMS,
          pick: () => opening.submit(),
          setCursor,
        };
      }

      case "title":
      case "intro":
      case "auth":
      case "founder":
      case "company":
      case "pitch":
      case "background": {
        return null;
      }

      default: {
        return unreachable(flow);
      }
    }
  };

  const menu = script.promptOpen ? menuFor() : null;

  const confirm = () => {
    if (menu) {
      menu.pick(menu.cursor);

      return;
    }

    if (step === "auth") {
      if (auth.phase === "signed-out" || auth.phase === "login-failed") {
        login();
      }

      return;
    }

    forward();
  };

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.isComposing) {
      return;
    }

    if (e.key === "Escape") {
      back();

      return;
    }

    if (step === "title") {
      if (e.key === "Enter") {
        forward();
      }

      return;
    }

    if (e.key === "Tab" && !script.last) {
      e.preventDefault();
      script.skip();

      return;
    }

    if (step === "look") {
      if (e.key === "ArrowRight") {
        nextLook();
      } else if (e.key === "ArrowLeft") {
        prevLook();
      }
    }

    const newline = document.activeElement?.tagName === "TEXTAREA" && e.shiftKey;

    if (e.key !== "Enter" || newline) {
      return;
    }

    if (e.target instanceof HTMLButtonElement && !e.target.classList.contains("ob-box-text")) {
      return;
    }

    e.preventDefault();

    if (script.advance()) {
      confirm();
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const problem =
    failureOf(flow) ?? (opening.submission.kind === "failed" ? opening.submission.message : null);

  const hint =
    step === "intro" && auth.phase === "checking"
      ? "Checking your CLI…"
      : hintFor(step, look, looks, capUsd);

  const seed = seedOf(draft);
  const prompt = promptFor(step, draft, edit);

  if (step === "title") {
    return (
      <div
        className="ob-scene pointer-events-auto absolute inset-0 z-40 overflow-hidden"
        data-frame="title"
      >
        <Backdrop />
        <TitleScreen onStart={forward} />
        <div className="ob-title-footer">An idle business adventure</div>
      </div>
    );
  }

  return (
    <div
      className="ob-scene pointer-events-auto absolute inset-0 z-40 overflow-hidden"
      data-frame="encounter"
    >
      <div className="ob-encounter">
        <Encounter
          flow={flow}
          seed={seed}
          looks={looks}
          capUsd={capUsd}
          founderName={founderName}
          companyName={companyName}
          onPrevLook={prevLook}
          onNextLook={nextLook}
        />
        <div className="ob-dock px-battle">
          <Textbox
            shown={script.shown}
            done={script.done}
            last={script.last}
            onAdvance={() => {
              if (script.advance() && step === "intro") {
                confirm();
              }
            }}
            hint={script.promptOpen ? hint : null}
            problem={problem}
          >
            {script.promptOpen && prompt && prompt.kind !== "auth" ? (
              <PromptField prompt={prompt} auth={auth} onLogin={login} />
            ) : null}
          </Textbox>
          <OnboardingActions
            step={step}
            last={script.last}
            promptOpen={script.promptOpen}
            prompt={prompt}
            auth={auth}
            menu={menu}
            onLogin={login}
            onSkip={() => script.skip()}
            onBack={back}
          />
        </div>
      </div>
    </div>
  );
};
