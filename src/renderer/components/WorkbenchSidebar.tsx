import React, { useCallback, useEffect, useMemo, useState } from 'react';
import FileExplorer from './FileExplorer';
import SearchPanel from './SearchPanel';
import SourceControl from './SourceControl';
import { Codi } from './codicons';
import { extractSymbols, symbolIcon } from '../symbols';
import { TEAM_PRESETS, type TeamPreset } from '../orchestrator/presets';

export type SideViewId = 'explorer' | 'search' | 'source-control' | 'agents';

export interface SidebarOpenFile {
  path: string;
  name: string;
  isDirty: boolean;
}

interface RecentFileLite {
  path: string;
  name: string;
  timestamp: number;
}

interface Props {
  view: SideViewId;
  rootFolder: string | null;
  openFiles: SidebarOpenFile[];
  activeFile: string | null;
  activeContent: string;
  languageId: string;
  recentFiles: RecentFileLite[];
  refreshToken: number;
  onSelectFile: (path: string, line?: number) => void;
  onCloseFile: (path: string) => void;
  onSetRootFolder: (path: string) => void;
  onOpenFolder: () => void;
  onOpenFile: () => void;
  onNewFile: () => void;
  onRefresh: () => void;
  onOpenAI: () => void;
  onError: (message: string) => void;
  onLaunchTeam?: (goal: string, preset: TeamPreset | null) => void;
  onSourceStateChange: (state: { branch: string | null; changeCount: number }) => void;
}

const relativeTime = (timestamp: number): string => {
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
};

const SidebarSection: React.FC<{
  id: string;
  title: string;
  count?: number;
  defaultCollapsed?: boolean;
  actions?: React.ReactNode;
  children: React.ReactNode;
}> = ({ id, title, count, defaultCollapsed = false, actions, children }) => {
  const storageKey = `purple-sidebar-section:${id}`;
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      return stored == null ? defaultCollapsed : stored === 'true';
    } catch {
      return defaultCollapsed;
    }
  });

  const toggle = () => {
    setCollapsed((previous) => {
      const next = !previous;
      try { localStorage.setItem(storageKey, String(next)); } catch {}
      return next;
    });
  };

  return (
    <section className={`wb-section ${collapsed ? 'is-collapsed' : ''}`}>
      <div className="wb-section-header">
        <button type="button" className="wb-section-toggle" onClick={toggle} aria-expanded={!collapsed}>
          <Codi name={collapsed ? 'chevron-right' : 'chevron-down'} size={14} />
          <span className="wb-section-title">{title}</span>
          {typeof count === 'number' && count > 0 && <span className="wb-section-count">{count}</span>}
        </button>
        {actions && <div className="wb-section-actions">{actions}</div>}
      </div>
      {!collapsed && <div className="wb-section-body">{children}</div>}
    </section>
  );
};

