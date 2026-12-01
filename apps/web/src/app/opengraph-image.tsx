import { ogCard } from "#/app/og-card.tsx";
import { siteConfig } from "#/lib/site-config.ts";

export { OG_SIZE as size, siteCardAlt as alt } from "#/app/og-card.tsx";

export const contentType = "image/png";

const OpengraphImage = () =>
  ogCard({
    bar: "",
    heading: siteConfig.name,
    line: "An idle business sim where your employees are real AI agents.",
  });

export default OpengraphImage;
