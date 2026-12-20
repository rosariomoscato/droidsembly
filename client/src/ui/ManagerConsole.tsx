import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LanguageSelect, T, useT } from '../i18n';
import { TeamStats } from './CareerCard';
import { PhoneAccess } from './PhoneAccess';
import { OpenCodeModelPicker, OpenCodeVariantSelect } from './OpenCodeModelPicker';
import { api } from '../api';
import { WorkerProfileSelect } from './WorkerProfileSelect';
import { supportsWorkerProfile } from '../../../shared/workerProfiles';
import { PreviewPill, PreviewSettings } from './AppViewer';
import { agentsOnRepo, pendingRequests, useStore, type ManagerTab } from '../store';
import { CEO_ID, DEFAULT_MAX_AGENTS, FLOOR_SEATS, type AgentCli, type EffortLevel, type OfficeUpdateView, type RepoView } from '../../../shared/types';
import { CLAUDE_MODELS, modelSuggestions } from '../../../shared/models';
import { CliOptions, CliSelect, cliName, EFFORTS, EffortSelect, LookEditor, LookSelect, ModelInput, NameInput, PromptPreview } from './AgentSettings';
import { CodingAgentTestNotice } from './CodingAgentTestNotice';
import { canPostpone, canUpdateNow, drainDeadline, officeUpdateText } from '../officeUpdate';
import { confirmDialog } from './Confirm';
import { IssueForm } from './KanbanView';
import { LiveTerminal } from './LiveTerminal';
import { MicButton } from './MicButton';
import { OpsTab } from './MissionConsole';
import { NotifySettings } from './NotifySettings';
import { ProfileSettings } from './ProfileSettings';
import { Panel } from './Overlays';
import { Resume } from './Phone';
import { AppStarterChat } from './AppStarter';
import { ProjectPicker } from './ProjectPicker';
import { StatusPill } from './TerminalView';
import { ThemeSettings } from './ThemeSettings';
import { TimeLapseTab } from './TimeLapse';
import { VoiceSettings } from './VoiceSettings';
import { CloudSettings } from './CloudSettings';
import { AccessibilitySettings } from './AccessibilitySettings';
import { OutsideSettings } from './OutsideSettings';
import { ResumeIssueButton } from './ResumeIssueButton';

async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch {
    return undefined; // api() already toasted the error
  }
}

// ---------- floors ----------

const NO_LAUNCHER = 'Start the office with npm run dev or npm start so it can install updates and restart itself.';

