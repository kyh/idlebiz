import type { MetadataRoute } from "next";

import { siteConfig } from "#/lib/site-config.ts";

const robots = (): MetadataRoute.Robots => ({
  rules: {
    allow: "/",
    other: { "Content-Signal": "search=yes, ai-input=yes, ai-train=yes" },
    userAgent: "*",
  },
  sitemap: `${siteConfig.url}/sitemap.xml`,
});

export default robots;
