import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AiEngineStats, AuditEvent, SecurityFinding, SecurityReport, UpdateInfoResult, UpdateStatus } from '../electron.d.ts';
import { Codi, IconDashboard, IconFileType, IconSearch, IconSettings, IconShield } from './codicons';

export type ThemeId = 'purple-dark' | 'dark-modern' | 'light-modern' | 'high-contrast';
export type DesignStyle = 'modern' | 'classic' | 'neon';
export type SettingsCategory = 'appearance' | 'editor' | 'ai' | 'security' | 'about';

export interface WorkbenchSettings {
  theme: ThemeId;
  design: DesignStyle;
  fontSize: number;
  wordWrap: boolean;
  minimap: boolean;
  aiTemperature: number;
  aiToolsEnabled: boolean;
  agentBudgetTokens: number;
}

interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
}

interface Props {
  settings: WorkbenchSettings;
  initialCategory?: SettingsCategory;
  ollamaModels: string[];
  ollamaState: 'checking' | 'connected' | 'offline';
  aiModel: string;
  onChange: (patch: Partial<WorkbenchSettings>) => void;
  onAiModelChange: (model: string) => void;
  onClose: () => void;
}

const CATEGORIES: { id: SettingsCategory; label: string; icon: React.ElementType }[] = [
  { id: 'appearance', label: 'Appearance', icon: IconDashboard },
  { id: 'editor', label: 'Editor', icon: IconFileType },
  { id: 'ai', label: 'AI', icon: IconSettings },
  { id: 'security', label: 'Security', icon: IconShield },
  { id: 'about', label: 'About', icon: Codi as any },
];

const THEMES: { value: ThemeId; label: string; description: string }[] = [
  { value: 'purple-dark', label: 'Purple Dark', description: 'Deep navy surfaces with a violet accent' },
  { value: 'dark-modern', label: 'Dark Modern', description: 'Neutral dark workbench' },
  { value: 'light-modern', label: 'Light Modern', description: 'Light workbench with violet accents' },
  { value: 'high-contrast', label: 'High Contrast', description: 'Black surfaces with high-contrast borders' },
];

const DESIGNS: { value: DesignStyle; label: string; description: string }[] = [
  { value: 'modern', label: 'Modern Violet', description: 'Layered surfaces with the signature gradient chrome' },
  { value: 'classic', label: 'Classic Flat', description: 'Flat, square-cornered, VS Code-like restraint' },
  { value: 'neon', label: 'Neon Glow', description: 'Cyan-to-fuchsia gradients with luminous accents' },
];

const Toggle: React.FC<{ on: boolean; label: string; onClick: () => void }> = ({ on, label, onClick }) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    className={`settings-toggle ${on ? 'on' : 'off'}`}
    onClick={onClick}
  />
);

