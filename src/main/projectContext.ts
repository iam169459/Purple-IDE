import fs from 'fs';
import path from 'path';

/**
 * .purple/purple.md — the workspace's living context file.
 *
 * Written automatically into every opened workspace (like .vscode/ or
 * .claude/). Contains a generated project structure map, detected stack,
 * key-file summaries and a rolling activity log. Every sub-agent reads it
 * before planning or executing, and the IDE updates it after every task
 * and file change. Users can commit it, edit it, or git-ignore it.
 */

const DIR_NAME = '.purple';
const FILE_NAME = 'purple.md';

const TREE_IGNORE = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', '__pycache__',
  '.venv', 'venv', '.purple', 'target', '.next', '.cache', 'coverage',
  '.idea', '.gradle', 'bin', 'obj',
]);
const TREE_MAX_DEPTH = 3;
const TREE_MAX_ENTRIES = 350;
const ACTIVITY_MAX = 40;

export interface ActivityEntry {
  ts: number;
  kind: 'task' | 'file' | 'open' | 'plan';
  message: string;
}

export class ProjectContext {
  private root: string | null = null;
  private pending: NodeJS.Timeout | null = null;
  private activity: ActivityEntry[] = [];
  private lastTree = '';

  get contextPath(): string | null {
    return this.root ? path.join(this.root, DIR_NAME, FILE_NAME) : null;
  }

  setWorkspace(root: string | null) {
    this.root = root;
    this.activity = [];
    this.lastTree = '';
    if (root) this.rebuild('Workspace opened');
  }

  /** Read the current purple.md (for agents), trimmed to maxChars. */
  readForPrompt(maxChars = 4000): string {
    if (!this.contextPath) return '';
    try {
      if (!fs.existsSync(this.contextPath)) return '';
      return fs.readFileSync(this.contextPath, 'utf-8').slice(0, maxChars);
    } catch {
      return '';
    }
  }

  noteOpen(message: string) {
    this.push({ ts: Date.now(), kind: 'open', message });
  }

  notePlan(goal: string, taskCount: number) {
    this.push({
      ts: Date.now(), kind: 'plan',
      message: `Planned ${taskCount} task${taskCount === 1 ? '' : 's'} for goal: ${goal.slice(0, 120)}`,
    });
  }

  noteTask(role: string, description: string, status: string, summary?: string) {
    this.push({
      ts: Date.now(), kind: 'task',
      message: `[${role}] ${status}: ${description.slice(0, 140)}${summary ? ` — ${summary.slice(0, 160)}` : ''}`,
    });
  }

  noteFileChanged(relativePath: string) {
    if (relativePath.includes(DIR_NAME)) return;
    this.push({ ts: Date.now(), kind: 'file', message: `File changed: ${relativePath}` });
  }

  /** Debounced regeneration so bursts of writes produce one rebuild. */
  private push(entry: ActivityEntry) {
    this.activity.push(entry);
    if (this.activity.length > ACTIVITY_MAX * 2) {
      this.activity = this.activity.slice(-ACTIVITY_MAX);
    }
    if (this.pending) clearTimeout(this.pending);
    this.pending = setTimeout(() => {
      this.pending = null;
      this.rebuild();
    }, 900);
  }

