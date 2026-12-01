import type { MetadataRoute } from "next";

import { siteConfig } from "#/lib/site-config.ts";

const manifest = () =>
  ({
    background_color: "#12141c",
    categories: ["games", "business", "productivity"],
    description: siteConfig.description,
    display: "standalone",
    icons: [{ purpose: "any", sizes: "180x180", src: "/icon.png", type: "image/png" }],
    id: "/",
    lang: "en-US",
    name: siteConfig.name,
    short_name: siteConfig.name,
    start_url: "/",
    theme_color: "#12141c",
  }) satisfies MetadataRoute.Manifest;

export default manifest;
