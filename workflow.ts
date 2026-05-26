// workflow.ts
// Context Spine handoff: spec -> plan -> implement -> test -> review.
// Code owns the control flow. The model owns the judgment per step.
//
// Tested against @anthropic-ai/claude-agent-sdk@0.3.150 on Node 22.
// Pin your version. The SDK API has shifted in 2026.

import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// Spec contract: the Context Spine artifact

const SpecSchema = z.object({
  id: z.string(),
  title: z.string(),
  intent: z.string(),
  acceptanceCriteria: z.array(z.string()).min(1),
  affectedPaths: z.array(z.string()),
  constraints: z.object({
    language: z.enum(["typescript", "python", "go"]),
    testFramework: z.string(),
    minCoverage: z.number().min(0).max(1).default(0.8),
    buildCmd: z.string().default("npm run build"),
    lintCmd: z.string().default("npm run lint"),
    testCmd: z.string().default("npm test -- --coverage"),
  }),
});
type Spec = z.infer<typeof SpecSchema>;

// Step result envelope

type StepResult<T> = {
  step: string;
  output: T;
  tokensUsed: number;
  durationMs: number;
};

type ValidationResult = { ok: true } | { ok: false; reason: string };

// Core step runner

async function runStep<T>(opts: {
  name: string;
  prompt: string;
  systemPrompt: string;
  allowedTools: string[];
  cwd: string;
  parse: (raw: string) => T;
  validate: (parsed: T) => ValidationResult;
  maxRetries?: number;
}): Promise<StepResult<T>> {
  const start = Date.now();
  let lastError = "";
  let tokens = 0;

  for (let attempt = 1; attempt <= (opts.maxRetries ?? 2); attempt++) {
    const stream = query({
      prompt: attempt === 1
        ? opts.prompt
        : `${opts.prompt}\n\nPrevious attempt failed validation: ${lastError}. Fix and retry.`,
      options: {
        systemPrompt: opts.systemPrompt,
        allowedTools: opts.allowedTools,
        cwd: opts.cwd,
        model: "opus",
        // 'dontAsk' is the real restriction mode: anything not in allowedTools
        // is denied without prompting. 'acceptEdits' only auto-approves; it does
        // NOT restrict which tools the model can reach for.
        permissionMode: "dontAsk",
        maxTurns: 20,
      },
    });

    let finalText = "";
    let toolError: string | null = null;

    for await (const msg of stream as AsyncIterable<SDKMessage>) {
      // Tool errors come back as tool_result blocks inside user messages.
      if (msg.type === "user") {
        const content = msg.message.content;
        if (Array.isArray(content)) {
          for (const block of content as unknown as Array<Record<string, unknown>>) {
            if (block.type === "tool_result" && block.is_error === true) {
              toolError = `tool ${String(block.tool_use_id ?? "unknown")} errored`;
            }
          }
        }
      }
      if (msg.type === "result") {
        if (msg.subtype === "success") {
          finalText = msg.result;
        } else {
          lastError = `SDK returned non-success: ${msg.subtype}`;
        }
        tokens += (msg.usage?.input_tokens ?? 0) + (msg.usage?.output_tokens ?? 0);
      }
    }

    if (toolError && !finalText) {
      lastError = toolError;
      continue;
    }

    try {
      const parsed = opts.parse(finalText);
      const check = opts.validate(parsed);
      if (check.ok) {
        return { step: opts.name, output: parsed, tokensUsed: tokens, durationMs: Date.now() - start };
      }
      lastError = check.reason;
    } catch (e) {
      lastError = `parse failed: ${(e as Error).message}`;
    }
  }

  throw new Error(`Step '${opts.name}' failed after retries: ${lastError}`);
}

// Shell helpers

function runShell(cmd: string, cwd: string, timeoutMs = 120_000): ValidationResult {
  try {
    execSync(cmd, { cwd, stdio: "pipe", timeout: timeoutMs });
    return { ok: true };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 1_000);
    return { ok: false, reason: `'${cmd}' failed: ${msg}` };
  }
}

function runShellText(cmd: string, cwd: string, timeoutMs = 120_000): { ok: true; stdout: string } | { ok: false; reason: string } {
  try {
    const stdout = execSync(cmd, { cwd, encoding: "utf8", stdio: "pipe", timeout: timeoutMs });
    return { ok: true, stdout };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 1_000);
    return { ok: false, reason: `'${cmd}' failed: ${msg}` };
  }
}

