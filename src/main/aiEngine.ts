/**
 * AIEngine — the central runtime that sits between the IDE, the model router
 * and the sub-agents. It owns three jobs:
 *
 * - Context assembly: one canonical builder that composes workspace memory,
 *   auto-generated project context (.purple/purple.md), the security summary
 *   and file context into a consistently ordered prompt block, so every role
 *   sees the same picture of the project.
 * - Output hygiene: every model response passes through a sanitizer that
 *   redacts credential-like strings before the content is parsed, written to
 *   disk, or shown in chat — so a hallucinated or echoed secret never lands
 *   in the workspace.
 * - Usage accounting: per-role token ledger (estimated from payload size
 *   when a provider does not report usage) exposed to the UI.
 */

import { securityManager } from './securityManager.js';

export interface UsageEntry {
  at: string;
  role: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  estimated: boolean;
}

export interface RoleUsage {
  calls: number;
  tokensIn: number;
  tokensOut: number;
}

export interface AiEngineStats {
  totalCalls: number;
  tokensIn: number;
  tokensOut: number;
  sanitizedOutputs: number;
  byRole: Record<string, RoleUsage>;
  recent: UsageEntry[];
}

export interface SanitizeResult {
  text: string;
  redacted: number;
}

export interface EngineContextInput {
  role: string;
  memoryContext?: string;
  projectContext?: string;
  fileContext?: string;
  skills?: string;
  extra?: string;
}

const MAX_RECENT = 60;

export class AiEngine {
  private usage: UsageEntry[] = [];
  private byRole: Record<string, RoleUsage> = {};
  private totalCalls = 0;
  private tokensIn = 0;
  private tokensOut = 0;
  private sanitizedOutputs = 0;

  /** Rough token estimate (~4 chars per token) for payloads without usage data. */
  estimateTokens(text: string): number {
    return Math.max(1, Math.ceil(text.length / 4));
  }

  recordUsage(role: string, model: string, tokensIn: number, tokensOut: number, estimated = false) {
    const entry: UsageEntry = {
      at: new Date().toISOString(), role, model, tokensIn, tokensOut, estimated,
    };
    this.usage.push(entry);
    if (this.usage.length > MAX_RECENT) this.usage = this.usage.slice(-MAX_RECENT);
    this.totalCalls++;
    this.tokensIn += tokensIn;
    this.tokensOut += tokensOut;
    const bucket = (this.byRole[role] ??= { calls: 0, tokensIn: 0, tokensOut: 0 });
    bucket.calls++;
    bucket.tokensIn += tokensIn;
    bucket.tokensOut += tokensOut;
  }

  getStats(): AiEngineStats {
    return {
      totalCalls: this.totalCalls,
      tokensIn: this.tokensIn,
      tokensOut: this.tokensOut,
      sanitizedOutputs: this.sanitizedOutputs,
      byRole: JSON.parse(JSON.stringify(this.byRole)),
      recent: [...this.usage].reverse(),
    };
  }

  /**
   * Canonical context block. Ordering is deliberate: role → project context
   * (structure) → memory (history) → security (guard rails) → files (task
   * input), so models read identity before detail.
   */
  buildContext({ role, memoryContext, projectContext, fileContext, skills, extra }: EngineContextInput): string {
    const securityContext = securityManager.readForPrompt(1200);
    const blocks = [
      `## Role\nYou operate as the "${role}" agent inside Purple IDE.`,
      projectContext ? `## Project context\n${projectContext}` : null,
      memoryContext ? `## Workspace memory\n${memoryContext}` : null,
      securityContext ? `## Security guard rails\n${securityContext}` : null,
      skills ? `## Skills\n${skills}` : null,
      fileContext ? `## Relevant files\n${fileContext}` : null,
      extra || null,
    ].filter(Boolean);
    return blocks.join('\n\n');
  }

  /**
   * Redact credential-like substrings from model output. Only unambiguous
   * token shapes are rewritten (never plain variable assignments), so normal
   * code passes through untouched.
   */
  sanitizeOutput(text: string): SanitizeResult {
    let redacted = 0;
    let out = text;
    const rules: [RegExp, string][] = [
      [/\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED:anthropic-key]'],
      [/\bsk-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED:openai-key]'],
      [/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g, '[REDACTED:github-token]'],
      [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED:aws-key]'],
      [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED:google-key]'],
      [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED:slack-token]'],
      [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED:private-key]'],
    ];
    for (const [re, replacement] of rules) {
      out = out.replace(re, () => {
        redacted++;
        return replacement;
      });
    }
    if (redacted > 0) this.sanitizedOutputs++;
    return { text: out, redacted };
  }
}

export const aiEngine = new AiEngine();
