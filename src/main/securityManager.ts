/**
 * SecurityManager — workspace security scanning and guard rails.
 *
 * Responsibilities:
 * - Secret detection: scans workspace files (and AI-written content) for
 *   credentials — cloud keys, OAuth tokens, private keys, JWTs, hardcoded
 *   passwords — with redacted reporting.
 * - Command guard: inspects shell commands (AI run_code, code runner) and
 *   blocks destructive or dangerous ones before they reach a shell.
 * - Audit log: rolling record of security events (findings, blocked
 *   commands) that is also summarized into agent prompts.
 *
 * The manager never modifies user files; it only reports and blocks.
 */

import fs from 'fs';
import path from 'path';

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface SecurityFinding {
  id: string;
  severity: Severity;
  category: 'secret' | 'command';
  file: string | null;
  line: number | null;
  detail: string;
}

export interface SecurityReport {
  scannedAt: string | null;
  filesScanned: number;
  findings: SecurityFinding[];
  counts: Record<Severity, number>;
}

export interface CommandVerdict {
  allowed: boolean;
  severity: Severity | null;
  reason: string | null;
}

export interface AuditEvent {
  at: string;
  kind: 'scan' | 'finding' | 'blocked-command' | 'warned-command' | 'blocked-write' | 'blocked-read';
  detail: string;
  severity: Severity | null;
}

export interface SecurityPolicy {
  /** Allow AI tools to read .env-style secret files. Default: false. */
  allowEnvRead: boolean;
}

const MAX_FILES = 2000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_AUDIT = 100;
const MAX_FINDINGS = 400;

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.purple',
  '__pycache__', '.venv', 'venv', 'vendor', '.next', '.cache', '.turbo',
  'target', '.gradle', 'Pods', 'bower_components', '.idea', '.vscode',
]);

interface SecretPattern {
  name: string;
  severity: Severity;
  re: RegExp;
}

