/**
 * SkillsManager — loads agent skills from markdown files and injects the
 * relevant ones into agent prompts.
 *
 * A skill is a `.md` file whose first heading is the skill name; the body is
 * instructions the agent should follow when the task matches. Skills load
 * from two places, project-level winning over global on name conflicts:
 *
 * - `<workspace>/.purple/skills/*.md`  (per project, shareable via git)
 * - `<userData>/skills/*.md`           (global, across projects)
 *
 * Matching is keyword-overlap between the task text and each skill's name,
 * description and headings — deliberately cheap and deterministic so prompt
 * assembly stays fast and predictable.
 */

import fs from 'fs';
import path from 'path';

export interface Skill {
  name: string;
  description: string;
  content: string;
  location: string;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'with', 'add',
  'create', 'make', 'fix', 'update', 'use', 'using', 'when', 'that', 'this',
  'is', 'are', 'be', 'it', 'as', 'by', 'from', 'at', 'all', 'any', 'new',
]);

const MAX_SKILL_CHARS = 1600;
const STOP_FILE_RE = /(?:^|\/)(?:\.env(?:\..+)?)$/i;

export class SkillsManager {
  private skills: Skill[] = [];
  private workspaceRoot: string | null = null;
  private globalDir: string | null = null;

  setGlobalDir(dir: string) {
    this.globalDir = dir;
    this.reload();
  }

  setWorkspace(root: string) {
    this.workspaceRoot = root;
    this.reload();
  }

  reload() {
    const found = new Map<string, Skill>();
    for (const dir of [this.globalDir, this.workspaceRoot ? path.join(this.workspaceRoot, '.purple', 'skills') : null]) {
      if (!dir) continue;
      for (const skill of this.loadDir(dir)) {
        found.set(skill.name, skill);
      }
    }
    this.skills = Array.from(found.values());
  }

  private loadDir(dir: string): Skill[] {
    const skills: Skill[] = [];
    try {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return skills;
      for (const file of fs.readdirSync(dir)) {
        if (!file.toLowerCase().endsWith('.md')) continue;
        try {
          const full = path.join(dir, file);
          const stat = fs.statSync(full);
          if (!stat.isFile() || stat.size > 256 * 1024) continue;
          const content = fs.readFileSync(full, 'utf-8');
          if (STOP_FILE_RE.test(file)) continue;
          const name = file.replace(/\.md$/i, '');
          const heading = content.match(/^#\s+(.+?)(?:\n|$)/m)?.[1]?.trim();
          const description = content.match(/^>\s*(.+?)(?:\n|$)/m)?.[1]?.trim()
            || content.split('\n').find(l => l.trim() && !l.startsWith('#'))?.trim()
            || name;
          skills.push({
            name,
            description: (heading && heading !== name ? `${name} — ${heading}` : description).slice(0, 160),
            content: content.slice(0, MAX_SKILL_CHARS),
            location: full,
          });
        } catch {}
      }
    } catch {}
    return skills;
  }

  list(): Skill[] {
    return [...this.skills];
  }

  getSkill(name: string): Skill | undefined {
    return this.skills.find(s => s.name === name);
  }

  /** Keywords from free text, deduplicated, stop words removed. */
  private keywords(text: string): Set<string> {
    const words = text
      .toLowerCase()
      .split(/[^a-z0-9_-]+/)
      .filter(w => w.length >= 3 && !STOP_WORDS.has(w));
    return new Set(words);
  }

  /** Skills whose name/description/content keywords overlap the given text. */
  matchFor(text: string, limit = 2): Skill[] {
    const keys = this.keywords(text);
    if (keys.size === 0) return [];
    const scored: { skill: Skill; score: number }[] = [];
    for (const skill of this.skills) {
      const skillWords = this.keywords(`${skill.name} ${skill.description} ${skill.content.slice(0, 400)}`);
      let score = 0;
      for (const w of skillWords) {
        if (keys.has(skill.name.toLowerCase()) && w === skill.name.toLowerCase()) score += 3;
        else if (keys.has(w)) score += 1;
      }
      if (score > 0) scored.push({ skill, score });
    }
    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(s => s.skill);
  }

  /** Prompt block with the skills relevant to `text`, or '' when none match. */
  readForPrompt(text: string, limit = 2): string {
    const matched = this.matchFor(text, limit);
    if (matched.length === 0) return '';
    const blocks = matched.map(s => `### Skill: ${s.name}\n${s.content}`);
    return `Follow these skill instructions when they apply:\n\n${blocks.join('\n\n')}`;
  }
}

export const skillsManager = new SkillsManager();
