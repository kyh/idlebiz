import type { Graph } from "schema-dts";

import { serializeJsonLd } from "#/lib/agent/structured-data.ts";

export const JsonLd = ({ graph }: { graph: Graph }) => (
  // oxlint-disable-next-line react/no-danger -- the only way to emit a JSON-LD script body; serializeJsonLd escapes `<`
  <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(graph) }} />
);