const SECRET_PATTERNS: SecretPattern[] = [
  { name: 'AWS access key', severity: 'critical', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'OpenAI API key', severity: 'critical', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'Anthropic API key', severity: 'critical', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'GitHub token', severity: 'critical', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/ },
  { name: 'Google API key', severity: 'critical', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Slack token', severity: 'critical', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Private key material', severity: 'critical', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'JWT session token', severity: 'high', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  {
    name: 'Hardcoded credential',
    severity: 'medium',
    re: /\b(?:api[_-]?key|apikey|secret|password|passwd|auth[_-]?token|access[_-]?token)\b\s*[:=]\s*['"][^'"]{8,}['"]/i,
  },
];

/** Values that look assigned but are placeholders, not real secrets. */
const PLACEHOLDER_RE = /(?:xxx+|your[_-]|<[^>]*>|\$\{|example|changeme|change-me|todo|dummy|fake|placeholder|\$\{?\w+\}?|\.\.\.)/i;

interface DangerousPattern {
  severity: Severity;
  reason: string;
  re: RegExp;
}

const DANGEROUS_COMMANDS: DangerousPattern[] = [
  { severity: 'critical', reason: 'recursive delete of a system/home path', re: /rm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(\/|~|\$HOME)(\s|$|\/)/ },
  { severity: 'critical', reason: 'filesystem formatting or raw disk write', re: /\bmkfs(\.\w+)?\b|\bdd\b[^|]*of=\/dev\/|>\s*\/dev\/[sh]d[a-z]/ },
  { severity: 'critical', reason: 'fork bomb', re: /:\(\)\s*\{\s*:\|:&\s*\};:/ },
  { severity: 'critical', reason: 'shutdown or reboot', re: /\b(shutdown|reboot|halt|poweroff)\b/ },
  { severity: 'high', reason: 'remote script piped into a shell', re: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z|f)?sh\b/ },
  { severity: 'high', reason: 'privilege escalation', re: /\bsudo\b/ },
  { severity: 'high', reason: 'base64 payload executed as code', re: /echo\s+[A-Za-z0-9+/=]{40,}\s*\|\s*base64\s+-d\s*\|\s*(ba)?sh/ },
  { severity: 'high', reason: 'world-writable permission change on a broad path', re: /chmod\s+-R\s+777\s+\// },
  { severity: 'medium', reason: 'force push', re: /git\s+push\s+.*--force/ },
  { severity: 'medium', reason: 'package publish', re: /\b(npm|yarn|pnpm)\s+publish\b/ },
  { severity: 'medium', reason: 'credential/keychain access', re: /\b(security\s+find-generic-password|secretservice|keyctl)\b/ },
];

function redact(sample: string): string {
  const trimmed = sample.trim();
  if (trimmed.length <= 8) return trimmed.slice(0, 2) + '…';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-3)}`;
}

/**
 * Files that hold secrets by nature. AI tools cannot read them unless the
 * user explicitly enables it in Settings → Security, and can never write them.
 */
const PROTECTED_FILE_RE = /(?:^|\/)(?:\.env(?:\..+)?|\.git-credentials|\.npmrc|\.netrc|id_rsa(?:\..+)?|id_ed25519(?:\..+)?|credentials\.json)$|\.(?:pem|key|p12|pfx|keystore|jks)$/i;

export class SecurityManager {
  private workspaceRoot: string | null = null;
  private policy: SecurityPolicy = { allowEnvRead: false };
  private lastReport: SecurityReport = {
    scannedAt: null, filesScanned: 0,
    findings: [],
    counts: { critical: 0, high: 0, medium: 0, low: 0 },
  };
  private audit: AuditEvent[] = [];

  setWorkspace(root: string) {
    this.workspaceRoot = root;
    this.loadPolicy(root);
  }

  getWorkspaceRoot(): string | null {
    return this.workspaceRoot;
  }

  setPolicy(patch: Partial<SecurityPolicy>) {
    this.policy = { ...this.policy, ...patch };
    this.persistPolicy();
  }

  private policyPath(root: string): string {
    return path.join(root, '.purple', 'security-policy.json');
  }

  private loadPolicy(root: string) {
    this.policy = { allowEnvRead: false };
    try {
      const raw = fs.readFileSync(this.policyPath(root), 'utf8');
      const parsed = JSON.parse(raw) as Partial<SecurityPolicy>;
      if (typeof parsed.allowEnvRead === 'boolean') {
        this.policy = { allowEnvRead: parsed.allowEnvRead };
      }
    } catch {
      // No saved policy; defaults apply.
    }
  }

  private persistPolicy() {
    if (!this.workspaceRoot) return;
    try {
      const dir = path.join(this.workspaceRoot, '.purple');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.policyPath(this.workspaceRoot), JSON.stringify(this.policy, null, 2) + '\n', 'utf8');
    } catch {
      // Persistence is best-effort; the in-memory policy still applies.
    }
  }

  getPolicy(): SecurityPolicy {
    return { ...this.policy };
  }

  /** True when the path points at a secret-bearing file (.env, keys, …). */
  isProtectedFile(relPath: string): boolean {
    return PROTECTED_FILE_RE.test(relPath.replace(/\\+/g, '/'));
  }

  getReport(): SecurityReport {
    return this.lastReport;
  }

  getAudit(): AuditEvent[] {
    return [...this.audit].reverse();
  }

  private log(kind: AuditEvent['kind'], detail: string, severity: Severity | null = null) {
    this.audit.push({ at: new Date().toISOString(), kind, detail, severity });
    if (this.audit.length > MAX_AUDIT) this.audit = this.audit.slice(-MAX_AUDIT);
  }

  /** Scan a single file's content. Returns findings; does not touch state. */
  scanContent(content: string, file: string | null): SecurityFinding[] {
    const findings: SecurityFinding[] = [];
    const lines = content.split('\n');
    let counter = 0;
    for (const pattern of SECRET_PATTERNS) {
      for (let i = 0; i < lines.length; i++) {
        const match = lines[i].match(pattern.re);
        if (!match) continue;
        if (pattern.name === 'Hardcoded credential' && PLACEHOLDER_RE.test(match[0])) continue;
        if (/\.(?:test|spec|mock|fixture)\.[jt]sx?$/i.test(file ?? '')) continue;
        findings.push({
          id: `${Date.now().toString(36)}-${counter++}`,
          severity: pattern.severity,
          category: 'secret',
          file,
          line: i + 1,
          detail: `${pattern.name}: ${redact(match[0])}`,
        });
        if (findings.length >= MAX_FINDINGS) return findings;
      }
    }
    return findings;
  }

  async scanFile(absPath: string, relPath: string): Promise<SecurityFinding[]> {
    try {
      const stat = fs.statSync(absPath);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return [];
      const content = fs.readFileSync(absPath, 'utf-8');
      if (content.includes('\u0000')) return [];
      return this.scanContent(content, relPath);
    } catch {
      return [];
    }
  }

  async scanWorkspace(): Promise<SecurityReport> {
    const root = this.workspaceRoot;
    if (!root) return this.lastReport;

    const findings: SecurityFinding[] = [];
    let filesScanned = 0;

    const walk = (dir: string, depth: number): void => {
      if (filesScanned >= MAX_FILES || findings.length >= MAX_FINDINGS || depth > 12) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (filesScanned >= MAX_FILES || findings.length >= MAX_FINDINGS) return;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) walk(abs, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        let stat: fs.Stats;
        try {
          stat = fs.statSync(abs);
        } catch {
          continue;
        }
        if (stat.size > MAX_FILE_BYTES || stat.size === 0) continue;
        filesScanned++;
        const rel = path.relative(root, abs);
        let content = '';
        try {
          content = fs.readFileSync(abs, 'utf-8');
        } catch {
          continue;
        }
        if (content.includes('\u0000')) continue;
        findings.push(...this.scanContent(content, rel));
      }
    };

    walk(root, 0);

    const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
    for (const f of findings) counts[f.severity]++;
    this.lastReport = { scannedAt: new Date().toISOString(), filesScanned, findings, counts };
    this.log('scan', `${filesScanned} files scanned, ${findings.length} finding(s)`);
    for (const f of findings.slice(0, 10)) this.log('finding', `${f.file ?? 'workspace'}: ${f.detail}`, f.severity);
    return this.lastReport;
  }

  /** Gate a shell command. Returns a verdict and records it in the audit log. */
  checkCommand(command: string): CommandVerdict {
    for (const rule of DANGEROUS_COMMANDS) {
      if (!rule.re.test(command)) continue;
      const allowed = rule.severity === 'medium' || rule.severity === 'low';
      this.log(allowed ? 'warned-command' : 'blocked-command', redact(command), rule.severity);
      return { allowed, severity: rule.severity, reason: allowed ? `Flagged: ${rule.reason}` : `Blocked: ${rule.reason}` };
    }
    return { allowed: true, severity: null, reason: null };
  }

  logBlockedRead(relPath: string) {
    this.log('blocked-read', relPath, 'high');
  }

  logBlockedWrite(relPath: string) {
    this.log('blocked-write', relPath, 'high');
  }

  /** Compact summary injected into agent prompts. */
  readForPrompt(maxChars = 1200): string {
    const r = this.lastReport;
    if (!r.scannedAt) return '';
    const lines = [
      `Security summary (last scan ${r.scannedAt}, ${r.filesScanned} files):`,
      `critical: ${r.counts.critical}, high: ${r.counts.high}, medium: ${r.counts.medium}`,
    ];
    for (const f of r.findings.filter(f => f.severity !== 'medium').slice(0, 8)) {
      lines.push(`- [${f.severity}] ${f.file ?? 'workspace'}${f.line ? `:${f.line}` : ''} — ${f.detail}`);
    }
    if (r.findings.length === 0) lines.push('- No known secrets or dangerous patterns found.');
    lines.push('Never commit, print, or echo real credentials. If you need a secret, read it from an environment variable.');
    const text = lines.join('\n');
    return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
  }
}

export const securityManager = new SecurityManager();
