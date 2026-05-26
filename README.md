# Context Spine Sample Workspace

Companion repository for the [Context Spine blog post](https://vinny.dev/blog/2026-05-26-context-spine-workflow-js). Demonstrates how to build a spec-driven agentic workflow that plans, implements, tests, and reviews code changes — with the code owning control flow and the model owning judgment.

## What's Inside

- **`workflow.ts`** — The orchestrator. A single-file pipeline that reads a JSON spec and drives Claude through four steps (plan → implement → test → review) using the [Anthropic Agent SDK](https://docs.anthropic.com/en/docs/agents-sdk).
- **`sample-repo/`** — A minimal TypeScript/Vitest project with an intentionally incomplete `slugify` function. The workflow uses the spec to harden the implementation and add tests.
- **`sample-repo/specs/SLUG-001.json`** — The Context Spine spec. Defines acceptance criteria, affected files, and constraints (language, test framework, coverage threshold).

## Prerequisites

- Node.js 22+
- An [Anthropic API key](https://console.anthropic.com/)

## Setup

```bash
npm install
npm run typecheck:workflow

cd sample-repo
npm install
./scripts/bootstrap-git.sh
cd ..
```

`bootstrap-git.sh` initializes a git repo inside `sample-repo/` with a baseline commit so the workflow can track diffs and enforce file boundaries.

## Run the Workflow

```bash
export ANTHROPIC_API_KEY="your-key-here"
npm run run:sample
```

This takes a few minutes. The workflow will:

1. **Plan** — read the codebase and produce a JSON plan of files to change
2. **Implement** — edit `slugify.ts` to handle all acceptance criteria
3. **Test** — write tests for each criterion and verify coverage meets the 85% threshold
4. **Review** — map every acceptance criterion to file:line evidence in the diff

## Inspect Results

```bash
cat sample-repo/.spine/SLUG-001-result.json

cd sample-repo
git diff
npm test -- --coverage
```

The result JSON includes the plan, implementation manifest, coverage report, and review verdict with per-criterion evidence.

## Reset and Re-run

```bash
cd sample-repo
git reset --hard HEAD
git clean -fd
cd ..

npm run run:sample
```