function lines(stdout: string): string[] {
  return stdout.split("\n").map(line => line.trim()).filter(Boolean);
}

function changedFiles(cwd: string): { ok: true; files: string[] } | { ok: false; reason: string } {
  const tracked = runShellText("git diff --name-only --diff-filter=ACMRTUXB", cwd);
  if (!tracked.ok) return tracked;

  const untracked = runShellText("git ls-files --others --exclude-standard", cwd);
  if (!untracked.ok) return untracked;

  return { ok: true, files: [...new Set([...lines(tracked.stdout), ...lines(untracked.stdout)])] };
}

// Step 1: Plan

const PlanSchema = z.object({
  files: z.array(z.object({
    path: z.string(),
    action: z.enum(["create", "modify", "delete"]),
    purpose: z.string(),
  })),
  approach: z.string(),
  risks: z.array(z.string()),
});
type Plan = z.infer<typeof PlanSchema>;

async function planStep(spec: Spec, cwd: string) {
  return runStep({
    name: "plan",
    cwd,
    allowedTools: ["Read", "Grep", "Glob"],
    systemPrompt: "You are a senior engineer producing implementation plans. Output ONLY valid JSON. No prose.",
    prompt: `
Spec:
${JSON.stringify(spec, null, 2)}

Explore the codebase at ${cwd}. Produce a JSON plan:
{ "files": [{"path": "...", "action": "create|modify|delete", "purpose": "..."}],
  "approach": "2-3 sentences",
  "risks": ["..."] }
    `.trim(),
    parse: (raw) => PlanSchema.parse(JSON.parse(extractJson(raw))),
    validate: (plan) => {
      if (plan.files.length === 0) return { ok: false, reason: "empty file list" };
      const planned = new Set(plan.files.map(f => f.path));
      const covered = spec.affectedPaths.every(p => planned.has(p));
      return covered ? { ok: true } : { ok: false, reason: "plan missing files from spec.affectedPaths" };
    },
  });
}

// Step 2: Implement

const ImplementSchema = z.object({
  filesChanged: z.array(z.string()),
});

async function implementStep(spec: Spec, plan: Plan, cwd: string) {
  return runStep({
    name: "implement",
    cwd,
    allowedTools: ["Read", "Edit", "Write", "Bash"],
    systemPrompt: "Implement the planned change. Touch only files in the plan. Match existing code style. Your FINAL message must be ONLY a JSON object — no prose, no explanation.",
    prompt: `
Spec: ${spec.title}
Intent: ${spec.intent}

Plan:
${JSON.stringify(plan, null, 2)}

Implement the plan, then respond with ONLY this JSON (no other text):
{"filesChanged": ["path1", "path2"]}
    `.trim(),
    parse: (raw) => ImplementSchema.parse(JSON.parse(extractJson(raw))),
    validate: (result) => {
      const build = runShell(spec.constraints.buildCmd, cwd);
      if (!build.ok) return build;

      const lint = runShell(spec.constraints.lintCmd, cwd);
      if (!lint.ok) return lint;

      const actual = changedFiles(cwd);
      if (!actual.ok) return actual;

      const planned = new Set(plan.files.map(f => f.path));
      const stray = actual.files.filter(f => !planned.has(f));
      if (stray.length) {
        return { ok: false, reason: `actual diff touched files outside plan: ${stray.join(", ")}` };
      }

      const reported = new Set(result.filesChanged);
      const missingFromManifest = actual.files.filter(f => !reported.has(f));
      if (missingFromManifest.length) {
        return { ok: false, reason: `manifest omitted changed files: ${missingFromManifest.join(", ")}` };
      }

      return { ok: true };
    },
  });
}

// Step 3: Test

const TestSchema = z.object({ coverage: z.number().min(0).max(1) });

async function testStep(spec: Spec, cwd: string) {
  return runStep({
    name: "test",
    cwd,
    allowedTools: ["Read", "Edit", "Write", "Bash"],
    systemPrompt: "Write tests covering every acceptance criterion. Use the project's existing test framework.",
    prompt: `
Spec:
${JSON.stringify(spec, null, 2)}

Each acceptance criterion needs at least one test. Run the suite. Output: {"coverage": 0.NN}
    `.trim(),
    parse: (raw) => TestSchema.parse(JSON.parse(extractJson(raw))),
    validate: (result) => {
      const tests = runShell(spec.constraints.testCmd, cwd);
      if (!tests.ok) return tests;
      if (result.coverage < spec.constraints.minCoverage) {
        return { ok: false, reason: `coverage ${result.coverage} below minimum ${spec.constraints.minCoverage}` };
      }
      return { ok: true };
    },
  });
}

