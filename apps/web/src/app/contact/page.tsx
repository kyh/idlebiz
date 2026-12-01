import { ProsePageView, prosePageMetadata } from "#/app/prose-page.tsx";
import { contactPage } from "#/lib/agent/site-content.ts";

export const metadata = prosePageMetadata(contactPage);

const Contact = () => <ProsePageView page={contactPage} />;

export default Contact;
