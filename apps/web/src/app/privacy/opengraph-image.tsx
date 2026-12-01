import { pageCard, pageCardAlt } from "#/app/og-card.tsx";
import { privacyPage } from "#/lib/agent/site-content.ts";

export const alt = pageCardAlt(privacyPage);

export { OG_SIZE as size } from "#/app/og-card.tsx";

export const contentType = "image/png";

const OpengraphImage = () => pageCard(privacyPage);

export default OpengraphImage;