/** The office itself: the commit it runs and its own update. Hidden on servers that can't update themselves. */
function OfficeRow({ update }: { update: OfficeUpdateView }) {
  const t = useT();
  const language = useStore((s) => s.settings.language);
  const commit = useStore((s) => s.officeCommit);
  const autoUpdate = useStore((s) => s.settings.autoUpdate);
  const [busy, setBusy] = useState(false);
  const act = (action: 'now' | 'later') => {
    setBusy(true);
    void attempt(() => api.updateOffice(action)).finally(() => setBusy(false));
  };
  const deadline = drainDeadline(update);
  const pending = update.state !== 'none';
  const tone = update.state === 'failed' ? 'office-state-bad' : update.state === 'none' ? 'office-state-ok' : 'office-state-busy';
  const tip = (enabled: boolean, text: string) => (update.launcher ? (enabled ? t(text) : undefined) : t(NO_LAUNCHER));
  return (
    <div className="card office-card">
      <div className="row wrap">
        <span className="floor-badge office-badge" aria-hidden>
          🏢
        </span>
        <div className="grow">
          <b><T>Office</T></b> <span className="muted small"><T>running</T> {commit ? <code>{commit}</code> : t('an unknown commit')}</span>
          <div className={`small office-state ${tone}`} role="status">
            {officeUpdateText(update, language)}
          </div>
        </div>
        {pending && (
          <div className="office-actions" title={update.launcher ? undefined : t(NO_LAUNCHER)}>
            <button
              className="btn btn-small btn-good"
              disabled={busy || !canUpdateNow(update)}
              title={tip(canUpdateNow(update), 'Start nothing new, let running sessions finish, then update and restart the office')}
              onClick={() => act('now')}
            >
              <T>Update now</T>
            </button>
            <button className="btn btn-small btn-ghost" disabled={busy || !canPostpone(update)} title={tip(canPostpone(update), 'Keep working; ask again in 2 hours or when a newer commit lands')} onClick={() => act('later')}>
              <T>Later</T>
            </button>
          </div>
        )}
      </div>
      {update.detail && update.state !== 'failed' && <div className="muted small">{update.detail}</div>}
      {deadline && update.running > 0 && (
        <div className="muted small">{t('Sessions still running at {time} are stopped, and their work goes back to the queue.', { time: new Date(deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })}</div>
      )}
      {!update.launcher && pending && <div className="muted small">{t(NO_LAUNCHER)}</div>}
      {typeof autoUpdate === 'boolean' && (
        <label className="toggle" title={t('When an update is ready, start nothing new, let running sessions finish, then update and restart the office')}>
          <input type="checkbox" checked={autoUpdate} onChange={(e) => void attempt(() => api.updateSettings({ autoUpdate: e.target.checked }))} /> <T>Update automatically</T>
        </label>
      )}
    </div>
  );
}

function FloorRow({ repo, all }: { repo: RepoView; all: RepoView[] }) {
  const t = useT();
  const agents = useStore((s) => s.agents);
  const goToFloor = useStore((s) => s.goToFloor);
  const openOverlay = useStore((s) => s.openOverlay);
  // The office's own folder isn't fast-forwarded; its update is on the Office row instead.
  const officeFolder = useStore((s) => !!s.officeUpdate) && !!repo.folderSync?.startsWith('update ready');
  const team = agentsOnRepo(agents, repo.id);
  const others = all.filter((r) => r.id !== repo.id);
  const patch = (p: Parameters<typeof api.updateRepo>[1]) => void attempt(() => api.updateRepo(repo.id, p));
  return (
    <div className="card floor-card" style={{ ['--accent' as string]: repo.color }}>
      <div className="row">
        <span className="floor-badge">{repo.floor}</span>
        <div className="grow">
          <a href={repo.url} target="_blank" rel="noreferrer">
            <b>{repo.fullName}</b>
          </a>
          {repo.summary && <div className="small">🧠 {repo.summary}</div>}
          <div className="muted small">
            {t('{agents} agents · {issues} open issues · {pulls} open PRs · default branch', { agents: team.length, issues: repo.issues.length, pulls: repo.pulls.filter((p) => p.state === 'OPEN').length })} <code>{repo.defaultBranch}</code>
            {repo.cloneStatus !== 'ready' && ` · checkout: ${repo.cloneStatus}`}
          </div>
          <div className="muted small" title={t(repo.localPath ? 'Your own project folder' : 'A clone the office manages')}>
            📁 <code>{repo.checkoutPath}</code>
            {officeFolder ? t(' · the office’s own folder, updated from the Office row') : repo.folderSync && <span title={repo.folderSync}> · {repo.folderSync}</span>}{' '}
            <button className="btn btn-small btn-ghost" title={t('Fast-forward it to GitHub’s default branch, when that’s safe')} onClick={() => void attempt(() => api.syncFolder(repo.id))}>
              <T>⟳ Sync now</T>
            </button>
          </div>
          {repo.cloneError && <div className="term-error small"><T>clone failed:</T> {repo.cloneError}</div>}
          {repo.syncError && <div className="term-error small"><T>sync failed:</T> {repo.syncError}</div>}
        </div>
        <input type="color" value={repo.color} onChange={(e) => patch({ color: e.target.value })} title={t('Floor colour')} aria-label={t('Floor {floor} colour', { floor: repo.floor })} />
        <button className="btn btn-small" onClick={() => goToFloor(repo.floor)}>
          <T>Visit</T>
        </button>
      </div>
      <div className="row wrap">
        <label className="toggle">
          <input type="checkbox" checked={repo.autoAssign} onChange={(e) => patch({ autoAssign: e.target.checked })} /> <T>⚡ Auto-assign issues</T>
        </label>
        <label className="toggle" title={t('Merge a PR as soon as QA has signed off on its latest commit and GitHub’s checks are green')}>
          <input type="checkbox" checked={repo.autoMerge} onChange={(e) => patch({ autoMerge: e.target.checked })} /> <T>🔀 Auto-merge</T>
        </label>
        <label className="toggle">
          <input type="checkbox" checked={repo.browserTesting} onChange={(e) => patch({ browserTesting: e.target.checked })} /> <T>🌐 Browser testing (Playwright MCP)</T>
        </label>
        <span className="spacer" />
        <button
          className="btn btn-small btn-ghost"
          onClick={() => {
            void confirmDialog({
              tone: 'danger',
              title: t('Disconnect {repo}?', { repo: repo.fullName }),
              body: t(repo.localPath ? 'Everyone on this floor is let go. Nothing is deleted on GitHub, and your folder stays exactly as it is.' : 'Everyone on this floor is let go. Nothing is deleted on GitHub, and the local clone stays on disk.'),
              confirm: t('Disconnect'),
            }).then((ok) => ok && attempt(() => api.disconnectRepo(repo.id)));
          }}
        >
          <T>Disconnect</T>
        </button>
      </div>
      {others.length > 0 && (
        <div className="row wrap links">
          <span className="muted small"><T>🔗 Agents here may read:</T></span>
          {others.map((o) => (
            <label key={o.id} className="toggle small">
              <input
                type="checkbox"
                checked={repo.links.includes(o.id)}
                onChange={(e) => patch({ links: e.target.checked ? [...repo.links, o.id] : repo.links.filter((l) => l !== o.id) })}
              />
              {o.fullName}
            </label>
          ))}
        </div>
      )}
      <details className="small preview-details">
        <summary>
          <T>🖥️ App preview ·</T> <PreviewPill status={repo.preview.status} />
          {repo.previewConfig.command ? (
            <>
              {' '}
              <code>{repo.previewConfig.command}</code>
            </>
          ) : (
            <> <T>auto-detected command</T></>
          )}
        </summary>
        <PreviewSettings repo={repo} />
        <button className="btn btn-small" onClick={() => openOverlay({ kind: 'app', repoId: repo.id })}>
          <T>Open the app viewer</T>
        </button>
      </details>
    </div>
  );
}

function FloorsTab() {
  const repos = useStore((s) => s.repos);
  const officeUpdate = useStore((s) => s.officeUpdate);
  return (
    <div className="tab-grid">
      <div>
        {officeUpdate && <OfficeRow update={officeUpdate} />}
        <h3 className="section"><T>🏢 Floors</T></h3>
        {repos.length === 0 && <p className="muted"><T>No floors yet. Add a project →</T></p>}
        {[...repos].sort((a, b) => a.floor - b.floor).map((r) => (
          <FloorRow key={r.id} repo={r} all={repos} />
        ))}
      </div>
      <div className="card">
        <h3><T>➕ Add a project</T></h3>
        <ProjectPicker />
      </div>
    </div>
  );
}

// ---------- CEO ----------

function FloorBrief({ repo }: { repo: RepoView }) {
  const t = useT();
  const [mission, setMission] = useState(repo.mission);
  useEffect(() => setMission(repo.mission), [repo.mission]);
  return (
    <div className="card floor-card" style={{ ['--accent' as string]: repo.color }}>
      <div className="row">
        <span className="floor-badge">{repo.floor}</span>
        <div className="grow">
          <b>{repo.fullName}</b>
          <div className="muted small">{repo.summary ? `🧠 ${repo.summary}` : t('The CEO has not studied this floor yet.')}</div>
        </div>
        <button className="btn btn-small btn-ghost" onClick={() => void attempt(() => api.onboardFloor(repo.id))} title={t('Study the repo again and rethink the plan and the team’s size')}>
          <T>Re-study</T>
        </button>
      </div>
      <textarea value={mission} onChange={(e) => setMission(e.target.value)} rows={2} placeholder={t('Brief: what should this floor build next? The CEO turns it into issues and a team size.')} />
      <div className="row">
        <button className="btn btn-small" disabled={mission === repo.mission} onClick={() => void attempt(() => api.updateRepo(repo.id, { mission }))}>
          <T>Save brief</T>
        </button>
        <span className="spacer" />
        <button className="btn btn-small btn-good" disabled={!mission.trim()} onClick={() => void attempt(() => api.planFloor(repo.id, mission))}>
          <T>🧠 Ask the CEO to plan it</T>
        </button>
      </div>
      <details className="small">
        <summary>{t(repo.qaBrief ? 'QA brief' : 'QA brief — not filled in yet')}</summary>
        <textarea
          key={repo.qaBrief}
          rows={4}
          defaultValue={repo.qaBrief}
          placeholder={t('What every QA pass must check on this project.')}
          onBlur={(e) => e.target.value !== repo.qaBrief && void attempt(() => api.updateRepo(repo.id, { qaBrief: e.target.value }))}
        />
      </details>
    </div>
  );
}

function CeoTab() {
  const t = useT();
  const terminal = useStore((s) => s.settings.runtime === 'terminal');
  const ceo = useStore((s) => s.agents[CEO_ID]);
  const log = useStore((s) => s.logs[CEO_ID]) ?? [];
  const info = useStore((s) => s.ceo);
  const repos = useStore((s) => s.repos);
  const requests = useStore((s) => s.requests);
  const openOverlay = useStore((s) => s.openOverlay);
  const [text, setText] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log.length]);
  if (!ceo) return <p className="muted"><T>The corner office is empty.</T></p>;
  const working = ceo.status === 'working';
  const pending = pendingRequests(requests);
  const send = (t: string) => {
    if (!t.trim()) return;
    setText('');
    void attempt(() => api.messageCeo(t));
  };
  const decided = requests.filter((r) => r.status !== 'pending').slice(-6).reverse();
  return (
    <div className="tab-grid">
      <div>
        <div className="card">
          <div className="row wrap">
            <span className="avatar" style={{ background: ceo.color }}>
              {ceo.name[0]}
            </span>
            <NameInput agent={ceo} style={{ maxWidth: 140, minWidth: 100, fontWeight: 700 }} />
            <span className="muted small">CEO</span>
            <StatusPill status={ceo.status} />
            <span className="spacer" />
            {terminal && <CliSelect agent={ceo} style={{ width: 130 }} />}
            <ModelInput agent={ceo} style={{ maxWidth: 240, minWidth: 180, flex: '1 1 180px' }} />
            <EffortSelect agent={ceo} style={{ width: 'auto' }} />
          </div>
          {terminal && <CodingAgentTestNotice />}
          {terminal && ceo.cli === 'opencode' && <p className="muted small"><T>Model: provider/model, or provider/model#variant for reasoning. Empty uses the OpenCode default.</T></p>}
          <div className="small">
            <b><T>Now:</T></b> {working ? info.job?.label : t('free')}
            {info.queue.length > 0 && (
              <>
                {' '}
                · <b><T>Up next:</T></b> {info.queue.map((j) => j.label).join(' → ')}
              </>
            )}
          </div>
          <div className="muted small">
            {info.nextReviewAt ? t('Next company review around {time} (skipped if nothing changed).', { time: new Date(info.nextReviewAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }) : t('Periodic reviews are off (Settings).')}
          </div>
          <PromptPreview agent={ceo} />
          {ceo.terminal ? (
            <LiveTerminal agentId={ceo.id} className="ceo-term" />
          ) : (
            <div className="term ceo-term" ref={scroller}>
              {log.length === 0 && <div className="term-line term-system"><T>(nothing yet)</T></div>}
              {log.map((l) => (
                <div key={l.id} className={`term-line term-${l.kind}`}>
                  {l.text || ' '}
                </div>
              ))}
            </div>
          )}
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              send(text);
            }}
          >
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('Message {name} (or press P anywhere for your phone)…', { name: ceo.name })} />
            <MicButton kind="console" value={text} onChange={setText} onSend={send} />
            <button className="btn" disabled={!text.trim()}>
              <T>Send</T>
            </button>
          </form>
          <div className="row">
            {working && (
              <button className="btn btn-small btn-bad" onClick={() => void attempt(() => api.stop(ceo.id))}>
                <T>■ Stop</T>
              </button>
            )}
            <button className="btn btn-small" disabled={repos.length === 0} onClick={() => void attempt(() => api.ceoReview())}>
              <T>🔎 Review the company now</T>
            </button>
            <button className="btn btn-small" onClick={() => openOverlay({ kind: 'phone', tab: 'chat' })}>
              <T>📱 Open the phone</T>
            </button>
          </div>
        </div>
      </div>
      <div>
        <h3 className="section"><T>📄 Team changes</T> {pending.length > 0 && <span className="badge">{pending.length}</span>}</h3>
        {pending.length === 0 && <p className="muted small"><T>None waiting. The CEO grows or shrinks a floor’s team when its work calls for it (Settings → Team changes from the CEO).</T></p>}
        {pending.map((r) => (
          <Resume key={r.id} req={r} />
        ))}
        {decided.length > 0 && (
          <details className="small" style={{ marginBottom: 12 }}>
            <summary><T>Recent decisions</T></summary>
            {decided.map((r) => (
              <Resume key={r.id} req={r} />
            ))}
          </details>
        )}
        <h3 className="section"><T>🗺️ Project briefs</T></h3>
        {repos.length === 0 && <p className="muted small"><T>Connect a repo first.</T></p>}
        {[...repos].sort((a, b) => a.floor - b.floor).map((r) => (
          r.appStarter
            ? <div key={r.id} className="card app-plan-console"><AppStarterChat repo={r} navigation={null} /></div>
            : <FloorBrief key={r.id} repo={r} />
        ))}
      </div>
    </div>
  );
}

