import { pageCard, pageCardAlt } from "#/app/og-card.tsx";
import { termsPage } from "#/lib/agent/site-content.ts";

export const alt = pageCardAlt(termsPage);

export { OG_SIZE as size } from "#/app/og-card.tsx";

export const contentType = "image/png";

const OpengraphImage = () => pageCard(termsPage);

export default OpengraphImage;
