import { registerHooks } from "node:module";

let generation = 0;

registerHooks({
  resolve: (specifier, context, nextResolve) => {
    const resolved = nextResolve(specifier, context);

    if (
      generation === 0 ||
      !resolved.url.startsWith("file:") ||
      resolved.url.includes("/node_modules/")
    ) {
      return resolved;
    }

    const url = new URL(resolved.url);
    url.searchParams.set("generation", String(generation));

    return { ...resolved, url: url.href };
  },
});

/**
 * Has every later import of the workspace's own modules load them anew, with fresh state. Node
 * keeps a module by its URL for the life of the process, so the resolve hook hands each the same
 * file under a new `generation` query. Packages in node_modules keep theirs, as one shared React or
 * query client must.
 */
export const freshModules = () => {
  generation += 1;
};