// ---------- team ----------

interface NewAgent {
  name: string;
  cli: AgentCli | '';
  model: string;
  effort: EffortLevel | '';
  host?: import('../../../shared/types').MachineHost | '';
  profile?: import('../../../shared/workerProfiles').WorkerProfile;
}

const NO_SETUP: NewAgent = { name: '', cli: '', model: '', effort: '' };

/** A floor's "+ Agent": an optional name and their coding agent, model and effort ('' = the office's defaults). */
function AddAgent({ repo, size }: { repo: RepoView; size: number }) {
  const t = useT();
  const settings = useStore((s) => s.settings);
  const clis = useStore((s) => s.clis);
  const [draft, setDraft] = useState<NewAgent>(NO_SETUP);
  const [busy, setBusy] = useState(false);
  const host = draft.host || settings.cloud.machineKind;
  const cloud = host === 'box';
  const terminal = cloud || settings.runtime === 'terminal';
  const cli = terminal ? draft.cli || settings.defaultCli : 'claude';
  const full = size >= settings.maxAgents;
  const edit = (p: Partial<NewAgent>) => setDraft({ ...draft, ...p });
  const add = () => {
    setBusy(true);
    const { name, ...setup } = draft;
    void attempt(() => api.hireAgent(repo.id, { ...setup, profile: supportsWorkerProfile(host, setup.profile) ? setup.profile : 'generic', name: name.trim() || undefined }))
      .then((a) => a && setDraft(NO_SETUP))
      .finally(() => setBusy(false));
  };
  return (
    <div className="row wrap">
      <input value={draft.name} onChange={(e) => edit({ name: e.target.value })} placeholder={t('Name (optional)')} maxLength={24} aria-label={t('New agent’s name on floor {floor}', { floor: repo.floor })} style={{ maxWidth: 150 }} />
      {terminal && (
        <select value={draft.cli} onChange={(e) => edit({ cli: e.target.value as AgentCli | '' })} aria-label={t('New agent’s coding agent')} style={{ width: 'auto' }}>
          <option value="">{cliName(clis, settings.defaultCli)} {t('(default)')}</option>
          <CliOptions clis={clis} cloud={cloud} />
        </select>
      )}
      <input value={draft.model} onChange={(e) => edit({ model: e.target.value })} list={`new-agent-models-${repo.floor}`} placeholder={t('default model')} aria-label={t('New agent’s model')} style={{ maxWidth: 150 }} />
      {cli === 'opencode' && <OpenCodeModelPicker value={draft.model} repo={repo.id} disabled={cloud} inherited={settings.defaultCli === 'opencode' ? settings.defaultModel : undefined} onSelect={(model) => edit({ model })} />}
      <datalist id={`new-agent-models-${repo.floor}`}>
        {modelSuggestions(cli).map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      {cli === 'opencode' ? <OpenCodeVariantSelect value={draft.model} repo={repo.id} disabled={cloud} inherited={settings.defaultCli === 'opencode' ? settings.defaultModel : undefined} onSelect={(model) => edit({ model })} /> : <select value={draft.effort} onChange={(e) => edit({ effort: e.target.value as EffortLevel | '' })} aria-label={t('New agent’s effort')} style={{ width: 'auto' }}>
        <option value="">{t('default effort ({effort})', { effort: settings.defaultEffort })}</option>
        {EFFORTS.map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>}
      <label className="field"><span><T>Works on</T></span><select aria-label={t('New agent’s host')} value={draft.host ?? ''} onChange={e => {
        const nextHost = e.target.value as 'box' | 'local' | '';
        edit({ host: nextHost, profile: supportsWorkerProfile(nextHost || settings.cloud.machineKind, draft.profile) ? draft.profile : 'generic' });
      }}>
        <option value="">{t('(default)')}</option><option value="local">{t('🖥️ This computer')}</option><option value="box">☁️ Upstash Box</option>
      </select></label>
      <WorkerProfileSelect host={host} value={draft.profile} onChange={profile => edit({ profile })} />
      <span title={full ? t('Floor {floor} has its most agents ({count}): change it in Settings → Most agents per floor', { floor: repo.floor, count: settings.maxAgents }) : undefined}>
        <button className="btn btn-small btn-good" disabled={busy || full} onClick={add}>
          <T>+ Agent</T>
        </button>
      </span>
    </div>
  );
}

function TeamTab() {
  const t = useT();
  const repos = useStore((s) => s.repos);
  const agents = useStore((s) => s.agents);
  const settings = useStore((s) => s.settings);
  const openOverlay = useStore((s) => s.openOverlay);
  const terminal = settings.runtime === 'terminal';
  const [openLook, setOpenLook] = useState<string | null>(null);
  if (repos.length === 0) return <p className="muted"><T>Connect a repo first; agents need a floor to sit on.</T></p>;
  return (
    <div>
      <TeamStats />
      {[...repos].sort((a, b) => a.floor - b.floor).map((repo) => {
        const team = agentsOnRepo(agents, repo.id).filter((a) => a.role !== 'ceo');
        return (
          <div key={repo.id} className="card floor-card" style={{ ['--accent' as string]: repo.color }}>
            <div className="row wrap">
              <span className="floor-badge">{repo.floor}</span>
              <b className="grow">{repo.fullName}</b>
              <span className="muted small">
                {t('{count} of {max} agents', { count: team.length, max: settings.maxAgents })}
              </span>
            </div>
            <AddAgent repo={repo} size={team.length} />
            {team.length === 0 && <div className="muted small"><T>No one works here yet.</T></div>}
            <table className="team">
              <tbody>
                {team.map((a) => (
                  <Fragment key={a.id}>
                  <tr>
                    <td>
                      <span className="dot" style={{ background: a.color }} />
                    </td>
                    <td>
                      <NameInput agent={a} />
                      {a.host === 'box' && (
                        <span className="cloud-badge" title={t('Works in an Upstash Box: carries on when the office is closed')}>
                          ☁
                        </span>
                      )}
                    </td>
                    <td>
                      <button className="btn btn-small btn-ghost" aria-expanded={openLook === a.id} title={t('{name}’s look', { name: a.name })} onClick={() => setOpenLook(openLook === a.id ? null : a.id)}>
                        🎨
                      </button>
                    </td>
                    <td>
                      <StatusPill status={a.status} />
                    </td>
                    <td className="small">{a.status === 'idle' ? <span className="muted">—</span> : a.task === 'qa' ? t('testing PR #{number}', { number: a.prNumber ?? '?' }) : a.task === 'fix' ? t('fixing PR #{number}', { number: a.prNumber ?? '?' }) : `#${a.issueNumber ?? ''} ${a.issueTitle ?? ''}`.slice(0, 40)}</td>
                    {terminal && (
                      <td>
                        <CliSelect agent={a} style={{ width: 112 }} />
                      </td>
                    )}
                    <td>
                      <ModelInput agent={a} style={{ minWidth: 110 }} />
                    </td>
                    <td>
                      <EffortSelect agent={a} style={{ width: 124 }} />
                    </td>
                    <td className="nowrap">
                      {a.host === 'box' && a.needsSignIn && (
                        <>
                          <button className="btn btn-small btn-good" title={t('{name}’s cloud machine needs you to sign their coding agent in', { name: a.name })} onClick={() => openOverlay({ kind: 'terminal', agentId: a.id })}>
                            <T>🔑 Sign in</T>
                          </button>{' '}
                        </>
                      )}
                      <button className="btn btn-small" onClick={() => openOverlay({ kind: 'terminal', agentId: a.id })}>
                        <T>Terminal</T>
                      </button>{' '}
                      <button
                        className="btn btn-small btn-ghost"
                        onClick={() =>
                          void confirmDialog({ tone: 'danger', icon: '👋', title: t('Let {name} go?', { name: a.name }), body: t('Their worktree is removed. Branches they pushed stay on GitHub.'), confirm: t('Let {name} go', { name: a.name }) }).then(
                            (ok) => ok && attempt(() => api.fireAgent(a.id)),
                          )
                        }
                      >
                        <T>Let go</T>
                      </button>
                    </td>
                  </tr>
                  {openLook === a.id && (
                    <tr>
                      <td />
                      <td colSpan={terminal ? 8 : 7}>
                        <label className="row small">
                          <span><T>Agent identity</T></span>
                          <LookSelect agent={a} />
                        </label>
                        <LookEditor agent={a} />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}

// ---------- issues ----------

function IssuesTab({ initialRepo }: { initialRepo?: string }) {
  const t = useT();
  const repos = useStore((s) => s.repos);
  const allAgents = useStore((s) => s.agents);
  const [repoId, setRepoId] = useState(initialRepo ?? repos[0]?.id ?? '');
  const repo = repos.find((r) => r.id === repoId);
  const agents = useMemo(() => agentsOnRepo(allAgents, repoId), [allAgents, repoId]);
  if (repos.length === 0) return <p className="muted"><T>Connect a repo first.</T></p>;
  return (
    <div className="tab-grid">
      <div className="card">
        <h3><T>📝 File a new issue</T></h3>
        <select value={repoId} onChange={(e) => setRepoId(e.target.value)} aria-label={t('Floor')}>
          {repos.map((r) => (
            <option key={r.id} value={r.id}>
              {t('Floor {floor}', { floor: r.floor })} · {r.fullName}
            </option>
          ))}
        </select>
        {repo && <IssueForm key={repo.id} repoId={repo.id} agents={agents} />}
      </div>
      <div className="card">
        <h3>{t('Open issues on {repo}', { repo: repo?.fullName ?? '' })}</h3>
        <div className="repo-list tall">
          {repo?.issues.length === 0 && <div className="muted small"><T>None. Nice.</T></div>}
          {repo?.issues.map((i) => {
            const holder = agents.find((a) => a.role !== 'ceo' && a.task !== 'qa' && a.issueNumber === i.number && a.status !== 'idle');
            return (
              <div key={i.number} className="repo-row">
                <div>
                  <a href={i.url} target="_blank" rel="noreferrer">
                    #{i.number}
                  </a>{' '}
                  {i.title}
                  {i.labels.length > 0 && <div className="muted small">{i.labels.join(', ')}</div>}
                </div>
                <span className="repo-row-actions">
                  {holder ? (
                    <span className="agent-chip">
                      <span className="dot" style={{ background: holder.color }} />
                      {holder.name}
                    </span>
                  ) : (
                    <select value="" onChange={(e) => e.target.value && void attempt(() => api.assign(e.target.value, i.number))} aria-label={t('Assign issue #{number}', { number: i.number })}>
                      <option value="">{t('Assign…')}</option>
                      {agents
                        .filter((a) => a.role !== 'ceo' && a.status !== 'working' && a.status !== 'preparing')
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                    </select>
                  )}
                  {holder && <ResumeIssueButton agent={holder} repoId={repoId} issueNumber={i.number} />}
                  <button
                    className="btn btn-small btn-ghost"
                    title={t('Close it on GitHub as not planned')}
                    onClick={() =>
                      void confirmDialog({
                        tone: 'danger',
                        title: t('Close #{number}?', { number: i.number }),
                        body: holder ? t('“{title}” will be closed on GitHub as not planned, and {name} stops working on it.', { title: i.title, name: holder.name }) : t('“{title}” will be closed on GitHub as not planned.', { title: i.title }),
                        confirm: t('Close issue'),
                      }).then((ok) => ok && attempt(() => api.closeIssue(repo.id, i.number)))
                    }
                  >
                    <T>Close</T>
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ---------- settings ----------

function SettingsTab() {
  const t = useT();
  const settings = useStore((s) => s.settings);
  const clis = useStore((s) => s.clis);
  const user = useStore((s) => s.user);
  const machinesRoot = useStore((s) => s.machinesRoot);
  const demo = useStore((s) => s.demo);
  const version = useStore((s) => s.version);
  const commit = useStore((s) => s.officeCommit);
  const set = (p: Parameters<typeof api.updateSettings>[0]) => void attempt(() => api.updateSettings(p));
  const terminal = settings.runtime === 'terminal';
  const defaultCli = terminal ? settings.defaultCli : 'claude';
  return (
    <div className="tab-grid settings-grid">
      <PhoneAccess />
      <div className="card">
        <LanguageSelect />
        <h3><T>🧠 Agents</T></h3>
        {terminal && (
          <label className="field">
            <span><T>Default coding agent</T></span>
            <select value={settings.defaultCli} onChange={(e) => set({ defaultCli: e.target.value as AgentCli })}>
              <CliOptions clis={clis} />
            </select>
          </label>
        )}
        {terminal && <CodingAgentTestNotice />}
        <div className="field">
          <span><T>Default model</T>{terminal ? ` · ${cliName(clis, settings.defaultCli)}` : ''}</span>
          <input
            key={`${settings.defaultCli}:${settings.defaultModel}`}
            list={defaultCli === 'claude' ? 'models-s' : undefined}
            defaultValue={settings.defaultModel}
            placeholder={t('the agent’s own default')}
            onBlur={(e) => e.target.value !== settings.defaultModel && set({ defaultModel: e.target.value })}
          />
          <datalist id="models-s">
            {CLAUDE_MODELS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          {defaultCli === 'opencode' && <OpenCodeModelPicker value={settings.defaultModel} onSelect={(model) => set({ defaultModel: model })} />}
        </div>
        <label className="field">
          <span>{t(defaultCli === 'opencode' ? 'Default OpenCode variant' : 'Default effort')}</span>
          {defaultCli === 'opencode' ? <OpenCodeVariantSelect value={settings.defaultModel} onSelect={(model) => set({ defaultModel: model })} /> : <select value={settings.defaultEffort} onChange={(e) => set({ defaultEffort: e.target.value as EffortLevel })}>
            {EFFORTS.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>}
        </label>
        <p className="muted small">
          {t(terminal
            ? 'Each agent can use their own coding agent, model and effort (Team tab); choose Claude Code or OpenCode 2 for the CEO on the CEO tab. Claude Code reports every step; Codex and OpenCode are experimental: the office sees their task rather than each step. For OpenCode, choose reasoning with provider/model#variant. They can also run a model on this computer: name it ollama/…, lmstudio/…, llamacpp/… or omlx/….'
            : 'The Agent SDK runs Claude Code. Each agent can use their own model and effort (Team tab).')}
        </p>
        <label className="field">
          <span><T>Session limit</T></span>
          <input type="number" min={0} placeholder={t('No limit')} defaultValue={settings.sessionLimit || ''} onBlur={(e) => set({ sessionLimit: Number(e.target.value) || 0 })} />
        </label>
        <p className="muted small">
          <T>Leave empty so every agent with work runs at once. This is the office-wide session cap; quota limits are tracked separately in AI usage.</T>
        </p>
        <label className="field">
          <span><T>Sessions while pacing</T></span>
          <input
            key={settings.pacingSessions}
            type="number"
            min={1}
            max={32}
            defaultValue={settings.pacingSessions}
            onBlur={(e) => Number(e.target.value) !== settings.pacingSessions && set({ pacingSessions: Number(e.target.value) || 3 })}
          />
        </label>
        <p className="muted small"><T>After a usage warning, new issues start only below this session count on the affected quota. QA, fixes and the CEO continue unless that quota reaches a hard limit.</T></p>
        <label className="field">
          <span><T>Most agents per floor</T></span>
          <input
            key={settings.maxAgents}
            type="number"
            min={1}
            max={FLOOR_SEATS}
            defaultValue={settings.maxAgents}
            onBlur={(e) => {
              const n = Math.min(FLOOR_SEATS, Math.max(1, Math.round(Number(e.target.value)) || DEFAULT_MAX_AGENTS));
              if (n !== settings.maxAgents) set({ maxAgents: n });
            }}
          />
        </label>
        <p className="muted small">{t('At most {count}, one per desk. Adding agents past it is refused, by hand or by the CEO.', { count: FLOOR_SEATS })}</p>
        <h3><T>🧠 The CEO</T></h3>
        <div role="radiogroup" aria-label={t('Team changes from the CEO')}>
          <div className="small">
            <b><T>Team changes from the CEO</T></b>
          </div>
          <label className="toggle block">
            <input type="radio" name="scaling" checked={settings.scaling === 'approve'} onChange={() => set({ scaling: 'approve' })} />
            <span>
              <b><T>I approve each one</T></b> <T>(recommended): new agents wait in the lobby, where you can change their coding agent, model and effort before hiring them, and a let-go waits as an envelope on their desk.</T>
            </span>
          </label>
          <label className="toggle block">
            <input type="radio" name="scaling" checked={settings.scaling === 'auto'} onChange={() => set({ scaling: 'auto' })} />
            <span>
              <b><T>Apply straight away</T></b><T>, up to the most agents per floor. Idle agents leave first; busy ones finish their task.</T>
            </span>
          </label>
        </div>
        <label className="field">
          <span><T>Company review every (minutes, 0 = off)</T></span>
          <input type="number" min={0} max={1440} defaultValue={settings.ceoHeartbeatMin} onBlur={(e) => set({ ceoHeartbeatMin: Number(e.target.value) })} />
        </label>
        <p className="muted small"><T>A review checks team sizes, stuck PRs and floor profiles, and is skipped when nothing changed since the last one. It never files issues: new work only comes from you. The CEO’s own model and effort are on the CEO tab.</T></p>
      </div>
      <div className="card">
        <h3><T>⌨️ How agents run</T></h3>
        <label className="toggle block">
          <input type="radio" checked={settings.runtime === 'terminal'} onChange={() => set({ runtime: 'terminal' })} />
          <span>
            <b><T>Real terminals</T></b> <T>(recommended): every agent is its actual coding agent running in its own terminal. Open a desk to watch it live or type into it.</T>
          </span>
        </label>
        <label className="toggle block">
          <input type="radio" checked={settings.runtime === 'sdk'} onChange={() => set({ runtime: 'sdk' })} />
          <span>
            <b>Agent SDK</b><T>: Claude Code through the Claude Agent SDK, shown as a log of its steps. Claude Code only.</T>
          </span>
        </label>
        <p className="muted small">
          <T>Agents work like your own coding agents in a terminal, with your skills, MCP servers and settings, and don’t stop to ask. The office’s workflow (branches, pull requests, QA reporting back) is in their instructions.</T>
        </p>
        <h3><T>🏢 Company</T></h3>
        <label className="field">
          <span><T>Your name</T></span>
          <input defaultValue={settings.managerName} placeholder={user ?? t('Boss')} onBlur={(e) => e.target.value !== settings.managerName && set({ managerName: e.target.value })} />
        </label>
        <label className="field">
          <span><T>Company name</T></span>
          <input defaultValue={settings.companyName} placeholder="Droidsembly" onBlur={(e) => e.target.value !== settings.companyName && set({ companyName: e.target.value })} />
        </label>
        <label className="field">
          <span><T>The office dog's name</T></span>
          <input key={settings.dogName} defaultValue={settings.dogName} placeholder="Biscuit" maxLength={24} onBlur={(e) => e.target.value.trim() !== settings.dogName && set({ dogName: e.target.value })} />
        </label>
        <label className="field">
          <span><T>Projects folder (new projects are created here)</T></span>
          <input key={settings.projectsDir} defaultValue={settings.projectsDir} onBlur={(e) => e.target.value.trim() && e.target.value !== settings.projectsDir && set({ projectsDir: e.target.value })} />
        </label>
        <label className="field">
          <span><T>Free idle desks after (minutes, 0 = never)</T></span>
          <input
            key={settings.trimIdleDesksMin}
            type="number"
            min={0}
            max={10080}
            defaultValue={settings.trimIdleDesksMin}
            onBlur={(e) => e.target.value !== '' && Number(e.target.value) !== settings.trimIdleDesksMin && set({ trimIdleDesksMin: Number(e.target.value) })}
          />
        </label>
        <p className="muted small"><T>A desk left idle this long loses its node_modules and build output to save disk space. Its next task installs them again.</T></p>
        <div className="row">
          <button className="btn btn-small" onClick={() => set({ tutorialStep: 0 })}>
            <T>🧭 Replay the tour</T>
          </button>
        </div>
        <h3><T>ℹ️ Environment</T></h3>
        <div className="small">
          Droidsembly: <b>{version ?? t('unknown')}</b>
          {commit && (
            <>
              {' '}
              (<code>{commit}</code>)
            </>
          )}
          <br />
          GitHub: <b>{user ?? t('not signed in')}</b>
          {demo && ' (demo)'}
          <br />
          <T>Agents’ machines:</T> <code>{machinesRoot}</code>
        </div>
      </div>
      <ProfileSettings />
      <CloudSettings />
      <VoiceSettings />
      <OutsideSettings />
      <NotifySettings />
      <ThemeSettings />
    </div>
  );
}

/** card: open Mission control at this card (an alarm's id, or 'usage'). */
export function ManagerConsole({ initialTab, initialRepo, card }: { initialTab?: ManagerTab; initialRepo?: string; card?: string }) {
  const t = useT();
  const [tab, setTab] = useState<ManagerTab>(initialTab ?? 'floors');
  const pending = useStore((s) => pendingRequests(s.requests).length);
  const alarms = useStore((s) => s.ops.alarms.length + s.doctor.length);
  const tabs: [ManagerTab, string][] = [
    ['floors', '🏢 Floors & repos'],
    ['ops', `${t('🛰️ Mission control')}${alarms ? ` (${alarms})` : ''}`],
    ['ceo', `${t('🧠 CEO')}${pending ? ` (${pending})` : ''}`],
    ['team', '👩‍💻 Team'],
    ['issues', '📝 Issues'],
    ['settings', '⚙️ Settings'],
    ['timelapse', '📼 Time-lapse'],
    ['access', '♿ Accessibility'],
  ];
  return (
    <Panel wide className="cyan-panel" accent="#65d8ef" title="🧑‍💼 Manager's console">
      <div className="tabs" role="tablist" aria-label="Console">
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'tab-on' : ''}`} onClick={() => setTab(k)}>
            {t(label)}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel" aria-label={t(tabs.find(([k]) => k === tab)?.[1] ?? '')}>
        {tab === 'floors' && <FloorsTab />}
        {tab === 'ops' && <OpsTab card={card} />}
        {tab === 'ceo' && <CeoTab />}
        {tab === 'team' && <TeamTab />}
        {tab === 'issues' && <IssuesTab initialRepo={initialRepo} />}
        {tab === 'settings' && <SettingsTab />}
        {tab === 'timelapse' && <TimeLapseTab />}
        {tab === 'access' && (
          <div className="tab-grid a11y-grid">
            <AccessibilitySettings />
          </div>
        )}
      </div>
    </Panel>
  );
}