const SettingsView: React.FC<Props> = ({
  settings,
  initialCategory = 'appearance',
  ollamaModels,
  ollamaState,
  aiModel,
  onChange,
  onAiModelChange,
  onClose,
}) => {
  const [category, setCategory] = useState<SettingsCategory>(initialCategory);
  const [filter, setFilter] = useState('');
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfoResult | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [securityReport, setSecurityReport] = useState<SecurityReport | null>(null);
  const [securityAudit, setSecurityAudit] = useState<AuditEvent[]>([]);
  const [securityScanning, setSecurityScanning] = useState(false);
  const [allowEnvRead, setAllowEnvRead] = useState(false);
  const [engineStats, setEngineStats] = useState<AiEngineStats | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setCategory(initialCategory); }, [initialCategory]);
  useEffect(() => { requestAnimationFrame(() => inputRef.current?.focus()); }, []);
  useEffect(() => {
    window.electronAPI.getAppInfo().then((info) => {
      if (info.success) setAppInfo(info as AppInfo);
    }).catch(() => {});
    window.electronAPI.getUpdateInfo().then((info) => {
      if (info.success) {
        setUpdateInfo(info);
        setUpdateStatus(info.status);
      }
    }).catch(() => {});
    const unsubscribe = window.electronAPI.onUpdateStatus((status) => {
      setUpdateStatus(status);
      setUpdateChecking(false);
    });
    window.electronAPI.getSecurityPolicy().then((res) => {
      if (res.success) setAllowEnvRead(res.policy.allowEnvRead);
    }).catch(() => {});
    window.electronAPI.securityReport().then((res) => {
      if (res.success) {
        setSecurityReport(res.report);
        setSecurityAudit(res.audit);
      }
    }).catch(() => {});
    window.electronAPI.aiEngineStats().then((res) => {
      if (res.success) setEngineStats(res.stats);
    }).catch(() => {});
    return unsubscribe;
  }, []);

  const handleToggleEnvRead = useCallback((next: boolean) => {
    setAllowEnvRead(next);
    void window.electronAPI.setSecurityPolicy({ allowEnvRead: next });
  }, []);

  const handleSecurityScan = useCallback(async () => {
    setSecurityScanning(true);
    try {
      const res = await window.electronAPI.securityScan();
      if (res.success && res.report) setSecurityReport(res.report);
      const audit = await window.electronAPI.securityReport();
      if (audit.success) setSecurityAudit(audit.audit);
    } finally {
      setSecurityScanning(false);
    }
  }, []);

  const handleCheckForUpdate = useCallback(async () => {
    setUpdateChecking(true);
    try {
      await window.electronAPI.checkForUpdate();
    } catch {
      setUpdateChecking(false);
    }
  }, []);

  const updateStateLine = useMemo(() => {
    if (!updateStatus || updateStatus.state === 'idle') {
      return updateInfo?.enabled === false
        ? 'Updates are available in installed builds only.'
        : 'Automatic checks run every 6 hours when a release feed is configured.';
    }
    switch (updateStatus.state) {
      case 'checking': return 'Checking for updates…';
      case 'available': return `Version ${updateStatus.version ?? ''} is available · downloading in the background`;
      case 'downloading': return `Downloading update${updateStatus.version ? ` ${updateStatus.version}` : ''}… ${updateStatus.percent ?? 0}%`;
      case 'downloaded': return `Version ${updateStatus.version ?? ''} downloaded and ready to install`;
      case 'up-to-date': return `You're up to date (${appInfo?.version ?? ''})`;
      case 'error': return `Update check failed: ${updateStatus.error ?? 'unknown error'}`;
      default: return '';
    }
  }, [updateStatus, updateInfo, appInfo]);

  const query = filter.trim().toLowerCase();

  const visibleThemes = useMemo(
    () => THEMES.filter((theme) => !query || `${theme.label} ${theme.description}`.toLowerCase().includes(query)),
    [query],
  );

  const closeOnEscape = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
  };

  return (
    <div className="settings-view wb-settings" onKeyDown={closeOnEscape}>
      <div className="settings-header wb-settings-header">
        <IconSettings size={16} />
        <h1 className="settings-title">Settings</h1>
        <span className="wb-settings-subtitle">Changes apply immediately</span>
        <button type="button" className="wb-iconbtn wb-settings-close" onClick={onClose} title="Close Settings" aria-label="Close Settings">
          <Codi name="close" size={16} />
        </button>
      </div>

      <div className="settings-body">
        <div className="settings-sidebar">
          <div className="settings-search">
            <IconSearch size={15} />
            <input
              ref={inputRef}
              className="settings-search-input"
              placeholder="Search settings"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          <div className="settings-categories">
            {CATEGORIES.map((entry) => {
              const Icon = entry.icon;
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`settings-category ${category === entry.id ? 'active' : ''}`}
                  onClick={() => setCategory(entry.id)}
                  title={entry.label}
                >
                  {entry.id === 'about' ? <Codi name="info" size={15} /> : <Icon size={15} />}
                  <span>{entry.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="settings-content">
          {category === 'appearance' && (
            <div className="wb-settings-section">
              <h2>Color Theme</h2>
              <p className="wb-settings-desc">Select the workbench color theme. Editor syntax colors follow automatically.</p>
              {visibleThemes.map((theme) => (
                <button
                  key={theme.value}
                  type="button"
                  className={`wb-theme-option ${settings.theme === theme.value ? 'is-selected' : ''}`}
                  onClick={() => onChange({ theme: theme.value })}
                >
                  <span className={`wb-theme-swatch is-${theme.value}`} aria-hidden="true" />
                  <span className="wb-theme-copy">
                    <span className="wb-theme-name">{theme.label}</span>
                    <span className="wb-theme-description">{theme.description}</span>
                  </span>
                  {settings.theme === theme.value && <Codi name="check" size={14} />}
                </button>
              ))}
              {visibleThemes.length === 0 && <div className="settings-empty">No themes match “{filter}”.</div>}
            </div>
          )}

          {category === 'appearance' && (
            <div className="wb-settings-section">
              <h2>Design Style</h2>
              <p className="wb-settings-desc">Choose how chrome, controls and highlights are styled. Works with every color theme.</p>
              {DESIGNS.map((design) => (
                <button
                  key={design.value}
                  type="button"
                  className={`wb-theme-option ${settings.design === design.value ? 'is-selected' : ''}`}
                  onClick={() => onChange({ design: design.value })}
                >
                  <span className={`wb-design-swatch is-${design.value}`} aria-hidden="true" />
                  <span className="wb-theme-copy">
                    <span className="wb-theme-name">{design.label}</span>
                    <span className="wb-theme-description">{design.description}</span>
                  </span>
                  {settings.design === design.value && <Codi name="check" size={14} />}
                </button>
              ))}
            </div>
          )}

          {category === 'editor' && (
            <div className="wb-settings-section">
              <h2>Editor</h2>
              <p className="wb-settings-desc">Typographic and layout preferences for the Monaco editor.</p>
              <div className="settings-row">
                <div className="settings-row-info">
                  <div className="settings-row-title">Font size</div>
                  <div className="settings-row-desc">Editor font size in pixels ({settings.fontSize}px)</div>
                </div>
                <div className="settings-row-control">
                  <input
                    className="settings-input"
                    type="number"
                    min={10}
                    max={24}
                    step={1}
                    value={settings.fontSize}
                    onChange={(e) => {
                      const next = Math.max(10, Math.min(24, Number(e.target.value) || 13));
                      onChange({ fontSize: next });
                    }}
                  />
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-row-info">
                  <div className="settings-row-title">Word wrap</div>
                  <div className="settings-row-desc">Wrap long lines at the editor viewport width</div>
                </div>
                <div className="settings-row-control">
                  <Toggle on={settings.wordWrap} label="Word wrap" onClick={() => onChange({ wordWrap: !settings.wordWrap })} />
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-row-info">
                  <div className="settings-row-title">Minimap</div>
                  <div className="settings-row-desc">Show the code minimap on the right edge</div>
                </div>
                <div className="settings-row-control">
                  <Toggle on={settings.minimap} label="Minimap" onClick={() => onChange({ minimap: !settings.minimap })} />
                </div>
              </div>
            </div>
          )}

          {category === 'ai' && (
            <div className="wb-settings-section">
              <h2>AI</h2>
              <p className="wb-settings-desc">Defaults shared by the AI Chat panel and the status bar model chip.</p>
              <div className="settings-row">
                <div className="settings-row-info">
                  <div className="settings-row-title">Local model</div>
                  <div className="settings-row-desc">
                    {ollamaState === 'connected'
                      ? `${ollamaModels.length} model${ollamaModels.length === 1 ? '' : 's'} available from Ollama`
                      : ollamaState === 'checking'
                        ? 'Checking localhost:11434…'
                        : 'Ollama is offline — start it to list local models'}
                  </div>
                </div>
                <div className="settings-row-control">
                  {ollamaModels.length > 0 ? (
                    <select className="settings-select" value={aiModel} onChange={(e) => onAiModelChange(e.target.value)}>
                      {aiModel && !ollamaModels.includes(aiModel) && <option value={aiModel}>{aiModel}</option>}
                      {ollamaModels.map((model) => <option key={model} value={model}>{model}</option>)}
                    </select>
                  ) : (
                    <span className="wb-settings-value">{aiModel || 'No model'}</span>
                  )}
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-row-info">
                  <div className="settings-row-title">Temperature</div>
                  <div className="settings-row-desc">Lower values are more deterministic ({settings.aiTemperature.toFixed(1)})</div>
                </div>
                <div className="settings-row-control">
                  <input
                    className="settings-input"
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    value={settings.aiTemperature}
                    onChange={(e) => onChange({ aiTemperature: Math.max(0, Math.min(2, Number(e.target.value) || 0)) })}
                  />
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-row-info">
                  <div className="settings-row-title">Agent tools</div>
                  <div className="settings-row-desc">Allow AI Chat to read, write and run files when explicitly asked</div>
                </div>
                <div className="settings-row-control">
                  <Toggle on={settings.aiToolsEnabled} label="Agent tools" onClick={() => onChange({ aiToolsEnabled: !settings.aiToolsEnabled })} />
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-row-info">
                  <div className="settings-row-title">Run token budget</div>
                  <div className="settings-row-desc">
                    Max tokens per agent run (in + out); the run stops when exceeded. 0 = unlimited
                  </div>
                </div>
                <div className="settings-row-control">
                  <input
                    className="settings-input"
                    type="number"
                    min={0}
                    step={10000}
                    value={settings.agentBudgetTokens}
                    onChange={(e) => onChange({ agentBudgetTokens: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                  />
                </div>
              </div>
            </div>
          )}

          {category === 'security' && (
            <div className="wb-settings-section">
              <h2>Security Manager</h2>
              <p className="wb-settings-desc">
                Scans the workspace for leaked credentials, blocks dangerous commands from AI tools,
                and redacts secrets from model output. Findings feed into every agent's guard rails.
              </p>
              <div className="wb-security-scanrow">
                <div className="wb-update-text">
                  <span className="wb-update-label">Workspace scan</span>
                  <span className="wb-update-status">
                    {securityReport?.scannedAt
                      ? `${securityReport.filesScanned} files scanned · ${new Date(securityReport.scannedAt).toLocaleTimeString()}`
                      : 'Not scanned yet — runs automatically when a folder is opened'}
                  </span>
                </div>
                <div className="wb-about-actions">
                  <button type="button" className="wb-secondary-btn" disabled={securityScanning} onClick={() => void handleSecurityScan()}>
                    {securityScanning ? 'Scanning…' : 'Scan Workspace'}
                  </button>
                </div>
              </div>
              <div className="wb-security-scanrow">
                <div className="wb-update-text">
                  <span className="wb-update-label">Protected files</span>
                  <span className="wb-update-status">
                    .env, key files and credential stores are hidden from AI tools. Writes are always blocked.
                  </span>
                </div>
                <Toggle
                  on={allowEnvRead}
                  label="Allow AI to read .env files"
                  onClick={() => handleToggleEnvRead(!allowEnvRead)}
                />
              </div>
              {securityReport && (
                <div className="wb-severity-row">
                  {(['critical', 'high', 'medium', 'low'] as const).map((sev) => (
                    <span key={sev} className={`wb-severity-chip is-${sev}`}>{sev}: {securityReport.counts[sev]}</span>
                  ))}
                </div>
              )}
              {securityReport && securityReport.findings.length > 0 && (
                <div className="wb-findings-list">
                  {securityReport.findings.slice(0, 20).map((f: SecurityFinding) => (
                    <div key={f.id} className="wb-finding-row">
                      <span className={`wb-severity-chip is-${f.severity}`}>{f.severity}</span>
                      <span className="wb-finding-detail">
                        {f.file ? `${f.file}${f.line ? `:${f.line}` : ''} — ` : ''}{f.detail}
                      </span>
                    </div>
                  ))}
                  {securityReport.findings.length > 20 && (
                    <div className="wb-finding-row"><span className="wb-finding-detail">…and {securityReport.findings.length - 20} more</span></div>
                  )}
                </div>
              )}
              {securityReport && securityReport.findings.length === 0 && securityReport.scannedAt && (
                <p className="wb-settings-desc">No known secrets or dangerous patterns found. Placeholder values are ignored.</p>
              )}
              <h2>AI Engine</h2>
              <p className="wb-settings-desc">Token usage per agent role, and outputs sanitized for leaked secrets.</p>
              <dl className="wb-about-grid">
                <dt>Model calls</dt><dd>{engineStats?.totalCalls ?? 0}</dd>
                <dt>Tokens in</dt><dd>{(engineStats?.tokensIn ?? 0).toLocaleString()}</dd>
                <dt>Tokens out</dt><dd>{(engineStats?.tokensOut ?? 0).toLocaleString()}</dd>
                <dt>Sanitized outputs</dt><dd>{engineStats?.sanitizedOutputs ?? 0}</dd>
              </dl>
              {engineStats && Object.keys(engineStats.byRole).length > 0 && (
                <dl className="wb-about-grid">
                  {Object.entries(engineStats.byRole).map(([role, usage]) => (
                    <React.Fragment key={role}>
                      <dt>{role}</dt>
                      <dd>{usage.calls} call{usage.calls === 1 ? '' : 's'} · ↑{usage.tokensIn.toLocaleString()} ↓{usage.tokensOut.toLocaleString()}</dd>
                    </React.Fragment>
                  ))}
                </dl>
              )}
              {securityAudit.length > 0 && (
                <>
                  <h2>Audit Log</h2>
                  <div className="wb-findings-list">
                    {securityAudit.slice(0, 10).map((event, i) => (
                      <div key={i} className="wb-finding-row">
                        <span className={`wb-severity-chip ${event.severity ? `is-${event.severity}` : 'is-info'}`}>{event.kind}</span>
                        <span className="wb-finding-detail">{new Date(event.at).toLocaleTimeString()} — {event.detail}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {category === 'about' && (
            <div className="wb-settings-section">
              <h2>About Purple IDE</h2>
              <p className="wb-settings-desc">A desktop code workbench built with Electron, React, Monaco and local Ollama models.</p>
              <dl className="wb-about-grid">
                <dt>Application</dt><dd>{appInfo?.name || 'Purple IDE'}</dd>
                <dt>Version</dt><dd>{appInfo?.version || '0.1.0'}</dd>
                <dt>Electron</dt><dd>{appInfo?.electron || '—'}</dd>
                <dt>Chromium</dt><dd>{appInfo?.chrome || '—'}</dd>
                <dt>Node.js</dt><dd>{appInfo?.node || '—'}</dd>
                <dt>Platform</dt><dd>{appInfo?.platform || navigator.platform}</dd>
              </dl>
              <div className="wb-update-row">
                <div className="wb-update-text">
                  <span className="wb-update-label">Updates</span>
                  <span className={`wb-update-status${updateStatus?.state === 'downloaded' ? ' is-ready' : ''}`}>{updateStateLine}</span>
                  {updateStatus?.notes && updateStatus.state === 'downloaded' && (
                    <span className="wb-update-notes">{updateStatus.notes}</span>
                  )}
                </div>
                <div className="wb-about-actions">
                  {updateStatus?.state === 'downloaded' ? (
                    <button type="button" className="wb-primary-btn" onClick={() => void window.electronAPI.installUpdate()}>Restart to Update</button>
                  ) : (
                    <button
                      type="button"
                      className="wb-secondary-btn"
                      disabled={updateChecking || updateStatus?.state === 'downloading'}
                      onClick={() => void handleCheckForUpdate()}
                    >
                      {updateChecking ? 'Checking…' : 'Check for Updates'}
                    </button>
                  )}
                  <button type="button" className="wb-secondary-btn" onClick={() => void window.electronAPI.showAbout()}>System About</button>
                </div>
              </div>
              <p className="wb-settings-credit">Icons: Codicons by Microsoft, CC BY 4.0. Editor: Monaco (MIT). See THIRD_PARTY_NOTICES.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SettingsView;
