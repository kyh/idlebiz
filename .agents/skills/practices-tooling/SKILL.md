---
name: practices-tooling
description: How this repo does Tooling and the public docs each convention follows (pnpm, Turborepo, TypeScript and tsconfig, Node as the script runner, oxlint, GitHub Actions and agent instruction files). Use before changing package.json scripts, pnpm-workspace.yaml, turbo.json, a tsconfig, the lint config, a workflow, the Claude settings or AGENTS.md, so the change follows the current upstream guide.
---

# Tooling practices

How this repo does it, and the public guide each choice follows. Each row is a convention, where it lives, and the upstream page that documents it.

- **Read the linked page before you build.** The link is the source of truth, not the row. If upstream has moved on, follow upstream and update the row.
- **Change the row with the code.** Adopting, dropping or changing a convention changes its row in the same commit.
- **No row without a link.** Where upstream is silent, the row says what the choice rests on instead.

## pnpm

| Practice                                                                                                                                                                                                | Where                 | Upstream                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| One default catalog holds every version two or more workspaces share, and the exactly pinned ACP adapters. `catalogPrune` drops an entry no manifest uses.                                              | `pnpm-workspace.yaml` | [Settings: catalogPrune](https://pnpm.io/settings/other#catalogprune)                                                   |
| Releases wait 24 hours. The age is set explicitly, which makes it strict: pnpm fails rather than fall back to a too-new version.                                                                        | `pnpm-workspace.yaml` | [Settings: minimumReleaseAgeStrict](https://pnpm.io/settings/dependency-resolution#minimumreleaseagestrict)             |
| An exception is an exact version under `minimumReleaseAgeExclude`. `minimumReleaseAgeExcludePrune` removes it once it has aged in, so the key is absent while there is none.                            | `pnpm-workspace.yaml` | [Settings: minimumReleaseAgeExcludePrune](https://pnpm.io/settings/dependency-resolution#minimumreleaseageexcludeprune) |
| What a dependency may do is answered in `permissions`, never left as a placeholder: no build script runs and no package's agent skills are linked, each recorded as `false` so an install asks nothing. | `pnpm-workspace.yaml` | [Settings: permissions](https://pnpm.io/settings/build#permissions)                                                     |
| A dependency `pnpm update` must leave alone is listed under `update.ignoreDeps`, the current name of `updateConfig.ignoreDependencies`.                                                                 | `pnpm-workspace.yaml` | [Settings: dependency resolution](https://pnpm.io/settings/dependency-resolution)                                       |

## Turborepo

| Practice                                                                                                                                                                                    | Where                               | Upstream                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------- |
| Code generation is its own cached task, `generate`, that `typecheck` depends on (`next typegen` in `apps/web`). A workspace states its own outputs in a `turbo.json` that extends the root. | `turbo.json`, `apps/web/turbo.json` | [Package configurations](https://turborepo.dev/docs/reference/package-configurations)   |
| A task is a package script of that name, so the root has no task no workspace implements: `format` is the root's own `oxfmt`, not a turbo task.                                             | `turbo.json`, `package.json`        | [Configuration: tasks](https://turborepo.dev/docs/reference/configuration)              |
| The two root tsconfigs every program extends are `globalDependencies`, so a change to either misses every task's cache.                                                                     | `turbo.json`                        | [Configuration: globalDependencies](https://turborepo.dev/docs/reference/configuration) |

## TypeScript

| Practice                                                                                                                                                                                                                             | Where                                              | Upstream                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------- |
| `tsconfig.base.json` extends the shared `@kyh/tsconfig/base.json` and holds only this repo's own: the stricter checks, and `incremental` off. Every workspace tsconfig extends it, the page's programs through `tsconfig.page.json`. | `tsconfig.base.json`, `tsconfig.page.json`         | [TSConfig: extends](https://www.typescriptlang.org/tsconfig/extends.html) |
| Every workspace tsconfig states `types`: `["node"]` where the program runs on Node, `[]` or `["vite/client"]` where it must not assume it.                                                                                           | each `tsconfig*.json`                              | [TSConfig: types](https://www.typescriptlang.org/tsconfig/types.html)     |
| The editor runs the TypeScript 7 native language server from the workspace.                                                                                                                                                          | `.vscode/settings.json`, `.vscode/extensions.json` | [typescript-go](https://github.com/microsoft/typescript-go)               |

## Node as the TypeScript runner

| Practice                                                                                                                                                                                                                                                                                                                                                        | Where                                    | Upstream                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `engines.node` names one major, `26.x`. Vercel reads only the major and builds `apps/web` on its latest release.                                                                                                                                                                                                                                                | `package.json`                           | [Vercel: Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) |
| pnpm installs that Node itself and runs scripts on it, so a machine's default Node doesn't matter: `devEngines.runtime` names it with `onFail: "warn"` (npm reads the field too, and would refuse to run), and `runtimeOnFail: download` makes pnpm fetch it.                                                                                                   | `package.json`, `pnpm-workspace.yaml`    | [package.json: devEngines.runtime](https://pnpm.io/package_json#devenginesruntime)              |
| Scripts run on plain `node` (`node scripts/<name>.ts`); type stripping is on by default and stable since Node 24.12. No `tsx`, loader or build step.                                                                                                                                                                                                            | `apps/{cli,desktop,web}/scripts`         | [Node.js: TypeScript](https://nodejs.org/api/typescript.html)                                   |
| Where Node runs the source (the scripts, and `@repo/domain` and `@repo/contract`, which they import), a relative import carries `.ts` and syntax is erasable (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`). `module` stays `Preserve`, since Vite bundles the same modules for the page, so lint holds the extension, not `tsc`. | `tsconfig.base.json`, `oxlint.config.ts` | [Node.js: TypeScript](https://nodejs.org/api/typescript.html)                                   |

## oxlint

| Practice                                                                                                                                                                                            | Where              | Upstream                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Type assertions are banned (`assertionStyle: "never"`); `as const` and `satisfies` remain. The preset's safety-comment rule is off because every assertion it would comment on is already an error. | `oxlint.config.ts` | [consistent-type-assertions](https://oxc.rs/docs/guide/usage/linter/rules/typescript/consistent-type-assertions.html)   |
| A `switch` over a union is exhaustive when it names every member or has a `default`.                                                                                                                | `oxlint.config.ts` | [switch-exhaustiveness-check](https://oxc.rs/docs/guide/usage/linter/rules/typescript/switch-exhaustiveness-check.html) |
| Strictness lives in config `options` (`denyWarnings`, `reportUnusedDisableDirectives`, `typeAware`), so the CLI, `lint:fix` and the editor agree.                                                   | `oxlint.config.ts` | [Config file reference](https://oxc.rs/docs/guide/usage/linter/config-file-reference.html)                              |
| Relative imports carry their extension where Node runs the source (`import/extensions`, type imports included).                                                                                     | `oxlint.config.ts` | [import/extensions](https://oxc.rs/docs/guide/usage/linter/rules/import/extensions.html)                                |

## GitHub Actions

| Practice                                                                                                | Where                                     | Upstream                                                                                                                       |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Workflows run with a read-only token (`permissions: contents: read`).                                   | `.github/workflows/*.yml`                 | [Workflow syntax: permissions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions) |
| Checkout does not persist credentials; no step pushes.                                                  | `.github/workflows/*.yml`                 | [actions/checkout](https://github.com/actions/checkout)                                                                        |
| `pnpm/setup` takes no `runtime` input: it reads `devEngines.runtime`, so the Node major is stated once. | `.github/workflows/*.yml`, `package.json` | [pnpm/setup](https://github.com/pnpm/setup)                                                                                    |

## Agent instructions

| Practice                                                                                                                                                                                                             | Where                    | Upstream                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------- |
| `AGENTS.md` is the guide every agent loads. `CLAUDE.md` holds the decisions and imports it (`@AGENTS.md`), so Claude Code reads both; `AGENTS.md` stays under 32 KiB, as far as codex reads (`CLAUDE.md`, The repo). | `AGENTS.md`, `CLAUDE.md` | [Claude Code: memory](https://code.claude.com/docs/en/memory)           |
| Agents are denied the release (`release:publish`, `publish-release.sh`) and the root `.env`; deny rules are evaluated before allow rules.                                                                            | `.claude/settings.json`  | [Claude Code: permissions](https://code.claude.com/docs/en/permissions) |

## Known gaps

- Dev, CI and the tests run on Node 26, while the packaged app bundles the Node `apps/desktop/scripts/fetch-node.ts` pins, a 24 release. Until the two agree, only the dispatched `smoke:desktop` and `smoke:update` run main on the Node that ships.
- Tests run on vitest, not Node's built-in runner, so this repo carries no `practices-testing` skill: `CLAUDE.md`'s "Tests run the real thing" is the testing convention.
