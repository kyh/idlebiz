import { ProsePageView, prosePageMetadata } from "#/app/prose-page.tsx";
import { privacyPage } from "#/lib/agent/site-content.ts";

export const metadata = prosePageMetadata(privacyPage);

const Privacy = () => <ProsePageView page={privacyPage} />;

export default Privacy;
