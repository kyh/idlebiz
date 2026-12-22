import { useRef } from "react";
import { useKeyedState } from "#/renderer/hooks/use-keyed-state.ts";
import { useSubmission } from "#/renderer/hooks/use-submission.ts";
import { useTransientNote } from "#/renderer/hooks/use-transient-note.ts";
import { EmailSetup } from "#/renderer/ui/email-setup.tsx";
import { Failure } from "#/renderer/ui/failure.tsx";
import { useCompany } from "#/renderer/state/queries.ts";
import { setBudget, resetSpend } from "#/renderer/state/store.ts";
import { Modal } from "#/renderer/ui/modal.tsx";
import { NeonKey, PrintfulToken, StripeKey } from "#/renderer/ui/keys.tsx";
import { Picker } from "#/renderer/ui/picker.tsx";
import type { PickerOption } from "#/renderer/ui/picker.tsx";
import { isOutOfBudget } from "@repo/domain/domain";
import type { Budget } from "@repo/domain/domain";
import { formatUsd } from "@repo/domain/format";

const BUDGET_MODES: readonly PickerOption<Budget["mode"]>[] = [
  { label: "∞ Infinite", value: "infinite" },
  { label: "$ Capped", value: "capped" },
];

export const BudgetModal = ({ onClose }: { onClose: () => void }) => {
  const company = useCompany();
  const savedCap = company?.budget.mode === "capped" ? String(company.budget.capUsd) : "";
  const [capInput, setCapInput] = useKeyedState(savedCap, savedCap);
  const liveMetrics = company !== null && company.revenueUsd !== null;
  const saving = useSubmission(setBudget);
  const resetting = useSubmission(resetSpend);
  const capField = useRef<HTMLInputElement>(null);
  const [capNote, showCapNote] = useTransientNote(2500);

  if (!company) {
    return null;
  }

  const { budget } = company;
  const out = isOutOfBudget(company);
  const parsedCap = Number(capInput);
  const capValid = capInput.trim() !== "" && Number.isFinite(parsedCap) && parsedCap >= 0;

  const setCap = () => {
    if (capValid) {
      saving.submit({ capUsd: parsedCap, mode: "capped" });
    }
  };

  return (
    <Modal
      title="Budget"
      subtitle="Every run is metered at API prices, whatever your plan bills — cap how much the office uses"
      onClose={onClose}
    >
      <div className="space-y-4">
        {out ? (
          <div className="px-inset px-inset-danger p-3 text-sm text-danger">
            ❗ Out of budget — autopilot is paused. Raise the cap (or go infinite), then press ▶
            Start to get the team working again.
          </div>
        ) : null}

        <div>
          <div className="px-label mb-2 text-fg-dim">Usage cap</div>
          <Picker
            options={BUDGET_MODES}
            value={budget.mode}
            onChange={(mode) => {
              if (mode === "infinite") {
                saving.submit({ mode });
              } else if (capValid) {
                setCap();
              } else {
                capField.current?.focus();
                showCapNote("Type a cap, then Set cap.");
              }
            }}
            label="Usage cap"
            className="grid grid-cols-2 gap-2"
            disabled={saving.submission.kind === "sending"}
          />
          <div className="mt-2 flex items-center gap-2">
            <span className="text-sm text-fg">$</span>
            <input
              ref={capField}
              value={capInput}
              onChange={(e) => setCapInput(e.target.value)}
              placeholder="25"
              inputMode="decimal"
              className="px-field w-28"
            />
            <button
              type="button"
              onClick={setCap}
              disabled={!capValid || saving.submission.kind === "sending"}
              className="px-btn"
            >
              Set cap
            </button>
          </div>
          {capNote ? <div className="mt-1 text-xs text-fg-dim">{capNote}</div> : null}
          <Failure submission={saving.submission} doing="save the budget" />
        </div>

        <div className="px-inset flex items-center justify-between p-3">
          <div>
            <div className="px-label text-fg-dim">Usage (at API prices)</div>
            <div className="text-base tabular-nums text-fg">{formatUsd(company.spentUsd)}</div>
            {budget.mode === "capped" ? (
              <div className="text-xs tabular-nums text-fg-dim">
                of {formatUsd(budget.capUsd)} budget
              </div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => resetting.submit()}
            disabled={resetting.submission.kind === "sending"}
            className="px-btn"
          >
            Reset meter
          </button>
        </div>
        <Failure submission={resetting.submission} doing="reset the meter" />

        <div>
          <div className="px-label mb-2 text-fg-dim">Real numbers · Stripe</div>
          <div className="px-inset space-y-2 p-3">
            <div className="text-sm leading-snug text-fg">
              Your Stripe key lets the team create payment links, each one you sign off, and reads
              the REAL revenue they bring in{liveMetrics ? " — live now ⚡" : ""}, so a restricted
              key needs Read on Charges too. Read on Checkout Sessions is how paid orders are found,
              so a link that names a delivery needs it, and selling prints needs it with Write on
              Shipping Rates.
            </div>
            <StripeKey />
          </div>
        </div>

        <div>
          <div className="px-label mb-2 text-fg-dim">Print on demand · Printful</div>
          <div className="px-inset space-y-2 p-3">
            <div className="text-sm leading-snug text-fg">
              A private token lets the team sell printed goods, each listing you sign off. IdleBiz
              sends each paid order to Printful, which prints, ships and bills it to your Printful
              account; one that costs more than the buyer paid, or goes wrong, lands in your inbox.
              Make one at developers.printful.com/tokens for a single store, with View and manage
              orders.
            </div>
            <PrintfulToken />
          </div>
        </div>

        <div>
          <div className="px-label mb-2 text-fg-dim">Email · Resend</div>
          <div className="px-inset space-y-2 p-3">
            <div className="text-sm leading-snug text-fg">
              The company&rsquo;s own address: the team mails customers from it, each mail you sign
              off, and reads what they send, which wakes the lead. Verify your domain at
              resend.com/domains, turn on receiving there to get an inbox, then make a Full access
              key at resend.com/api-keys.
            </div>
            <EmailSetup />
          </div>
        </div>

        <div>
          <div className="px-label mb-2 text-fg-dim">Databases · Neon</div>
          <div className="px-inset space-y-2 p-3">
            <div className="text-sm leading-snug text-fg">
              Gives each product that needs one a Postgres database of its own, on your Neon
              account, its URL set on the product&rsquo;s Vercel project where only its server reads
              it. Make an organization API key in the Neon Console under Organization settings.
            </div>
            <NeonKey />
          </div>
        </div>
      </div>
    </Modal>
  );
};
