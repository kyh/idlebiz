import { pageCard, pageCardAlt } from "#/app/og-card.tsx";
import { contactPage } from "#/lib/agent/site-content.ts";

export const alt = pageCardAlt(contactPage);

export { OG_SIZE as size } from "#/app/og-card.tsx";

export const contentType = "image/png";

const OpengraphImage = () => pageCard(contactPage);

export default OpengraphImage;
