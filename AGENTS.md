# Repository Guidelines

## Project Structure

Atoms Mini turns a prompt into a working React application. Start in `src/lib/orchestrator.ts` to trace a generation run. The planner produces a structured spec, `codegen.ts` generates source files, and `builder.ts` checks the result with esbuild.

- `src/app/` contains Next.js pages, API routes, and global styles in `globals.css`. The workspace lives under `w/[slug]/` and published apps under `p/[slug]/`.
- `src/components/` contains the workspace, code editor, and preview UI.
- `src/lib/store.ts` persists SQLite databases under `.data/` by default. Set `ATOMS_DATA_DIR` to isolate test data.
- `scripts/` contains integration checks and demo seed scripts.

## Development Commands

- `npm ci` installs dependencies from `package-lock.json`.
- `npm run dev` starts the development server at `http://localhost:3000`.
- `npm run typecheck` checks strict TypeScript without emitting files.
- `npm run build` creates a production build. Stop the development server before running `npm start` to serve the build on the same port.

## Coding Style

Use two-space indentation, double quotes, and semicolons. Name React components in PascalCase (`PreviewPane.tsx`) and library modules in lowercase (`planner.ts`). Use camelCase for functions and variables. Prefer `import type` for types and `@/` for imports rooted at `src/`.

`npm run lint` invokes `next lint`, but the repository has no ESLint configuration or formatter. Follow the surrounding code.

## Testing

Run `node scripts/smoke.mjs` in a second terminal with the server running. It creates a project, writes records, and exercises preview, publishing, revision, and rollback. Use Node 24. After `npm run build`, run `npm run test:m1` for offline checks against a temporary server and isolated data.

Set `ATOMS_LLM_DISABLED=1` before starting the server for repeatable offline checks. For model changes, enable the configured model and run `node scripts/test-ai.mjs` and `node scripts/test-tolerance.mjs`. Name new checks `scripts/test-<behavior>.mjs`. No test framework or coverage threshold is configured.

## Commits and Pull Requests

The sole commit uses `feat:` followed by a Chinese summary. Follow that concise pattern with a suitable prefix such as `fix:` or `docs:`.

Describe the behavior change, link related issues, and list checks run. Include screenshots for visible workspace or preview changes. Keep credentials and generated project data out of commits.

## 开发进度记录

- 每次提交前，在 [CHANGELOG.md](CHANGELOG.md) 末尾追加一条记录，与本次改动一起提交。
- 标题使用 `## YYYY-MM-DD HH:mm:ss +08:00 · 提交标题`，按北京时间填写实际记录时间。
- 每个涉及的模块写一行，简述本次完成的改动。最后用一行注明验证结果或尚未验证的范围。
- 保留历史条目原文和顺序。进度变化、修复或更正都另起新条目，必要时引用原条目的时间。
