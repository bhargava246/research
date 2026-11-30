import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, downloadCsv, dt, inr } from '../api';
import { Async, Badge, Empty, Field, Modal, useAction, useLoad } from '../ui';

export default function Customers() {
  const [search, setSearch] = useState(''); const [tag, setTag] = useState(''); const [notTag, setNotTag] = useState('');
  const q = new URLSearchParams({ ...(search && { search }), ...(tag && { tag }), ...(notTag && { notTag }) }).toString();
  const list = useLoad(() => api.get(`/customers?${q}`), [q]); const tags = useLoad(() => api.get('/customers/tags'), []);
  const [open, setOpen] = useState<string | null>(null); const [add, setAdd] = useState(false);
  return <div className="col">
    <div className="row between"><h1>Customers</h1><div className="row"><button className="btn" onClick={() => downloadCsv('/customers-export', 'customers.csv')}>⬇ Export CSV</button><button className="btn primary" onClick={() => setAdd(true)}>+ Add</button></div></div>
    <div className="card"><div className="row"><input style={{ flex: 2, minWidth: 180 }} placeholder="Search name or number" value={search} onChange={(e) => setSearch(e.target.value)} />
      <select style={{ flex: 1, minWidth: 150 }} value={tag} onChange={(e) => setTag(e.target.value)} aria-label="Has tag"><option value="">Has tag…</option>{tags.data?.map((t: any) => <option key={t.tag} value={t.tag}>{t.tag} ({t.count})</option>)}</select>
      <select style={{ flex: 1, minWidth: 150 }} value={notTag} onChange={(e) => setNotTag(e.target.value)} aria-label="Does not have tag"><option value="">…but not tag</option>{tags.data?.map((t: any) => <option key={t.tag} value={t.tag}>{t.tag}</option>)}</select></div>
      <div className="small muted mt">Segment example: “went on Manali 2026, not yet on Spiti 2027”.</div></div>
    <Async s={list}>{(cs) => !cs.length ? <Empty>No customers match.</Empty> : <div className="tbl-wrap"><table><thead><tr><th>Name</th><th>Phone</th><th>Tags</th><th>Trips</th><th>Spent</th><th>Consent</th></tr></thead><tbody>{cs.map((c: any) => <tr key={c._id} style={{ cursor: 'pointer' }} onClick={() => setOpen(c._id)}><td><strong>{c.name ?? '—'}</strong>{c.repeat && <> <Badge tone="brand">repeat</Badge></>}</td><td>+{c.phone}</td><td>{c.tags.map((t: string) => <Badge key={t}>{t}</Badge>)}</td><td>{c.trips}</td><td>{inr(c.spent)}</td><td>{c.opted_out ? <Badge tone="bad">opted out</Badge> : c.opted_in ? <Badge tone="ok">opted in</Badge> : <span className="muted small">—</span>}</td></tr>)}</tbody></table></div>}</Async>
    {open && <CustomerModal id={open} onClose={() => setOpen(null)} onDone={() => { void list.reload(); void tags.reload(); }} />}
    {add && <AddCustomer onClose={() => setAdd(false)} onDone={() => { setAdd(false); void list.reload(); }} />}
  </div>;
}
function AddCustomer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: '', phone: '', tags: '', opted_in: false }); const { run, busy } = useAction();
  return <Modal title="Add customer" onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.post('/customers', { ...f, tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean) }); onDone(); }, 'Saved'); }}>
    <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Phone"><input required value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" /></Field><Field label="Tags (comma separated)"><input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} placeholder="Manali 2026, repeat" /></Field>
    <label className="row" style={{ cursor: 'pointer' }}><input type="checkbox" style={{ width: 20, height: 20, minHeight: 0 }} checked={f.opted_in} onChange={(e) => setF({ ...f, opted_in: e.target.checked })} />This person has agreed to receive trip updates</label><button className="btn primary mt" disabled={busy}>Save</button></form></Modal>;
}
function CustomerModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const d = useLoad(() => api.get(`/customers/${id}`), [id]); const { run } = useAction(); const [notes, setNotes] = useState<string | null>(null); const [tag, setTag] = useState('');
  const save = (b: object, ok = 'Saved') => run(async () => { await api.put(`/customers/${id}`, b); await d.reload(); onDone(); }, ok);
  return <Modal title="Customer" onClose={onClose} wide><Async s={d}>{({ customer: c, bookings, leads }) => <div className="col">
    <div><strong style={{ fontSize: 18 }}>{c.name ?? '—'}</strong> <span className="muted">+{c.phone}</span><div className="small muted">Since {dt(c.createdAt)}{c.source ? ` · source ${c.source}` : ''}</div></div>
    <div className="row">{c.tags.map((t: string) => <Badge key={t}>{t} <a href="#" onClick={(e) => { e.preventDefault(); void save({ tags: c.tags.filter((x: string) => x !== t) }); }}>✕</a></Badge>)}<input style={{ width: 150, minHeight: 32 }} placeholder="+ tag" value={tag} onChange={(e) => setTag(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && tag.trim()) { void save({ tags: [...new Set([...c.tags, tag.trim()])] }); setTag(''); } }} /></div>
    <label className="row" style={{ cursor: 'pointer' }}><input type="checkbox" style={{ width: 20, height: 20, minHeight: 0 }} checked={c.opted_in} onChange={(e) => save({ opted_in: e.target.checked }, 'Consent updated')} />Opted in to trip announcements {c.opted_out && <Badge tone="bad">replied STOP</Badge>}</label>
    <Field label="Notes"><textarea value={notes ?? c.notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== null && notes !== c.notes && void save({ notes })} /></Field>
    <div className="card"><h3>Trip history</h3>{!bookings.length ? <p className="small muted">No bookings.</p> : bookings.map((b: any) => <div key={b._id} className="row between small" style={{ padding: '5px 0' }}><Link to={`/trips/${b.trip_id}`}>{b.trip?.title}</Link><span>{b.seats} seat(s) · {inr(b.amount_paid)} · <Badge tone={b.status === 'confirmed' ? 'ok' : undefined}>{b.status}</Badge></span></div>)}</div>
    <div className="small muted">{leads.length} lead(s) · {c.lastInboundAt ? `last message ${dt(c.lastInboundAt)}` : ''} {d.data.conversationId && <Link to="/inbox">· open inbox</Link>}</div></div>}</Async></Modal>;
}
