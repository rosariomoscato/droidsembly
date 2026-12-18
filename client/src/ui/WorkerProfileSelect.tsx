// Shared by direct hiring, hiring approvals and an existing cloud worker's Setup.
import type { MachineHost } from '../../../shared/types';
import { supportsWorkerProfile, WORKER_PROFILES, type WorkerProfile } from '../../../shared/workerProfiles';
import { T, useT } from '../i18n';

export function WorkerProfileSelect({ host, value, onChange, disabled }: { host?: MachineHost; value?: WorkerProfile; onChange(value: WorkerProfile): void; disabled?: boolean }) {
  const t = useT();
  return <label className="field">
    <span><T>Work profile</T></span>
    <select aria-label={t('Work profile')} value={supportsWorkerProfile(host, value) ? value ?? 'generic' : 'generic'} disabled={disabled} onChange={e => onChange(e.target.value as WorkerProfile)}>
      {WORKER_PROFILES.filter(p => supportsWorkerProfile(host, p.id)).map(p => <option key={p.id} value={p.id}>{t(p.label)}</option>)}
    </select>
  </label>;
}
