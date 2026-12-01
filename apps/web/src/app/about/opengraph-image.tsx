import { pageCard, pageCardAlt } from "#/app/og-card.tsx";
import { aboutPage } from "#/lib/agent/site-content.ts";

export const alt = pageCardAlt(aboutPage);

export { OG_SIZE as size } from "#/app/og-card.tsx";

export const contentType = "image/png";

const OpengraphImage = () => pageCard(aboutPage);

export default OpengraphImage;
