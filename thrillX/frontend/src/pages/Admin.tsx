import { Link, Route, Routes } from 'react-router-dom';
import { api, dt, dtt } from '../api';
import { Async, Badge, Status, useAction, useLoad } from '../ui';

export default function Admin() {
  return <Routes><Route index element={<Tenants />} /><Route path="sessions" element={<Sessions />} /><Route path="usage" element={<Usage />} /></Routes>;
}
function Tenants() {
  const d = useLoad(() => api.get('/admin/tenants'), []); const { run } = useAction();
  return <div className="col"><h1>Tenants</h1><Async s={d}>{(rows) => <div className="tbl-wrap"><table><thead><tr><th>Name</th><th>Owner</th><th>Plan</th><th>WhatsApp</th><th>Bot</th><th>Phase-2 features</th><th>Created</th><th /></tr></thead><tbody>{rows.map((t: any) => <tr key={t._id}><td><strong>{t.name}</strong>{t.suspended && <> <Badge tone="bad">suspended</Badge></>}</td><td className="small">{t.owner?.name}<div className="muted">{t.owner?.email ?? (t.owner?.phone ? `+${t.owner.phone}` : '')}</div></td>
    <td><select style={{ minHeight: 34, padding: '4px 8px' }} value={t.plan} onChange={(e) => run(async () => { await api.put(`/admin/tenants/${t._id}`, { plan: e.target.value }); await d.reload(); }, 'Plan updated')}><option>pilot</option><option>founding</option><option>standard</option></select></td><td><Status s={t.whatsapp_status} /></td><td>{t.botEnabled ? <Badge tone="ok">on</Badge> : <Badge>off</Badge>}<div className="small muted">bookings: {t.bookingMode}</div></td><td>{(['broadcasts', 'travelerExpenses', 'waitlist'] as const).map((k) => <label key={k} className="row small" style={{ cursor: 'pointer', margin: 0 }}><input type="checkbox" style={{ width: 16, height: 16, minHeight: 0 }} checked={t.features[k]} onChange={(e) => run(async () => { await api.put(`/admin/tenants/${t._id}`, { features: { [k]: e.target.checked } }); await d.reload(); })} />{k}</label>)}</td><td>{dt(t.createdAt)}</td>
    <td><button className="btn sm" onClick={() => run(async () => { await api.put(`/admin/tenants/${t._id}`, { suspended: !t.suspended }); await d.reload(); })}>{t.suspended ? 'Unsuspend' : 'Suspend'}</button></td></tr>)}</tbody></table></div>}</Async></div>;
}
function Sessions() {
  const d = useLoad(() => api.get('/admin/sessions'), []);
  return <div className="col"><h1>Session health</h1><Async s={d}>{(rows) => <div className="tbl-wrap"><table><thead><tr><th>Tenant</th><th>Status</th><th>Number</th><th>Last seen</th><th>Sent today</th><th>Disconnects (7d)</th><th>Flag</th></tr></thead><tbody>{rows.map((s: any) => <tr key={s._id}><td>{s.tenantName}</td><td><Status s={s.status} />{s.paused && <Badge tone="warn">paused</Badge>}</td><td>{s.number ? `+${s.number}` : '—'}</td><td>{dtt(s.last_seen)}</td><td>{s.daily_sent}</td><td>{s.disconnects.filter((x: any) => new Date(x.at).getTime() > Date.now() - 7 * 86400_000).length}</td><td>{s.flagged ? <Badge tone="bad">⚠ review</Badge> : '—'}</td></tr>)}</tbody></table></div>}</Async></div>;
}
function Usage() {
  const d = useLoad(() => api.get('/admin/usage'), []);
  return <div className="col"><h1>Usage & queues</h1><Async s={d}>{(u) => <>
    <div className="grid g4">{Object.entries(u.queue).map(([k, v]) => <div key={k} className="card stat"><div className="l">{k.replace(/([A-Z])/g, ' $1')}</div><div className="v">{v as number}</div></div>)}</div>
    <div className="tbl-wrap"><table><thead><tr><th>Tenant</th><th>Messages (30d)</th><th>LLM replies (30d)</th><th>Documents</th><th>Storage</th><th>Photos</th></tr></thead><tbody>{u.tenants.map((t: any) => <tr key={t.tenantId}><td>{t.name}</td><td>{t.messagesSent30d}</td><td>{t.llmReplies30d}</td><td>{t.documents}</td><td>{(t.storageBytes / 1048576).toFixed(1)} MB</td><td>{t.photos}</td></tr>)}</tbody></table></div><Link to="/admin" className="small">← Tenants</Link></>}</Async></div>;
}
