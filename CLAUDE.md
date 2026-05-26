# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

Blog companion repo demonstrating the **Context Spine** pattern — an agentic workflow orchestrator that reads a JSON spec and drives a model through plan → implement → test → review steps using the Anthropic Agent SDK. The target repo (`sample-repo/`) is intentionally incomplete so the workflow has something real to fix.

## Setup and Run

```bash
# 1. Install and type-check the orchestrator
npm install
npm run typecheck:workflow

# 2. Prepare the sample repo (creates git baseline for diff tracking)
cd sample-repo
npm install
./scripts/bootstrap-git.sh
cd ..

# 3. Run the workflow
export ANTHROPIC_API_KEY="your-key-here"
npm run run:sample
```

### Inspect results

```bash
cat sample-repo/.spine/SLUG-001-result.json   # workflow output
cd sample-repo
git diff                                        # what the workflow changed
npm test -- --coverage                          # verify tests pass with coverage
```

### Reset sample-repo for a fresh run

```bash
cd sample-repo && git reset --hard HEAD && git clean -fd
```

### Other commands

```bash
npm run typecheck:workflow          # type-check workflow.ts (runs via tsx, no emit)
cd sample-repo && npm run build     # tsc --noEmit (type-check only)
cd sample-repo && npm test          # vitest run (without coverage)
```

## Architecture

### workflow.ts — the orchestrator

A single-file pipeline (~400 lines) with four sequential steps, each calling the Claude Agent SDK (`query()` from `@anthropic-ai/claude-agent-sdk`):

1. **Plan** — reads the codebase (Read/Grep/Glob tools only), outputs a JSON plan of files to touch. Validated against `spec.affectedPaths`.
2. **Implement** — edits code per the plan (Read/Edit/Write/Bash tools). Validated by running build + lint, then checking that actual `git diff` matches the planned file list.
3. **Test** — writes tests covering every acceptance criterion, runs the suite. Validated by coverage threshold from the spec.
4. **Review** — maps each acceptance criterion to file:line evidence in the diff. Validated by checking evidence locations exist and no blockers remain.

Each step uses `runStep()`, a generic retry loop that:
- Calls `query()` with `permissionMode: "dontAsk"` and a restricted `allowedTools` list per step
- Parses the model's final text output as JSON (with markdown fence extraction via `extractJson()`)
- Runs a `validate()` function; on failure, retries with the error appended to the prompt
- Returns a `StepResult<T>` with parsed output, token count, and duration

Results are written to `sample-repo/.spine/<spec-id>-result.json`.

### Spec contract (Context Spine artifact)

Specs live in `sample-repo/specs/` as JSON files validated by `SpecSchema` (Zod). Key fields:
- `acceptanceCriteria` — drives both test writing and review evidence mapping
- `affectedPaths` — enforced boundary; the workflow rejects changes outside these paths
- `constraints` — language, test framework, coverage threshold, build/lint/test commands

### sample-repo/ — the target

A minimal TypeScript/Vitest repo with one module (`src/string/slugify.ts`) and its test file. The `slugify` implementation is deliberately incomplete — it only trims and lowercases. The spec (`SLUG-001.json`) asks the workflow to harden it (handle non-alphanumeric chars, consecutive hyphens, edge cases).

## Key Design Decisions

- **`permissionMode: "dontAsk"`** restricts the model to only `allowedTools` per step. This is different from `"acceptEdits"`, which auto-approves but doesn't restrict tool access.
- **File-boundary enforcement** compares `git diff --name-only` against the plan. Stray files fail validation.
- **Build and lint are the same command** (`tsc --noEmit`) in the sample repo — both `buildCmd` and `lintCmd` in the spec point to it.
- **No compiled output** — both the workflow (via `tsx`) and sample-repo (via `tsc --noEmit`) skip emit. There is no `dist/` directory.
- **Zod v4** is used for runtime schema validation (workspace uses `zod@^4.4.3`).