const ExplorerView: React.FC<Props> = ({
  rootFolder,
  openFiles,
  activeFile,
  activeContent,
  languageId,
  recentFiles,
  refreshToken,
  onSelectFile,
  onCloseFile,
  onSetRootFolder,
  onOpenFolder,
  onOpenFile,
  onNewFile,
  onRefresh,
  onError,
}) => {
  const symbols = useMemo(
    () => (activeFile ? extractSymbols(activeContent, languageId) : []),
    [activeFile, activeContent, languageId],
  );

  return (
    <div className="wb-explorer">
      <div className="wb-sidebar-viewheader">
        <span className="wb-sidebar-viewtitle">Explorer</span>
        <div className="wb-sidebar-viewactions">
          <button type="button" className="wb-iconbtn" onClick={onNewFile} title="New File (⌘N)" aria-label="New File">
            <Codi name="new-file" size={15} />
          </button>
          <button type="button" className="wb-iconbtn" onClick={onRefresh} title="Refresh Explorer" aria-label="Refresh Explorer">
            <Codi name="refresh" size={15} />
          </button>
        </div>
      </div>

      <div className="wb-sidebar-scroll">
        <SidebarSection id="open-editors" title="Open Editors" count={openFiles.length}>
          {openFiles.length === 0 ? (
            <div className="wb-sidebar-empty">No open editors</div>
          ) : openFiles.map((file) => (
            <div
              key={file.path}
              className={`wb-open-editor ${activeFile === file.path ? 'is-active' : ''}`}
              onClick={() => onSelectFile(file.path)}
              title={file.path}
            >
              <Codi name="file" size={13} />
              <span className="wb-open-editor-name">{file.name}</span>
              {file.isDirty && <span className="wb-open-editor-dirty" />}
              <button
                type="button"
                className="wb-open-editor-close"
                onClick={(e) => { e.stopPropagation(); onCloseFile(file.path); }}
                title={`Close ${file.name}`}
                aria-label={`Close ${file.name}`}
              >
                <Codi name="close" size={13} />
              </button>
            </div>
          ))}
        </SidebarSection>

        <SidebarSection
          id="workspace"
          title={rootFolder ? rootFolder.split(/[\\/]/).filter(Boolean).pop() || 'Workspace' : 'Workspace'}
          actions={(
            <>
              <button type="button" className="wb-iconbtn wb-iconbtn-sm" onClick={onNewFile} title="New File" aria-label="New File">
                <Codi name="add" size={14} />
              </button>
              <button type="button" className="wb-iconbtn wb-iconbtn-sm" onClick={onOpenFolder} title="Open Folder" aria-label="Open Folder">
                <Codi name="folder-opened" size={14} />
              </button>
            </>
          )}
        >
          <FileExplorer
            rootFolder={rootFolder}
            onFileSelect={(path) => onSelectFile(path)}
            onSetRootFolder={onSetRootFolder}
            onError={onError}
            activeFile={activeFile}
            hideHeader
            showRecent={false}
            refreshToken={refreshToken}
            onOpenFileRequest={onOpenFile}
            onNewFileRequest={onNewFile}
          />
        </SidebarSection>

        <SidebarSection id="outline" title="Outline" count={symbols.length}>
          {!activeFile ? (
            <div className="wb-sidebar-empty">Open a file to see its outline</div>
          ) : symbols.length === 0 ? (
            <div className="wb-sidebar-empty">No symbols found in this file</div>
          ) : symbols.map((symbol, index) => (
            <button
              key={`${symbol.name}-${symbol.line}-${index}`}
              type="button"
              className="wb-outline-item"
              onClick={() => onSelectFile(activeFile, symbol.line)}
              title={`${symbol.name} — line ${symbol.line}`}
            >
              <Codi name={symbolIcon(symbol.kind)} size={13} />
              <span>{symbol.name}</span>
              <span className="wb-outline-line">{symbol.line}</span>
            </button>
          ))}
        </SidebarSection>

        <SidebarSection id="timeline" title="Timeline" count={recentFiles.length} defaultCollapsed>
          {recentFiles.length === 0 ? (
            <div className="wb-sidebar-empty">No recent files</div>
          ) : recentFiles.slice(0, 12).map((file) => (
            <button
              key={`${file.path}-${file.timestamp}`}
              type="button"
              className="wb-timeline-item"
              onClick={() => onSelectFile(file.path)}
              title={file.path}
            >
              <Codi name="file" size={13} />
              <span className="wb-timeline-name">{file.name}</span>
              <span className="wb-timeline-time">{relativeTime(file.timestamp)}</span>
            </button>
          ))}
        </SidebarSection>
      </div>
    </div>
  );
};

interface ResumableInfo {
  goal: string;
  total: number;
  done: number;
  failed: number;
  savedAt: string;
}

interface EstimateInfo {
  estTasks: number;
  estCalls: number;
  estTokens: number;
  budgetTokens: number;
  overBudget: boolean;
}

interface SkillInfo {
  name: string;
  description: string;
}

