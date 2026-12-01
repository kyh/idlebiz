import { ProsePageView, prosePageMetadata } from "#/app/prose-page.tsx";
import { aboutPage } from "#/lib/agent/site-content.ts";

export const metadata = prosePageMetadata(aboutPage);

const About = () => <ProsePageView page={aboutPage} />;

export default About;
