/** True under `next dev`. Next inlines `NODE_ENV`, so it holds in the browser's bundle too. */
export const isDevelopment = process.env.NODE_ENV === "development";
