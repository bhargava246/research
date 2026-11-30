import { useEffect, useState } from 'react';
import { api, dtt } from '../api';
import { Async, Field, Tabs, useAction, useLoad } from '../ui';

export default function Settings() {
  const [tab, setTab] = useState('org');
  return <div><h1>Settings</h1><Tabs value={tab} onChange={setTab} tabs={[['org', 'Organization'], ['pay', 'Payments'], ['audit', 'Audit log'], ['plan', 'Plan']]} />{tab === 'org' && <Org />}{tab === 'pay' && <Pay />}{tab === 'audit' && <Audit />}{tab === 'plan' && <Plan />}</div>;
}
function useSettings() {
  const s = useLoad(() => api.get('/settings'), []); const { run, busy } = useAction();
  const save = (b: object) => run(async () => { await api.put('/settings', b); await s.reload(); }, 'Saved');
  return { s, save, busy };
}
function Org() {
  const { s, save, busy } = useSettings(); const [f, setF] = useState<any>(null);
  useEffect(() => { if (s.data) setF({ name: s.data.name, brand: s.data.brand, logoUrl: s.data.logoUrl ?? '', alertEmail: s.data.settings.alertEmail ?? '', holdMinutes: s.data.settings.holdMinutes, dailyCap: s.data.settings.dailyCap ?? '', minGapMs: s.data.settings.minGapMs ?? 3000 }); }, [s.data]);
  if (!f) return null;
  return <form className="card" onSubmit={(e) => { e.preventDefault(); void save({ name: f.name, brand: f.brand, logoUrl: f.logoUrl, alertEmail: f.alertEmail, holdMinutes: Number(f.holdMinutes), dailyCap: f.dailyCap === '' ? null : Number(f.dailyCap), minGapMs: Number(f.minGapMs) }); }}>
    <div className="grid g2"><Field label="Organization name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Brand name (used in messages & portal)"><input required value={f.brand} onChange={(e) => setF({ ...f, brand: e.target.value })} /></Field>
      <Field label="Logo URL"><input type="url" value={f.logoUrl} onChange={(e) => setF({ ...f, logoUrl: e.target.value })} placeholder="https://…" /></Field><Field label="Alert email (disconnects, handoffs)"><input type="email" value={f.alertEmail} onChange={(e) => setF({ ...f, alertEmail: e.target.value })} /></Field>
      <Field label="Seat hold time (minutes)"><input type="number" min={5} max={1440} value={f.holdMinutes} onChange={(e) => setF({ ...f, holdMinutes: e.target.value })} /></Field></div>
    <h3 className="mt mb">Sending limits</h3><div className="grid g2"><Field label="Daily send cap override" hint="Leave empty for the safe default (lower during warm-up)"><input type="number" min={1} value={f.dailyCap} onChange={(e) => setF({ ...f, dailyCap: e.target.value })} /></Field><Field label="Minimum gap between messages (ms)"><input type="number" min={1000} max={60000} value={f.minGapMs} onChange={(e) => setF({ ...f, minGapMs: e.target.value })} /></Field></div>
    <button className="btn primary" disabled={busy}>Save</button></form>;
}
function Pay() {
  const { s, save, busy } = useSettings(); const [f, setF] = useState({ provider: 'mock', keyId: '', keySecret: '', webhookSecret: '' });
  useEffect(() => { const g = s.data?.settings.paymentGateway; if (g) setF((x) => ({ ...x, provider: g.provider ?? 'mock', keyId: g.keyId ?? '' })); }, [s.data]);
  return <Async s={s}>{(d) => <form className="card" onSubmit={(e) => { e.preventDefault(); void save({ gateway: { provider: f.provider, keyId: f.keyId || undefined, keySecret: f.keySecret || undefined, webhookSecret: f.webhookSecret || undefined } }); setF({ ...f, keySecret: '', webhookSecret: '' }); }}>
    <Field label="Gateway"><select value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })}><option value="mock">Test mode (mock — no real money)</option><option value="razorpay">Razorpay</option></select></Field>
    {f.provider === 'razorpay' && <><div className="grid g2"><Field label="Key ID"><input value={f.keyId} onChange={(e) => setF({ ...f, keyId: e.target.value })} /></Field><Field label="Key secret" hint={d.settings.paymentGateway.hasSecret ? 'A secret is stored. Enter a new one to replace it.' : undefined}><input type="password" autoComplete="off" value={f.keySecret} onChange={(e) => setF({ ...f, keySecret: e.target.value })} /></Field>
      <Field label="Webhook secret" hint={d.settings.paymentGateway.hasWebhookSecret ? 'Stored.' : undefined}><input type="password" autoComplete="off" value={f.webhookSecret} onChange={(e) => setF({ ...f, webhookSecret: e.target.value })} /></Field></div>
      <div className="alert info small mb">In Razorpay → Webhooks add this URL and enable <b>payment_link.paid</b> and <b>payment.failed</b>:<br /><code style={{ wordBreak: 'break-all' }}>{d.webhookUrl}</code><br />Secrets are stored encrypted. Live mode needs a registered business.</div></>}
    <button className="btn primary" disabled={busy}>Save</button></form>}</Async>;
}
function Audit() {
  const d = useLoad(() => api.get('/audit'), []);
  return <Async s={d}>{(rows) => <div className="tbl-wrap"><table><thead><tr><th>When</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead><tbody>{rows.map((r: any) => <tr key={r._id}><td>{dtt(r.timestamp)}</td><td>{r.action}</td><td>{r.entity} {r.entity_id?.slice(-6)}</td><td className="small muted">{r.meta ? JSON.stringify(r.meta).slice(0, 80) : ''}</td></tr>)}</tbody></table></div>}</Async>;
}
function Plan() {
  const s = useLoad(() => api.get('/settings'), []);
  return <Async s={s}>{(d) => <div className="card"><h3>Your plan: {d.plan}</h3><p className="small muted">Pilot is free for 30–60 days. Billing is managed by the TripDesk team during the pilot — contact us to switch to a founding-rate plan.</p></div>}</Async>;
}
