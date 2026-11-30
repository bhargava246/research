import { useState } from 'react';
import { api, dtt } from '../api';
import { Async, Badge, Confirm, Empty, Field, Status, Tabs, useAction, useLoad } from '../ui';

export default function Broadcasts() {
  const [tab, setTab] = useState('compose');
  return <div><h1>Broadcasts & reminders</h1><Tabs value={tab} onChange={setTab} tabs={[['compose', 'New broadcast'], ['history', 'History'], ['templates', 'Templates'], ['log', 'Delivery log'], ['optouts', 'Opt-outs']]} />
    {tab === 'compose' && <Compose />}{tab === 'history' && <History />}{tab === 'templates' && <Templates />}{tab === 'log' && <Log />}{tab === 'optouts' && <OptOuts />}</div>;
}
function Compose() {
  const trips = useLoad(() => api.get('/trips'), []); const tags = useLoad(() => api.get('/customers/tags'), []);
  const [f, setF] = useState({ name: '', type: 'tag', value: '', tripId: '', body: 'Hi {{name}}! {{brand}} is planning our next trip — reply here if you want to join 🙂' }); const [prev, setPrev] = useState<any>(null); const { run, busy } = useAction(); const [confirm, setConfirm] = useState(false);
  const payload = { name: f.name || 'Broadcast', audience: { type: f.type, value: f.value }, body: f.body, tripId: f.tripId || undefined };
  return <div className="grid g2">
    <div className="card"><div className="alert info small mb">Only <b>opted-in</b> past travelers (or confirmed travelers of one trip) are messaged, in a throttled batch with random delays. Unsafe volumes are blocked — migrate to the official Cloud API for large lists.</div>
      <Field label="Campaign name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Audience"><div className="row"><select style={{ width: 150 }} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value, value: '' })}><option value="tag">Customers with tag</option><option value="trip">Trip travelers</option></select>
        <select style={{ flex: 1 }} value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} aria-label="Audience value"><option value="">Select…</option>{f.type === 'tag' ? tags.data?.map((t: any) => <option key={t.tag} value={t.tag}>{t.tag} ({t.count})</option>) : trips.data?.map((t: any) => <option key={t._id} value={t._id}>{t.title}</option>)}</select></div></Field>
      <Field label="Trip to announce (optional — fills {{trip}}, {{date}}, {{amount}})"><select value={f.tripId} onChange={(e) => setF({ ...f, tripId: e.target.value })}><option value="">—</option>{trips.data?.map((t: any) => <option key={t._id} value={t._id}>{t.title}</option>)}</select></Field>
      <Field label="Message" hint="Variables: {{name}} {{brand}} {{trip}} {{date}} {{amount}}"><textarea value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
      <div className="row"><button className="btn" disabled={!f.value || !f.body || busy} onClick={() => run(async () => setPrev(await api.post('/broadcasts/preview', payload)))}>Preview & check limits</button></div></div>
    <div className="card"><h3>Preview</h3>{!prev ? <p className="muted small">Run a preview to see recipients and safety checks.</p> : <div className="col mt">
      <div className="bub out" style={{ maxWidth: '100%' }}>{prev.preview}</div><div><b>{prev.recipients}</b> recipient(s) · {prev.optOutCount} opted-out are excluded</div>
      {prev.warning ? <div className="alert error">⛔ {prev.warning}</div> : <div className="alert ok">✓ Within safe sending limits</div>}
      <button className="btn primary" disabled={!prev.safe || busy} onClick={() => setConfirm(true)}>Schedule throttled send</button></div>}</div>
    {confirm && <Confirm text={`Send to ${prev.recipients} people over the next while, with random delays?`} onNo={() => setConfirm(false)} onYes={() => { setConfirm(false); void run(async () => { const r = await api.post('/broadcasts', payload); setPrev(null); return r; }, 'Broadcast scheduled'); }} />}</div>;
}
function History() {
  const d = useLoad(() => api.get('/broadcasts'), []);
  return <Async s={d}>{(rows) => !rows.length ? <Empty>No broadcasts yet.</Empty> : <div className="tbl-wrap"><table><thead><tr><th>Name</th><th>Created</th><th>Recipients</th><th>Progress</th></tr></thead><tbody>{rows.map((b: any) => <tr key={b._id}><td>{b.name}<div className="small muted">{b.audience.type}: {b.audience.value}</div></td><td>{dtt(b.createdAt)}</td><td>{b.recipients}</td><td className="small">sent {b.stats.sent ?? 0} · pending {b.stats.pending ?? 0} · skipped {b.stats.skipped ?? 0}{b.stats.failed ? ` · failed ${b.stats.failed}` : ''}</td></tr>)}</tbody></table></div>}</Async>;
}
function Templates() {
  const d = useLoad(() => api.get('/templates'), []); const { run } = useAction(); const [edit, setEdit] = useState<Record<string, string>>({});
  return <Async s={d}>{(ts) => <div className="col">{ts.map((t: any) => <div className="card" key={t._id}><div className="row between"><strong>{t.name}</strong>{t.system && <Badge>automatic</Badge>}</div>
    <textarea className="mt" value={edit[t._id] ?? t.body} onChange={(e) => setEdit({ ...edit, [t._id]: e.target.value })} /><div className="small muted">Variables: {t.variables.map((v: string) => `{{${v}}}`).join(' ') || '—'}</div>
    <div className="row mt"><button className="btn sm primary" disabled={edit[t._id] === undefined || edit[t._id] === t.body} onClick={() => run(async () => { await api.put(`/templates/${t._id}`, { body: edit[t._id] }); setEdit({ ...edit, [t._id]: undefined as never }); await d.reload(); }, 'Template saved')}>Save</button>
      {t.system && <button className="btn sm" onClick={() => run(async () => { await api.post(`/templates/${t._id}/reset`); setEdit({ ...edit, [t._id]: undefined as never }); await d.reload(); }, 'Reset to default')}>Reset</button>}</div></div>)}</div>}</Async>;
}
function Log() {
  const d = useLoad(() => api.get('/delivery-log'), []);
  return <Async s={d}>{({ messages, failed }) => <div className="col">{failed.length > 0 && <div className="card"><h3>Blocked / failed</h3>{failed.map((f: any) => <div key={f._id} className="row between small" style={{ padding: '5px 0' }}><span>{f.customer?.name ?? f.to}: {f.text?.slice(0, 50) ?? f.kind}</span><span><Status s={f.status} /> {f.error}</span></div>)}</div>}
    <div className="tbl-wrap"><table><thead><tr><th>Time</th><th>Message</th><th>Status</th></tr></thead><tbody>{messages.map((m: any) => <tr key={m._id}><td>{dtt(m.timestamp)}</td><td>{m.text?.slice(0, 90)}</td><td><Status s={m.delivery_status} /></td></tr>)}</tbody></table></div></div>}</Async>;
}
function OptOuts() {
  const d = useLoad(() => api.get('/broadcasts/optouts'), []);
  return <Async s={d}>{(rows) => !rows.length ? <Empty>Nobody has opted out.</Empty> : <div className="tbl-wrap"><table><tbody>{rows.map((r: any) => <tr key={r._id}><td>{r.name ?? '—'}</td><td>+{r.phone}</td></tr>)}</tbody></table></div>}</Async>;
}