  private rebuild(openMessage?: string) {
    if (!this.root) return;
    const dir = path.join(this.root, DIR_NAME);
    const file = path.join(dir, FILE_NAME);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const previous = this.readPrevious(file);
      const tree = this.buildTree();
      const content = this.render(previous, tree, openMessage);
      fs.writeFileSync(file, content, 'utf-8');
    } catch {
      // .purple may be read-only or unwritable; context is best-effort.
    }
  }

  private readPrevious(file: string): string {
    try {
      if (fs.existsSync(file)) return fs.readFileSync(file, 'utf-8');
    } catch {}
    return '';
  }

  private render(previous: string, tree: string, openMessage?: string): string {
    const now = new Date().toISOString();
    const stack = this.detectStack();
    const keyFiles = this.summarizeKeyFiles();
    const openLine = openMessage
      ? `\n- ${new Date().toISOString()} — ${openMessage}`
      : '';
    // Carry over any activity log the user (or a previous session) kept.
    const logMatch = previous.match(/## Activity log\n([\s\S]*?)(?:\n## |\n*$)/);
    const carried = logMatch ? logMatch[1].trim().split('\n') : [];
    const fresh = this.activity
      .slice(-ACTIVITY_MAX)
      .sort((a, b) => a.ts - b.ts)
      .map((e) => `- ${new Date(e.ts).toISOString()} — ${e.message}`);
    const log = this.dedupeLines([...carried, ...fresh, ...openLine.trim().split('\n').filter(Boolean)])
      .slice(-ACTIVITY_MAX)
      .join('\n');

    return `# Purple Project Context

> Auto-generated and maintained by Purple IDE. Every AI sub-agent reads this
> file before planning or editing. It is refreshed whenever the workspace is
> opened and updated automatically after agent tasks and file changes.
> Commit it, edit it, or git-ignore it — it will be recreated as needed.

_Last updated: ${now}_

## Project

- Root: \`${path.basename(this.root || '')}\`
- Detected stack: ${stack || '(unknown)'}

## Project structure

\`\`\`
${tree || '(empty workspace)'}
\`\`\`

## Key files

${keyFiles || '(none)'}

## Activity log

${log || '(no activity yet)'}

## Conventions for agents

- Read this file first: it reflects the real, current state of the workspace.
- Keep edits surgical; run the project's test/build commands when available.
- Record notable decisions in your task summary — they land in the log above.
`;
  }

  private dedupeLines(lines: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
    return out;
  }

  private buildTree(): string {
    if (!this.root) return '';
    const lines: string[] = [];
    let count = 0;
    const walk = (dir: string, prefix: string, depth: number) => {
      if (depth > TREE_MAX_DEPTH || count > TREE_MAX_ENTRIES) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      for (const entry of entries) {
        if (count > TREE_MAX_ENTRIES) {
          lines.push(`${prefix}…`);
          return;
        }
        if (entry.name.startsWith('.') && entry.name !== '.github' && entry.name !== '.purple') {
          // Show hidden files only at the top level so agents see configs.
          if (depth > 0) continue;
        }
        if (TREE_IGNORE.has(entry.name)) continue;
        count++;
        lines.push(`${prefix}${entry.name}${entry.isDirectory() ? '/' : ''}`);
        if (entry.isDirectory()) {
          walk(path.join(dir, entry.name), `${prefix}  `, depth + 1);
        }
      }
    };
    walk(this.root, '', 0);
    return lines.join('\n');
  }

  private detectStack(): string {
    if (!this.root) return '';
    const stack: string[] = [];
    const has = (f: string) => fs.existsSync(path.join(this.root as string, f));
    const pkg = path.join(this.root as string, 'package.json');
    if (has('package.json')) {
      try {
        const p = JSON.parse(fs.readFileSync(pkg, 'utf-8'));
        const deps = { ...(p.dependencies || {}), ...(p.devDependencies || {}) };
        if (deps.electron) stack.push('Electron');
        if (deps.react) stack.push('React');
        if (deps.vue) stack.push('Vue');
        if (deps.svelte) stack.push('Svelte');
        if (deps.typescript) stack.push('TypeScript');
        if (deps.vite) stack.push('Vite');
        if (deps.next) stack.push('Next.js');
        if (deps.express) stack.push('Express');
        if (stack.length === 0) stack.push('Node.js');
      } catch {
        stack.push('Node.js');
      }
    }
    if (has('requirements.txt') || has('pyproject.toml')) stack.push('Python');
    if (has('go.mod')) stack.push('Go');
    if (has('Cargo.toml')) stack.push('Rust');
    if (has('pom.xml') || has('build.gradle')) stack.push('Java');
    if (has('Gemfile')) stack.push('Ruby');
    if (has('composer.json')) stack.push('PHP');
    if (has('pubspec.yaml')) stack.push('Flutter');
    if (has('docker-compose.yml') || has('Dockerfile')) stack.push('Docker');
    return [...new Set(stack)].join(', ');
  }

  private summarizeKeyFiles(): string {
    if (!this.root) return '';
    const out: string[] = [];
    const pkg = path.join(this.root, 'package.json');
    try {
      if (fs.existsSync(pkg)) {
        const p = JSON.parse(fs.readFileSync(pkg, 'utf-8'));
        const scripts = Object.keys(p.scripts || {}).slice(0, 8);
        out.push(`- \`package.json\` — ${p.name || 'unnamed'} v${p.version || '?'}${scripts.length ? `; scripts: ${scripts.join(', ')}` : ''}`);
      }
    } catch {}
    for (const f of ['README.md', 'tsconfig.json', 'Dockerfile', 'docker-compose.yml', 'Makefile']) {
      const full = path.join(this.root, f);
      try {
        if (fs.existsSync(full)) {
          const lines = fs.readFileSync(full, 'utf-8').split('\n').length;
          out.push(`- \`${f}\` — ${lines} lines`);
        }
      } catch {}
    }
    return out.join('\n');
  }
}

export const projectContext = new ProjectContext();