// Step 4: Review

const EvidenceSchema = z.object({
  file: z.string(),
  lineStart: z.number().int().positive(),
  lineEnd: z.number().int().positive(),
  note: z.string(),
});

const ReviewSchema = z.object({
  verdict: z.enum(["approve", "request_changes", "block"]),
  findings: z.array(z.object({
    severity: z.enum(["info", "warn", "blocker"]),
    file: z.string(),
    note: z.string(),
  })),
  acceptanceCoverage: z.array(z.object({
    criterion: z.string(),
    covered: z.boolean(),
    evidence: z.array(EvidenceSchema).min(1),
  })),
});

function validateEvidenceLocations(review: z.infer<typeof ReviewSchema>, cwd: string): ValidationResult {
  for (const item of review.acceptanceCoverage) {
    for (const evidence of item.evidence) {
      const path = resolve(cwd, evidence.file);
      if (!existsSync(path)) {
        return { ok: false, reason: `evidence file does not exist: ${evidence.file}` };
      }
      if (evidence.lineEnd < evidence.lineStart) {
        return { ok: false, reason: `invalid evidence range: ${evidence.file}:${evidence.lineStart}-${evidence.lineEnd}` };
      }
      const lineCount = readFileSync(path, "utf8").split("\n").length;
      if (evidence.lineEnd > lineCount) {
        return { ok: false, reason: `evidence range exceeds file length: ${evidence.file}:${evidence.lineStart}-${evidence.lineEnd}` };
      }
    }
  }

  return { ok: true };
}

async function reviewStep(spec: Spec, cwd: string) {
  return runStep({
    name: "review",
    cwd,
    allowedTools: ["Read", "Grep", "Glob", "Bash"],
    systemPrompt: "Map every acceptance criterion to concrete evidence in the diff. Block on security or correctness issues.",
    prompt: `
Spec:
${JSON.stringify(spec, null, 2)}

Run \`git diff\`. For each acceptance criterion, cite the file and line range that proves it.
Output JSON matching the review schema.
    `.trim(),
    parse: (raw) => ReviewSchema.parse(JSON.parse(extractJson(raw))),
    validate: (review) => {
      const uncovered = review.acceptanceCoverage.filter(c => !c.covered);
      if (uncovered.length) return { ok: false, reason: `uncovered: ${uncovered.map(c => c.criterion).join("; ")}` };

      const evidence = validateEvidenceLocations(review, cwd);
      if (!evidence.ok) return evidence;

      const blockers = review.findings.filter(f => f.severity === "blocker");
      if (blockers.length) return { ok: false, reason: `${blockers.length} blocking findings` };

      return { ok: true };
    },
  });
}

// Workflow orchestrator

export async function contextSpineWorkflow(specPath: string, cwd: string) {
  const spec = SpecSchema.parse(JSON.parse(readFileSync(specPath, "utf8")));

  const plan = await planStep(spec, cwd);
  const impl = await implementStep(spec, plan.output, cwd);
  const tests = await testStep(spec, cwd);
  const review = await reviewStep(spec, cwd);

  const summary = {
    spec: spec.id,
    plan: plan.output,
    implementation: impl.output,
    tests: tests.output,
    review: review.output,
    totalTokens: plan.tokensUsed + impl.tokensUsed + tests.tokensUsed + review.tokensUsed,
    totalMs: plan.durationMs + impl.durationMs + tests.durationMs + review.durationMs,
  };

  mkdirSync(`${cwd}/.spine`, { recursive: true });
  writeFileSync(`${cwd}/.spine/${spec.id}-result.json`, JSON.stringify(summary, null, 2));
  return summary;
}

function extractJson(raw: string): string {
  const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (match ? match[1] : raw).trim();
}

async function main() {
  const [, , specPath, repoPath] = process.argv;
  if (!specPath || !repoPath) {
    console.error("Usage: tsx workflow.ts <spec.json> <repo-path>");
    process.exitCode = 1;
    return;
  }

  const result = await contextSpineWorkflow(specPath, repoPath);
  console.log(JSON.stringify(result, null, 2));
}

const isDirectRun = process.argv[1] === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
