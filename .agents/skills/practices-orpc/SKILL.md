---
name: practices-orpc
description: How this repo does oRPC and the public docs each convention follows (the contract, its implementation and the handler). Use before changing the page's API contract, the page router or how main serves it, so the change follows the current upstream guide.
---

# oRPC practices

How this repo does it, and the public guide each choice follows. Each row is a convention, where it lives, and the upstream page that documents it.

- **Read the linked page before you build.** The link is the source of truth, not the row. If upstream has moved on, follow upstream and update the row.
- **Change the row with the code.** Adopting, dropping or changing a convention changes its row in the same commit.
- **No row without a link.** Where upstream is silent, the row says what the choice rests on instead.

| Practice                                                                                                                                                     | Where                                                                                                 | Upstream                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Contract-first: `@repo/contract` declares each procedure with `oc`, its input in zod and its output as a type; the `events` stream's output is a zod schema. | `packages/contract/src`                                                                               | [Define contract](https://orpc.dev/docs/contract-first/define-contract)       |
| Main implements it with `implement(contract)`, and `os.router` holds the router to the contract.                                                             | `apps/cli/src/server/page/router.ts`                                                                  | [Implement contract](https://orpc.dev/docs/contract-first/implement-contract) |
| The contract is its own package with no dependency on the server, so the page compiles against it.                                                           | `packages/contract/package.json`                                                                      | [Monorepo setup](https://orpc.dev/docs/best-practices/monorepo-setup)         |
| Main serves the router through `RPCHandler` under one prefix, `RPC_PREFIX`, which the contract exports and the page's link calls.                            | `apps/cli/src/server/serve.ts`, `packages/contract/src/routes.ts`, `apps/desktop/src/renderer/api.ts` | [RPC handler](https://orpc.dev/docs/rpc-handler)                              |