const AgentsView: React.FC<{
  rootFolder: string | null;
  onOpenAI: () => void;
  onError: (message: string) => void;
  onLaunchTeam?: (goal: string, preset: TeamPreset | null) => void;
}> = ({ rootFolder, onOpenAI, onError, onLaunchTeam }) => {
  const [launchingPreset, setLaunchingPreset] = useState<string | null>(null);
  const [goal, setGoal] = useState('');
  const [resumeRun, setResumeRun] = useState<ResumableInfo | null>(null);
  const [estimate, setEstimate] = useState<EstimateInfo | null>(null);
  const [skills, setSkills] = useState<SkillInfo[]>([]);

  useEffect(() => {
    if (!rootFolder) {
      setResumeRun(null);
      return;
    }
    window.electronAPI.agentResumeCheck(rootFolder).then((res) => {
      setResumeRun(res.success ? res.run : null);
    }).catch(() => {});
  }, [rootFolder]);

  useEffect(() => {
    window.electronAPI.skillsList().then((res) => {
      if (res.success) setSkills(res.skills);
    }).catch(() => {});
  }, [rootFolder]);

  useEffect(() => {
    if (!rootFolder || !launchingPreset || goal.trim().length < 4) {
      setEstimate(null);
      return;
    }
    const timer = setTimeout(() => {
      window.electronAPI.agentEstimate(goal.trim(), rootFolder).then((res) => {
        if (res.success) setEstimate(res.estimate);
      }).catch(() => {});
    }, 350);
    return () => clearTimeout(timer);
  }, [goal, launchingPreset, rootFolder]);

  const handleReloadSkills = useCallback(() => {
    window.electronAPI.skillsReload().then((res) => {
      if (res.success) setSkills(res.skills);
    }).catch(() => {});
  }, []);

  const handleResume = useCallback(() => {
    if (!rootFolder || !resumeRun) return;
    window.electronAPI.agentResume(rootFolder).then((res) => {
      if (res.success) {
        setResumeRun(null);
        onOpenAI();
      } else {
        onError(res.error || 'Could not resume the run');
      }
    }).catch((err) => onError(String(err)));
  }, [rootFolder, resumeRun, onOpenAI, onError]);

  const submitGoal = useCallback(() => {
    if (!goal.trim()) return;
    const preset = TEAM_PRESETS.find(p => p.id === launchingPreset) ?? null;
    onLaunchTeam?.(goal.trim(), preset);
    setLaunchingPreset(null);
    setGoal('');
    onOpenAI();
  }, [goal, launchingPreset, onLaunchTeam, onOpenAI]);

  return (
    <div className="wb-agents-view">
      <div className="wb-sidebar-viewheader">
        <span className="wb-sidebar-viewtitle">Agents</span>
        <span className="wb-sidebar-viewmeta">{TEAM_PRESETS.length} teams</span>
      </div>
      <div className="wb-sidebar-scroll">
        {resumeRun && (
          <div className="wb-resume-card">
            <div className="wb-update-text">
              <span className="wb-update-label">Interrupted run</span>
              <span className="wb-update-status">
                {resumeRun.done}/{resumeRun.total} tasks done — {resumeRun.goal.slice(0, 60)}{resumeRun.goal.length > 60 ? '…' : ''}
              </span>
            </div>
            <button type="button" className="wb-primary-btn" onClick={handleResume}>Resume</button>
          </div>
        )}
        <p className="wb-agents-intro">
          Agent teams plan a task DAG with the orchestrator and run it with real tools. Pick a team, describe the goal, and launch.
        </p>
        {TEAM_PRESETS.map((preset) => (
          <section key={preset.id} className="wb-agent-team">
            <header>
              <div>
                <h3>{preset.name}</h3>
                <p>{preset.description}</p>
              </div>
              <span className="wb-agent-count">{preset.agents.length}</span>
            </header>
            <div className="wb-agent-chips">
              {preset.agents.map((agent) => (
                <span key={`${preset.id}-${agent.role}`} className="wb-agent-chip" title={agent.role}>
                  <span className="wb-agent-emoji" aria-hidden="true">{agent.emoji}</span>
                  <span>{agent.name}</span>
                  <span className="wb-agent-role">{agent.role}</span>
                </span>
              ))}
            </div>
            {launchingPreset === preset.id ? (
              <>
                <div className="wb-launch-row">
                  <input
                    className="wb-launch-input"
                    autoFocus
                    placeholder={`Goal for the ${preset.name} team…`}
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') submitGoal(); if (e.key === 'Escape') setLaunchingPreset(null); }}
                  />
                  <button type="button" className="wb-primary-btn" onClick={submitGoal}>Launch</button>
                </div>
                {estimate && (
                  <div className="wb-estimate-line">
                    Est. ~{Math.round(estimate.estTokens / 1000)}k tokens · ~{estimate.estCalls} model calls · {estimate.estTasks} tasks
                    {estimate.overBudget ? ' — over budget (Settings → AI)' : ''}
                  </div>
                )}
              </>
            ) : (
              <button
                type="button"
                className="wb-secondary-btn wb-agents-open"
                onClick={() => { setGoal(''); setLaunchingPreset(preset.id); }}
              >
                <Codi name="play" size={13} />
                Launch team
              </button>
            )}
          </section>
        ))}
        <div className="wb-skills-block">
          <div className="wb-sidebar-viewheader">
            <span className="wb-sidebar-viewtitle">Skills</span>
            <button type="button" className="wb-skills-reload" onClick={handleReloadSkills} title="Reload skills">↻</button>
          </div>
          {skills.length === 0 ? (
            <p className="wb-agents-intro">
              No skills yet. Drop <code>.md</code> files into <code>.purple/skills/</code> (this project) or the app's <code>skills/</code> folder (global); matching skills are injected into agent prompts.
            </p>
          ) : (
            <div className="wb-skills-list">
              {skills.map((skill) => (
                <div key={skill.name} className="wb-skill-row" title={skill.description}>
                  <span className="wb-skill-name">{skill.name}</span>
                  <span className="wb-skill-desc">{skill.description}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <button type="button" className="wb-secondary-btn wb-agents-open" onClick={onOpenAI}>
          <Codi name="sparkle" size={14} />
          Open AI Chat
        </button>
      </div>
    </div>
  );
};

const WorkbenchSidebar: React.FC<Props> = (props) => {
  const { view } = props;

  if (view === 'search') {
    return (
      <div className="wb-sidebar-view">
        <div className="wb-sidebar-viewheader">
          <span className="wb-sidebar-viewtitle">Search</span>
        </div>
        <div className="wb-sidebar-scroll">
          <SearchPanel
            rootFolder={props.rootFolder}
            onFileSelect={(path) => props.onSelectFile(path)}
            onError={props.onError}
            hideHeader
          />
        </div>
      </div>
    );
  }

  if (view === 'source-control') {
    return (
      <div className="wb-sidebar-view">
        <SourceControl
          rootFolder={props.rootFolder}
          onFileSelect={(path) => props.onSelectFile(path)}
          onStateChange={props.onSourceStateChange}
        />
      </div>
    );
  }

  if (view === 'agents') {
    return <AgentsView rootFolder={props.rootFolder} onOpenAI={props.onOpenAI} onError={props.onError} onLaunchTeam={props.onLaunchTeam} />;
  }

  return <ExplorerView {...props} />;
};

export default WorkbenchSidebar;
