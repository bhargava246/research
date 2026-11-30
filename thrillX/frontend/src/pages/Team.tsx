import { useState } from 'react';
import { api } from '../api';
import { Async, Badge, Field, Modal, useAction, useLoad } from '../ui';
import { useAuth } from '../auth';

export default function Team() {
  const { me } = useAuth(); const d = useLoad(() => api.get('/team'), []); const trips = useLoad(() => api.get('/trips'), []); const { run, busy } = useAction(); const [add, setAdd] = useState(false);
  const [f, setF] = useState({ name: '', phone: '', email: '', role: 'captain', tripIds: [] as string[] });
  const toggle = (id: string, list: string[]) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  return <div className="col"><div className="row between"><h1>Team</h1><button className="btn primary" onClick={() => setAdd(true)}>+ Invite</button></div>
    <p className="small muted">Staff sign in with their phone or email + OTP. Captains only see the trips assigned to them.</p>
    <Async s={d}>{(rows) => <div className="col">{rows.map((u: any) => <div className="card" key={u._id}><div className="row between"><div><strong>{u.name}</strong> <Badge tone={u.role === 'owner' ? 'brand' : undefined}>{u.role}</Badge>{u.disabled && <Badge tone="bad">disabled</Badge>}<div className="small muted">{u.email ?? ''} {u.phone ? `+${u.phone}` : ''}</div></div>
      {u._id !== me!.user._id && <div className="row"><button className="btn sm" onClick={() => run(async () => { await api.put(`/team/${u._id}`, { disabled: !u.disabled }); await d.reload(); })}>{u.disabled ? 'Enable' : 'Disable'}</button><button className="btn sm ghost" onClick={() => run(async () => { await api.del(`/team/${u._id}`); await d.reload(); }, 'Removed')}>Remove</button></div>}</div>
      {u.role === 'captain' && <div className="mt small"><b>Assigned trips:</b><div className="row">{trips.data?.map((t: any) => <label key={t._id} className="row" style={{ cursor: 'pointer', margin: 0 }}><input type="checkbox" style={{ width: 18, height: 18, minHeight: 0 }} checked={u.tripIds.includes(t._id)} onChange={() => run(async () => { await api.put(`/team/${u._id}`, { tripIds: toggle(t._id, u.tripIds) }); await d.reload(); })} />{t.title}</label>)}</div></div>}</div>)}</div>}</Async>
    {add && <Modal title="Invite staff" onClose={() => setAdd(false)}><form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.post('/team', { name: f.name, role: f.role, tripIds: f.tripIds, ...(f.phone && { phone: f.phone }), ...(f.email && { email: f.email }) }); setAdd(false); await d.reload(); }, 'Invited — they can sign in with OTP'); }}>
      <Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Phone"><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" /></Field><Field label="or Email"><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      <Field label="Role"><select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="captain">Captain (assigned trips only)</option><option value="owner">Owner (full access)</option></select></Field>
      {f.role === 'captain' && <Field label="Trips">{trips.data?.map((t: any) => <label key={t._id} className="row" style={{ cursor: 'pointer' }}><input type="checkbox" style={{ width: 18, height: 18, minHeight: 0 }} checked={f.tripIds.includes(t._id)} onChange={() => setF({ ...f, tripIds: toggle(t._id, f.tripIds) })} />{t.title}</label>)}</Field>}
      <button className="btn primary" disabled={busy || (!f.phone && !f.email)}>Send invite</button></form></Modal>}</div>;
}
