import { modelRouter } from './modelRouter.js';
import type { ChatMessage } from './modelRouter.js';
import { memoryManager } from './memoryManager.js';
import { PLANNER_SYSTEM_PROMPT, PLANNER_TOOLS } from './roles/planner.js';
import { FRONTEND_SYSTEM_PROMPT, FRONTEND_TOOLS } from './roles/frontend.js';
import { BACKEND_SYSTEM_PROMPT, BACKEND_TOOLS } from './roles/backend.js';
import { DATABASE_SYSTEM_PROMPT, DATABASE_TOOLS } from './roles/database.js';
import { DEBUGGER_SYSTEM_PROMPT, DEBUGGER_TOOLS } from './roles/debugger.js';
import { ARCHITECT_SYSTEM_PROMPT, ARCHITECT_TOOLS } from './roles/architect.js';
import { TESTER_SYSTEM_PROMPT, TESTER_TOOLS } from './roles/tester.js';
import { REVIEWER_SYSTEM_PROMPT, REVIEWER_TOOLS } from './roles/reviewer.js';
import { SECURITY_SYSTEM_PROMPT, SECURITY_TOOLS } from './roles/security.js';
import { DEVOPS_SYSTEM_PROMPT, DEVOPS_TOOLS } from './roles/devops.js';
import { DOCS_SYSTEM_PROMPT, DOCS_TOOLS } from './roles/docs.js';
import { projectContext } from '../projectContext.js';
import { securityManager } from '../securityManager.js';
import { aiEngine } from '../aiEngine.js';
import { skillsManager } from '../skillsManager.js';
import { executeTool } from '../toolExecutor.js';
import type { ToolCall } from '../toolParser.js';
import { extractToolCalls } from '../toolParser.js';
import { applyUnifiedDiff, extractPatch } from './patchEngine.js';
import { BrowserWindow } from 'electron';
import fs from 'fs';
import path from 'path';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AgentRole =
  | 'planner' | 'architect' | 'frontend' | 'backend' | 'database'
  | 'debugger' | 'tester' | 'reviewer' | 'security' | 'devops' | 'docs';

const VALID_ROLES: ReadonlySet<string> = new Set<AgentRole>([
  'planner', 'architect', 'frontend', 'backend', 'database',
  'debugger', 'tester', 'reviewer', 'security', 'devops', 'docs',
]);
export type AgentMode = 'vibe' | 'plan' | 'ask' | 'edit' | 'review' | 'debug';
export type TaskStatus = 'pending' | 'running' | 'done' | 'failed';

export interface Task {
  id: string;
  role: AgentRole;
  description: string;
  dependencies: string[];
  expectedFiles: string[];
  status: TaskStatus;
  assignee?: string;
  summary?: string;
}

export interface OrchestratorStatus {
  running: boolean;
  mode: AgentMode;
  tasks: Task[];
  activeAgent: AgentRole | null;
}

interface PersistedRun {
  goal: string;
  mode: AgentMode;
  tasks: Task[];
  savedAt: string;
}

export interface ResumableRunSummary {
  goal: string;
  total: number;
  done: number;
  failed: number;
  savedAt: string;
}

const RUN_CHECKPOINT_DEBOUNCE_MS = 1500;

const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'apply_patch', 'delete_file']);
const MAX_TOOL_ITERATIONS = 8;
const MAX_REVIEW_PASSES = 2;
const MAX_REVIEW_FINDINGS = 4;
const MAX_REVIEW_FILES = 6;
const APPROVAL_TIMEOUT_MS = 120_000;
const THOUGHT_EMIT_INTERVAL_MS = 350;

export class BudgetExceededError extends Error {
  constructor(public readonly spent: number, public readonly budget: number) {
    super(`Token budget exceeded (${spent.toLocaleString()} > ${budget.toLocaleString()}). Increase it in Settings → AI.`);
    this.name = 'BudgetExceededError';
  }
}

export interface RunUsage {
  calls: number;
  tokensIn: number;
  tokensOut: number;
}

export interface RunEstimate {
  estTasks: number;
  estCalls: number;
  estTokens: number;
  budgetTokens: number;
  overBudget: boolean;
}

interface RolePrompt {
  prompt: string;
  tools: string[];
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

export class AgentOrchestrator {
  private tasks: Task[] = [];
  private running = false;
  private mode: AgentMode = 'vibe';
  private mainWindow: BrowserWindow | null = null;
  private activeAgent: AgentRole | null = null;
  private abortController: AbortController | null = null;
  private generation = 0;
  private pendingApprovals = new Map<string, (approved: boolean) => void>();
  private lastThoughtEmit = 0;
  private workspaceRoot: string | null = null;
  private goal = '';
  private checkpointTimer: ReturnType<typeof setTimeout> | null = null;
  private touchedFiles = new Set<string>();
  private budgetTokens = 0;
  private runStartUsage: RunUsage = { calls: 0, tokensIn: 0, tokensOut: 0 };

