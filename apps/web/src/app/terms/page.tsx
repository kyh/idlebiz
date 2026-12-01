import { ProsePageView, prosePageMetadata } from "#/app/prose-page.tsx";
import { termsPage } from "#/lib/agent/site-content.ts";

export const metadata = prosePageMetadata(termsPage);

const Terms = () => <ProsePageView page={termsPage} />;

export default Terms;
