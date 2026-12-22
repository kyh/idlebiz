import type { JsonValue } from "@repo/domain/json";
import type { ToolName } from "../tool-specs.ts";
import type { RunContext, Tool } from "./define.ts";
import { EMAIL_TOOLS } from "./email.ts";
import { MONEY_TOOLS } from "./money.ts";
import { PORTFOLIO_TOOLS } from "./portfolio.ts";
import { PRINT_TOOLS } from "./print.ts";
import { TEAM_TOOLS } from "./team.ts";
import { VERCEL_TOOLS } from "./vercel.ts";
import { WHOP_TOOLS } from "./whop.ts";

const TOOLS = {
  ...TEAM_TOOLS,
  ...PORTFOLIO_TOOLS,
  ...VERCEL_TOOLS,
  ...MONEY_TOOLS,
  ...PRINT_TOOLS,
  ...WHOP_TOOLS,
  ...EMAIL_TOOLS,
} satisfies Record<ToolName, Tool>;

/** Call the tool `name` with whatever the agent sent. */
export const callTool = (ctx: RunContext, name: ToolName, raw: JsonValue) =>
  TOOLS[name](ctx, name, raw);
