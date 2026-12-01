import { api } from './api';
import { toast } from './stores';

/**
 * Shared plugin update flow: runs the staged update and,
 * when the server answers `approval-required` (scope escalation), hands the
 * payload to `onApproval` so the caller can show a confirmation dialog.
 * `risk-required` (unverified package) is thrown — the caller surfaces it
 * as an error toast; the retry carries acknowledgeRisk=true.
 */
export async function applyPluginUpdate(
  name: string,
  onApproval: (info: any) => Promise<void>
): Promise<void> {
  const res = await api.post(`/plugins/${name}/apply-update`, { approveScopes: false });
  if (res.status === 'approval-required') {
    await onApproval(res);
  } else if (res.status === 'risk-required') {
    throw new Error(res.note || 'unverified plugin — acknowledge the risk first');
  } else {
    toast({ title: 'Plugin updated', description: `${res.plugin}: ${res.from} → ${res.to}` });
  }
}

/** retry helper for the acknowledged-risk update */
export async function applyPluginUpdateAck(name: string, onApproval: (info: any) => Promise<void>): Promise<void> {
  const res = await api.post(`/plugins/${name}/apply-update`, { approveScopes: false, acknowledgeRisk: true });
  if (res.status === 'approval-required') {
    await onApproval(res);
  } else {
    toast({ title: 'Plugin updated', description: `${res.plugin}: ${res.from} → ${res.to}` });
  }
}