  // ----------------------------- Run persistence ---------------------------

  private runFilePath(): string | null {
    return this.workspaceRoot ? path.join(this.workspaceRoot, '.purple', 'run.json') : null;
  }

  private snapshot(): PersistedRun {
    return {
      goal: this.goal,
      mode: this.mode,
      tasks: this.tasks.map(t => ({
        ...t,
        status: t.status === 'running' ? ('pending' as TaskStatus) : t.status,
      })),
      savedAt: new Date().toISOString(),
    };
  }

  /** Debounced checkpoint after every plan/task update so runs survive restarts. */
  private scheduleCheckpoint() {
    const file = this.runFilePath();
    if (!file) return;
    if (this.checkpointTimer) clearTimeout(this.checkpointTimer);
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = null;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(this.snapshot(), null, 2), 'utf-8');
      } catch {}
    }, RUN_CHECKPOINT_DEBOUNCE_MS);
  }

  private clearCheckpoint() {
    const file = this.runFilePath();
    if (this.checkpointTimer) { clearTimeout(this.checkpointTimer); this.checkpointTimer = null; }
    try { if (file && fs.existsSync(file)) fs.unlinkSync(file); } catch {}
  }

  getResumableRun(root: string): ResumableRunSummary | null {
    try {
      const file = path.join(root, '.purple', 'run.json');
      if (!fs.existsSync(file)) return null;
      const run = JSON.parse(fs.readFileSync(file, 'utf-8')) as PersistedRun;
      if (!run || !Array.isArray(run.tasks) || run.tasks.length === 0 || typeof run.goal !== 'string') return null;
      const done = run.tasks.filter(t => t.status === 'done').length;
      const failed = run.tasks.filter(t => t.status === 'failed').length;
      if (done + failed >= run.tasks.length) return null;
      return { goal: run.goal, total: run.tasks.length, done, failed, savedAt: run.savedAt };
    } catch {
      return null;
    }
  }

  async resumeRun(root: string): Promise<{ success: boolean; error?: string }> {
    if (this.running) return { success: false, error: 'A run is already in progress' };
    try {
      const file = path.join(root, '.purple', 'run.json');
      const run = JSON.parse(fs.readFileSync(file, 'utf-8')) as PersistedRun;
      if (!run || !Array.isArray(run.tasks) || run.tasks.length === 0) {
        return { success: false, error: 'No resumable run found' };
      }
      this.workspaceRoot = root;
      this.goal = run.goal;
      this.mode = run.mode ?? 'vibe';
      this.touchedFiles = new Set();
      this.runStartUsage = this.snapshotEngineUsage();
      this.tasks = run.tasks.map(t => ({
        ...t,
        status: t.status === 'running' || !VALID_ROLES.has(t.role) ? ('pending' as TaskStatus) : t.status,
        role: (VALID_ROLES.has(t.role) ? t.role : 'backend') as AgentRole,
      }));
      memoryManager.setWorkspace(root);
      projectContext.setWorkspace(root);
      securityManager.setWorkspace(root);
      this.emit('agent:task-start', { phase: 'planned', tasks: this.tasks, resumed: true });
      void this.execute();
      return { success: true };
    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  }

  setMainWindow(win: BrowserWindow) {
    this.mainWindow = win;
    modelRouter.setMainWindow(win);
  }

  private emit(event: string, data: unknown) {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(event, data);
    }
  }

  private thought(agent: string, message: string) {
    const now = Date.now();
    if (now - this.lastThoughtEmit < THOUGHT_EMIT_INTERVAL_MS) return;
    this.lastThoughtEmit = now;
    this.emit('agent:thought-stream', { agent, thought: message.slice(0, 400), ts: now });
  }

  private thoughtDelta(agent: string, full: string) {
    // Emit a rolling "current reasoning" preview, throttled
    this.thought(agent, full.slice(-300));
  }

  // ------------------------------- Control ---------------------------------

  setMode(mode: AgentMode) {
    this.mode = mode;
    this.emit('agent:mode-changed', { mode });
  }

  getMode(): AgentMode {
    return this.mode;
  }

  getStatus(): OrchestratorStatus {
    return { running: this.running, mode: this.mode, tasks: this.tasks, activeAgent: this.activeAgent };
  }

  getTasks(): Task[] {
    return this.tasks;
  }

  /** Max tokens for one run (in + out); 0 disables the guard. */
  setBudget(maxTokens: number) {
    this.budgetTokens = Number.isFinite(maxTokens) && maxTokens > 0 ? Math.floor(maxTokens) : 0;
  }

  getBudget(): number {
    return this.budgetTokens;
  }

  private snapshotEngineUsage(): RunUsage {
    const stats = aiEngine.getStats();
    return { calls: stats.totalCalls, tokensIn: stats.tokensIn, tokensOut: stats.tokensOut };
  }

  /** Tokens spent since the current run started (plan or resume). */
  getRunUsage(): RunUsage {
    const stats = aiEngine.getStats();
    return {
      calls: Math.max(0, stats.totalCalls - this.runStartUsage.calls),
      tokensIn: Math.max(0, stats.tokensIn - this.runStartUsage.tokensIn),
      tokensOut: Math.max(0, stats.tokensOut - this.runStartUsage.tokensOut),
    };
  }

  private assertBudget(estimatedNextTokens: number) {
    if (!this.budgetTokens) return;
    const used = this.getRunUsage();
    const projected = used.tokensIn + used.tokensOut + estimatedNextTokens;
    if (projected > this.budgetTokens) {
      throw new BudgetExceededError(projected, this.budgetTokens);
    }
  }

  private runUsagePayload(): RunUsage & { budget: number } {
    return { ...this.getRunUsage(), budget: this.budgetTokens };
  }

  /**
   * Pre-launch estimate without any model call: sizes the task count from the
   * goal, sizes context from purple.md + memory, and prices a typical run
   * (planning call + ~3 tool iterations per task).
   */
  estimateRun(goal: string, workspaceRoot: string): RunEstimate {
    const goalWords = goal.trim().split(/\s+/).filter(Boolean).length;
    const estTasks = Math.min(8, Math.max(2, Math.round(goalWords / 3) || 2));
    let contextChars = 0;
    try {
      memoryManager.setWorkspace(workspaceRoot);
      projectContext.setWorkspace(workspaceRoot);
      contextChars += (projectContext.readForPrompt(4000) || '').length;
      contextChars += (memoryManager.getContextForPrompt(4000) || '').length;
    } catch {}
    const contextTokens = Math.ceil(contextChars / 4);
    const perTaskTokens = Math.ceil(contextTokens / 2) + 3 * (1500 + 1200);
    const estTokens = contextTokens + 2500 + estTasks * perTaskTokens;
    const estCalls = estTasks * 3 + 1;
    return {
      estTasks,
      estCalls,
      estTokens,
      budgetTokens: this.budgetTokens,
      overBudget: this.budgetTokens > 0 && estTokens > this.budgetTokens,
    };
  }

  stop() {
    this.generation++;
    this.running = false;
    this.activeAgent = null;
    try { this.abortController?.abort(); } catch {}
    for (const [id, resolve] of this.pendingApprovals) {
      resolve(false);
      this.pendingApprovals.delete(id);
    }
    this.emit('agent:complete', { tasks: this.tasks, cancelled: true });
  }

  resolveApproval(requestId: string, approved: boolean) {
    const resolve = this.pendingApprovals.get(requestId);
    if (resolve) {
      this.pendingApprovals.delete(requestId);
      resolve(approved);
    }
  }

  // ------------------------------- Planning --------------------------------

  async plan(goal: string, workspaceRoot: string): Promise<Task[]> {
    memoryManager.setWorkspace(workspaceRoot);
    this.workspaceRoot = workspaceRoot;
    this.goal = goal;
    this.touchedFiles = new Set();
    projectContext.setWorkspace(workspaceRoot);
    securityManager.setWorkspace(workspaceRoot);
    skillsManager.setWorkspace(workspaceRoot);
    this.runStartUsage = this.snapshotEngineUsage();
    const memoryContext = memoryManager.getContextForPrompt(4000);
    const purpleContext = projectContext.readForPrompt(4000);
    const skillsContext = skillsManager.readForPrompt(goal);

    this.emit('agent:task-start', { phase: 'planning' });
    this.thought('Planner', 'Analyzing objective and creating task DAG...');

    const messages: ChatMessage[] = [
      { role: 'system', content: PLANNER_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `Goal: ${goal}\n\n${aiEngine.buildContext({
          role: 'planner',
          memoryContext: memoryContext || '(empty workspace — new project)',
          projectContext: purpleContext || '(not generated yet)',
          skills: skillsContext || undefined,
        })}\n\nCreate the task DAG JSON.`,
      },
    ];

    this.abortController = new AbortController();
    const promptTokens = aiEngine.estimateTokens(messages.map(m => m.content).join('\n'));
    this.assertBudget(promptTokens + 4096);
    const response = await modelRouter.chatStream(messages, {
      temperature: 0.2,
      maxTokens: 4096,
      signal: this.abortController.signal,
    }, {
      onDelta: (_d, full) => this.thoughtDelta('Planner', full),
    });
    aiEngine.recordUsage('planner', response.model ?? 'unknown', promptTokens, aiEngine.estimateTokens(response.content));

    const tasks = this.parseTaskDag(aiEngine.sanitizeOutput(response.content).text);
    this.tasks = tasks;
    memoryManager.updateTaskQueue(tasks);
    memoryManager.recordArchitectureFromPlan(goal, tasks);
    projectContext.notePlan(goal, tasks.length);
    this.scheduleCheckpoint();
    this.emit('agent:task-start', { phase: 'planned', tasks, usage: this.runUsagePayload() });
    return tasks;
  }

  private parseTaskDag(content: string): Task[] {
    // Find the outermost JSON object containing "tasks"
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return [];
    let parsed: any;
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      // Tolerate trailing commas
      try {
        parsed = JSON.parse(jsonMatch[0].replace(/,\s*([}\]])/g, '$1'));
      } catch {
        return [];
      }
    }
    if (!Array.isArray(parsed.tasks)) return [];
    return parsed.tasks
      .filter((t: any) => t && typeof t.description === 'string')
      .map((t: any, i: number) => ({
        id: typeof t.id === 'string' && t.id ? t.id : `task-${i + 1}`,
        role: VALID_ROLES.has(t.role) ? t.role : 'backend',
        description: String(t.description),
        dependencies: Array.isArray(t.dependencies) ? t.dependencies.map(String) : [],
        expectedFiles: Array.isArray(t.expectedFiles) ? t.expectedFiles.map(String) : [],
        status: 'pending' as TaskStatus,
      }));
  }

  // ------------------------------- Execution -------------------------------

  async execute(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const myGeneration = ++this.generation;
    this.abortController = new AbortController();

    try {
      await this.runScheduler(myGeneration);
      if (this.running && this.generation === myGeneration) {
        await this.reviewLoop(myGeneration);
      }
    } finally {
      if (this.generation === myGeneration) {
        this.running = false;
        this.activeAgent = null;
        memoryManager.updateTaskQueue(this.tasks);
        const allSettled = this.tasks.every(t => t.status === 'done' || t.status === 'failed');
        if (allSettled && this.tasks.every(t => t.status === 'done')) this.clearCheckpoint();
        else this.scheduleCheckpoint();
        this.emit('agent:complete', { tasks: this.tasks, usage: this.runUsagePayload() });
      }
    }
  }

  /** Scheduling loop: runs every pending task whose dependencies are done. */
  private async runScheduler(myGeneration: number): Promise<void> {
    while (this.running && this.generation === myGeneration) {
      const ready = this.tasks.filter(t =>
        t.status === 'pending' &&
        t.dependencies.every(dep => this.tasks.find(d => d.id === dep)?.status === 'done')
      );

      if (ready.length === 0) {
        const unfinished = this.tasks.some(t => t.status === 'pending' || t.status === 'running');
        if (!unfinished) break;
        await new Promise(r => setTimeout(r, 500));
        continue;
      }

      for (const task of ready) {
        if (!this.running || this.generation !== myGeneration) break;
        await this.executeTask(task);
      }
    }
  }

  // ----------------------------- Review loop -------------------------------

  /**
   * After all tasks finish, re-review the files the run touched with the
   * reviewer role. Actionable findings spawn fix tasks and the scheduler runs
   * again; clean reviews end the loop. At most MAX_REVIEW_PASSES iterations.
   */
  private async reviewLoop(myGeneration: number): Promise<void> {
    for (let pass = 1; pass <= MAX_REVIEW_PASSES; pass++) {
      if (!this.running || this.generation !== myGeneration) return;
      if (!this.tasks.every(t => t.status === 'done')) return;
      if (this.touchedFiles.size === 0) return;

      const findings = await this.reviewOnce(pass);
      this.emit('agent:review-pass', { pass, findings, usage: this.runUsagePayload() });

      if (findings.length === 0) {
        this.thought('Reviewer', `Review pass ${pass}: no issues found`);
        return;
      }

      this.thought('Reviewer', `Review pass ${pass}: ${findings.length} finding(s), spawning fixes`);
      for (const finding of findings) {
        this.tasks.push({
          id: `fix-r${pass}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          role: this.roleForFile(finding.file),
          description: `Fix review finding in ${finding.file}${finding.line ? `:${finding.line}` : ''}: ${finding.issue}`,
          dependencies: [],
          expectedFiles: [finding.file],
          status: 'pending',
        });
      }
      memoryManager.updateTaskQueue(this.tasks);
      this.scheduleCheckpoint();
      await this.runScheduler(myGeneration);
    }
  }

  private async reviewOnce(pass: number): Promise<{ file: string; line?: number; issue: string }[]> {
    const files = [...this.touchedFiles].slice(0, MAX_REVIEW_FILES);
    const fileBlocks: string[] = [];
    for (const rel of files) {
      try {
        const full = path.join(this.workspaceRoot || '', rel);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          const content = fs.readFileSync(full, 'utf-8');
          fileBlocks.push(`--- ${rel} (${content.split('\n').length} lines) ---\n${content.slice(0, 3500)}`);
        }
      } catch {}
    }
    if (fileBlocks.length === 0) return [];

    const messages: ChatMessage[] = [
      { role: 'system', content: REVIEWER_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `Run goal: ${this.goal}\n\nThe run just modified these files. Review them for correctness, security and consistency issues that must be fixed before this work is complete.\n\n${aiEngine.buildContext({
          role: 'reviewer',
          projectContext: projectContext.readForPrompt(2500) || '(none)',
        })}\n\n${fileBlocks.join('\n\n')}\n\nRespond with ONLY a JSON object, no prose:\n{"findings":[{"file":"<relative path>","line":<number|null>,"severity":"high"|"medium"|"low","issue":"<what is wrong and how to fix it>"}]}\nUse an empty findings array if the files are good.`,
      },
    ];

    try {
      const promptTokens = aiEngine.estimateTokens(messages.map(m => m.content).join('\n'));
      this.assertBudget(promptTokens + 2048);
      const response = await modelRouter.chatStream(messages, {
        temperature: 0.1,
        maxTokens: 2048,
        signal: this.abortController?.signal,
      }, {
        onDelta: (_d, full) => this.thoughtDelta('Reviewer', full),
      });
      aiEngine.recordUsage('reviewer', response.model ?? 'unknown', promptTokens, aiEngine.estimateTokens(response.content));
      return this.parseFindings(aiEngine.sanitizeOutput(response.content).text);
    } catch (error: any) {
      if (error instanceof BudgetExceededError) throw error;
      this.thought('Reviewer', `Review pass ${pass} could not complete: ${String(error?.message || error).slice(0, 160)}`);
      return [];
    }
  }

  private parseFindings(content: string): { file: string; line?: number; issue: string }[] {
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return [];
    let parsed: any;
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch {
      try {
        parsed = JSON.parse(jsonMatch[0].replace(/,\s*([}\]])/g, '$1'));
      } catch {
        return [];
      }
    }
    if (!Array.isArray(parsed.findings)) return [];
    return parsed.findings
      .filter((f: any) => f && typeof f.issue === 'string' && typeof f.file === 'string')
      .slice(0, MAX_REVIEW_FINDINGS)
      .map((f: any) => ({
        file: String(f.file),
        line: typeof f.line === 'number' ? f.line : undefined,
        issue: String(f.issue).slice(0, 500),
      }));
  }

  private roleForFile(rel: string): AgentRole {
    const ext = path.extname(rel).toLowerCase();
    if (['.tsx', '.jsx', '.css', '.scss', '.html', '.vue', '.svelte'].includes(ext)) return 'frontend';
    if (['.sql', '.prisma'].includes(ext)) return 'database';
    if (['.py', '.go', '.rs', '.java', '.rb', '.php'].includes(ext)) return 'backend';
    if (['.yaml', '.yml'].includes(ext)) return 'devops';
    if (['.md'].includes(ext)) return 'docs';
    return rel.includes('test') || rel.includes('spec') ? 'tester' : 'backend';
  }

  private async executeTask(task: Task) {
    task.status = 'running';
    task.assignee = task.role;
    this.activeAgent = task.role;
    memoryManager.updateTaskQueue(this.tasks);
    this.emit('agent:task-start', { task, usage: this.runUsagePayload() });

    const role = this.rolePrompt(task.role);
    const history: ChatMessage[] = [];
    let failureOutput: string | null = null;

    try {
      for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
        if (!this.running) throw new Error('Cancelled');

        const messages = this.buildTaskMessages(task, role.prompt, history);
        this.thought(task.role, iteration === 0 ? `Starting: ${task.description.slice(0, 120)}` : 'Continuing...');

        const promptTokens = aiEngine.estimateTokens(messages.map(m => m.content).join('\n'));
        this.assertBudget(promptTokens + 4096);
        const response = await modelRouter.chatStream(messages, {
          temperature: task.role === 'planner' ? 0.2 : 0.3,
          maxTokens: 4096,
          signal: this.abortController?.signal,
          tools: role.tools,
        }, {
          onDelta: (_d, full) => this.thoughtDelta(task.role, full),
        });
        aiEngine.recordUsage(task.role, response.model ?? 'unknown', promptTokens, aiEngine.estimateTokens(response.content));
        const sanitized = aiEngine.sanitizeOutput(response.content);

        history.push({ role: 'assistant', content: sanitized.text });
        this.emit('agent:thought-stream', { agent: task.role, thought: sanitized.text.slice(0, 2000), final: true, iteration });

        // Prefer provider-native tool calls; fall back to text-embedded JSON.
        const nativeCalls: ToolCall[] = (response.toolCalls ?? []).map(tc => ({
          tool: tc.name,
          arguments: tc.arguments,
        })).filter(tc => role.tools.includes(tc.tool));
        // apply_patch embedded as a ```diff block without JSON wrapper
        const embedded = nativeCalls.length ? null : this.tryEmbeddedPatch(sanitized.text);
        const parsedCalls = nativeCalls.length ? nativeCalls : extractToolCalls(sanitized.text);
        const allowed = new Set(role.tools);
        const toolCalls: ToolCall[] = embedded
          ? [embedded, ...parsedCalls.filter(c => c.tool !== 'apply_patch' && allowed.has(c.tool))]
          : parsedCalls.filter(c => allowed.has(c.tool));

        if (toolCalls.length === 0) {
          task.summary = sanitized.text.slice(0, 2000);
          task.status = 'done';
          this.recordTaskMemory(task, sanitized.text);
          this.thought(task.role, 'Task completed');
          break;
        }

        for (const call of toolCalls) {
          if (!this.running) throw new Error('Cancelled');
          const result = await this.runToolWithGate(task, call);
          history.push({ role: 'user', content: `TOOL RESULT (${call.tool}):\n${result}` });
          if (call.tool === 'run_code') {
            const failure = this.extractFailure(result);
            if (failure) failureOutput = failure;
          }
        }

        if (failureOutput) break; // hand off to debugger
      }

      if (task.status === 'running') {
        task.status = failureOutput ? 'failed' : 'done';
        if (task.status === 'done' && !task.summary) task.summary = 'Completed (iteration limit reached)';
      }
    } catch (error: any) {
      task.status = 'failed';
      task.summary = error?.message;
      failureOutput = failureOutput || error?.message || 'Unknown error';
      this.thought(task.role, `Error: ${(failureOutput || 'unknown error').slice(0, 200)}`);
      if (error instanceof BudgetExceededError) {
        this.running = false;
        this.emit('agent:thought-stream', {
          agent: task.role,
          thought: `Run stopped: ${error.message}`,
          final: true,
        });
      }
    }

    memoryManager.updateTaskQueue(this.tasks);
    projectContext.noteTask(task.role, task.description, task.status, task.summary);
    this.scheduleCheckpoint();
    this.emit('agent:task-update', { task, usage: this.runUsagePayload() });

    if (task.status === 'failed' && task.role !== 'debugger') {
      await this.triggerDebugger(task, failureOutput || task.summary || 'Unknown failure');
    }
    this.activeAgent = null;
  }

  private buildTaskMessages(task: Task, systemPrompt: string, history: ChatMessage[]): ChatMessage[] {
    const memoryContext = memoryManager.getContextForPrompt(4000);
    const purpleContext = projectContext.readForPrompt(4000);
    const skillsContext = skillsManager.readForPrompt(`${this.goal} ${task.description} ${task.expectedFiles.join(' ')}`);
    const fileContext = this.describeExpectedFiles(task);
    const contextBlock = aiEngine.buildContext({
      role: task.role,
      memoryContext: memoryContext || '(none)',
      projectContext: purpleContext || '(none)',
      skills: skillsContext || undefined,
      fileContext,
    });
    return [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `Task (${task.id}): ${task.description}\nExpected files: ${task.expectedFiles.join(', ') || '(decide based on the task)'}\nMode: ${this.mode}\n\n${contextBlock}`,
      },
      ...history,
    ];
  }

  private describeExpectedFiles(task: Task): string {
    if (!this.workspaceRoot) return '(no workspace open)';
    const parts: string[] = [];
    for (const rel of task.expectedFiles.slice(0, 5)) {
      try {
        const full = path.isAbsolute(rel) ? rel : path.join(this.workspaceRoot, rel);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          const content = fs.readFileSync(full, 'utf-8');
          parts.push(`--- ${rel} (exists, ${content.split('\n').length} lines) ---\n${content.slice(0, 4000)}`);
        } else {
          parts.push(`--- ${rel} (does not exist yet) ---`);
        }
      } catch {}
    }
    return parts.join('\n\n') || '(no expected files listed)';
  }

  // ------------------------------- Tools & gates ---------------------------

  private rolePrompt(role: AgentRole): RolePrompt {
    switch (role) {
      case 'frontend': return { prompt: FRONTEND_SYSTEM_PROMPT, tools: FRONTEND_TOOLS };
      case 'backend': return { prompt: BACKEND_SYSTEM_PROMPT, tools: BACKEND_TOOLS };
      case 'database': return { prompt: DATABASE_SYSTEM_PROMPT, tools: DATABASE_TOOLS };
      case 'debugger': return { prompt: DEBUGGER_SYSTEM_PROMPT, tools: DEBUGGER_TOOLS };
      case 'architect': return { prompt: ARCHITECT_SYSTEM_PROMPT, tools: ARCHITECT_TOOLS };
      case 'tester': return { prompt: TESTER_SYSTEM_PROMPT, tools: TESTER_TOOLS };
      case 'reviewer': return { prompt: REVIEWER_SYSTEM_PROMPT, tools: REVIEWER_TOOLS };
      case 'security': return { prompt: SECURITY_SYSTEM_PROMPT, tools: SECURITY_TOOLS };
      case 'devops': return { prompt: DEVOPS_SYSTEM_PROMPT, tools: DEVOPS_TOOLS };
      case 'docs': return { prompt: DOCS_SYSTEM_PROMPT, tools: DOCS_TOOLS };
      default: return { prompt: PLANNER_SYSTEM_PROMPT, tools: PLANNER_TOOLS };
    }
  }

  private tryEmbeddedPatch(content: string): ToolCall | null {
    const diffText = extractPatch(content);
    if (!diffText || !diffText.includes('@@')) return null;
    // Heuristic: find a target path mentioned near the diff
    const pathMatch = content.match(/(?:path|file|File)[:\s`]+([\w./\\-]+\.\w{1,5})/) ||
                      content.match(/([\w./\\-]+\.(?:ts|tsx|js|jsx|py|css|html|json|sql|prisma|go|rs))/);
    const target = pathMatch?.[1];
    if (!target) return null;
    return { tool: 'apply_patch', arguments: { path: target, diff: diffText } };
  }

  private async runToolWithGate(task: Task, call: ToolCall): Promise<string> {
    const role = this.rolePrompt(task.role);

    this.emit('agent:tool-call', {
      agent: task.role, tool: call.tool, args: call.arguments, taskId: task.id,
    });

    if (!role.tools.includes(call.tool)) {
      const msg = `Tool "${call.tool}" is not permitted for role "${task.role}"`;
      this.emit('agent:tool-result', { agent: task.role, tool: call.tool, ok: false, result: msg });
      return `ERROR: ${msg}`;
    }

    if (WRITE_TOOLS.has(call.tool) && this.mode !== 'vibe') {
      const approved = await this.requestApproval(call);
      if (!approved) {
        this.emit('agent:tool-result', { agent: task.role, tool: call.tool, ok: false, result: 'Denied by approval gate' });
        return 'ERROR: write operation denied by user. Ask for confirmation or explain what you need.';
      }
    }

    try {
      const root = this.workspaceRoot || '';
      const result = await executeTool(call, root);

      if (result.success && (call.tool === 'write_file' || call.tool === 'edit_file' || call.tool === 'apply_patch') && result.path) {
        const relPath = this.workspaceRoot && result.path.startsWith(this.workspaceRoot)
          ? path.relative(this.workspaceRoot, result.path) : result.path;
        projectContext.noteFileChanged(relPath);
        this.touchedFiles.add(relPath);
        this.emit('agent:file-changed', {
          path: result.path,
          diff: result.diff || [],
          type: call.tool === 'write_file' && !fs.existsSync(result.path) ? 'created' : 'edited',
          agent: task.role,
        });
        const content = fs.existsSync(result.path) ? fs.readFileSync(result.path, 'utf-8') : '';
        this.emit('file-written', {
          relativePath: this.workspaceRoot && result.path.startsWith(this.workspaceRoot)
            ? path.relative(this.workspaceRoot, result.path) : result.path,
          resolvedPath: result.path,
          content,
        });
      }

      const summary = this.summarizeToolResult(call.tool, result);
      this.emit('agent:tool-result', {
        agent: task.role, tool: call.tool, ok: result.success, result: summary.slice(0, 500),
      });
      return summary;
    } catch (error: any) {
      const msg = `ERROR: ${error?.message || error}`;
      this.emit('agent:tool-result', { agent: task.role, tool: call.tool, ok: false, result: msg });
      return msg;
    }
  }

  private async requestApproval(call: ToolCall): Promise<boolean> {
    const requestId = `approval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const targetPath = (call.arguments?.path as string) || '';
    let preview = '';
    try {
      if (this.workspaceRoot && targetPath) {
        const full = path.isAbsolute(targetPath) ? targetPath : path.join(this.workspaceRoot, targetPath);
        if (fs.existsSync(full) && call.tool === 'apply_patch') {
          const original = fs.readFileSync(full, 'utf-8');
          const patchResult = applyUnifiedDiff(original, (call.arguments?.diff as string) || '');
          preview = patchResult.success ? patchResult.content.slice(0, 4000) : ((call.arguments?.diff as string) || '').slice(0, 4000);
        } else if (call.tool === 'edit_file') {
          const old = fs.existsSync(full) ? fs.readFileSync(full, 'utf-8') : '';
          const idx = old.indexOf((call.arguments?.oldString as string) || '');
          preview = idx >= 0
            ? old.slice(Math.max(0, idx - 200), idx) + '<<<' + call.arguments?.oldString + '>>>' + call.arguments?.newString
            : (call.arguments?.newString as string || '').slice(0, 2000);
        } else if (call.tool === 'write_file') {
          preview = ((call.arguments?.content as string) || '').slice(0, 2000);
        }
      }
    } catch {}

    this.emit('agent:approval-request', {
      requestId, tool: call.tool, path: targetPath, preview,
    });

    const approved = await new Promise<boolean>(resolve => {
      this.pendingApprovals.set(requestId, resolve);
      setTimeout(() => {
        if (this.pendingApprovals.has(requestId)) {
          this.pendingApprovals.delete(requestId);
          resolve(false);
        }
      }, APPROVAL_TIMEOUT_MS);
    });
    this.emit('agent:approval-response', { requestId, approved });
    return approved;
  }

  private summarizeToolResult(tool: string, result: any): string {
    if (!result.success) return `Error: ${result.error || 'failed'}`;
    switch (tool) {
      case 'read_file': return `Content (${(result.content || '').split('\n').length} lines):\n${(result.content || '').slice(0, 6000)}`;
      case 'list_files': return `Entries:\n${(result.entries || []).map((e: any) => `${e.type === 'directory' ? '[dir] ' : ''}${e.name}`).join('\n')}`;
      case 'search_content': return `Matches:\n${(result.matches || []).slice(0, 30).map((m: any) => `${m.file}:${m.line}: ${m.text}`).join('\n')}`;
      case 'search_files': return `Files:\n${(result.files || []).slice(0, 50).join('\n')}`;
      case 'write_file': case 'edit_file': case 'apply_patch': return `Modified ${result.path}${result.status ? ` (${result.status})` : ''}`;
      case 'run_code': return `exit=${result.exitCode}\nSTDOUT:\n${(result.stdout || '(empty)').slice(0, 3000)}\nSTDERR:\n${(result.stderr || '(empty)').slice(0, 3000)}`;
      default: return JSON.stringify(result).slice(0, 2000);
    }
  }

  private extractFailure(toolResult: string): string | null {
    const m = toolResult.match(/exit=(\d+)\n[\s\S]*?STDERR:\n([\s\S]*?)(?:\nSTDOUT:|$)/);
    if (m && parseInt(m[1], 10) > 0 && m[2] && m[2] !== '(empty)') {
      return `exit code ${m[1]}: ${memoryManager.pruneAndSummarize(m[2], 1500)}`;
    }
    if (toolResult.startsWith('ERROR:')) return toolResult.slice(0, 1000);
    return null;
  }

  // ------------------------------- Debugger --------------------------------

  private async triggerDebugger(failedTask: Task, error: string) {
    const debugTask: Task = {
      id: `debug-${failedTask.id}-${Date.now().toString(36)}`,
      role: 'debugger',
      description: `Fix failure from task ${failedTask.id} (${failedTask.role}): ${failedTask.description}. Failure: ${error.slice(0, 800)}`,
      dependencies: [],
      expectedFiles: failedTask.expectedFiles,
      status: 'pending',
    };
    this.tasks.push(debugTask);
    memoryManager.addGotcha(error, 'Debugger agent investigating');
    memoryManager.updateTaskQueue(this.tasks);
    this.emit('agent:task-start', { task: debugTask, autoTriggered: true });
  }

  // ------------------------------- Memory ----------------------------------

  private recordTaskMemory(task: Task, finalText: string) {
    try {
      if (task.role === 'database') {
        memoryManager.updateEndpoints(finalText.slice(0, 1500));
      } else if (task.role === 'backend') {
        const endpoints = finalText.match(/(GET|POST|PUT|PATCH|DELETE)\s+\/[\w/:.-]+/g);
        if (endpoints?.length) {
          memoryManager.updateEndpoints(endpoints.slice(0, 20).join('\n'));
        }
      } else if (task.role === 'frontend' && task.summary) {
        // Architecture updates are recorded by the planner; frontends touch components only.
      }
    } catch {}
  }
}

export const agentOrchestrator = new AgentOrchestrator();
