import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Async, Badge, useAction, useLoad } from '../ui';

const STAGES: [string, string][] = [['new', 'New'], ['engaged', 'Engaged'], ['payment_pending', 'Payment pending'], ['booked', 'Booked'], ['lost', 'Lost']];

export default function Leads() {
  const [tripId, setTripId] = useState(''); const [source, setSource] = useState(''); const [days, setDays] = useState('');
  const q = new URLSearchParams({ ...(tripId && { tripId }), ...(source && { source }), ...(days && { days }) }).toString();
  const leads = useLoad(() => api.get(`/leads?${q}`), [q]);
  const trips = useLoad(() => api.get('/trips'), []);
  const { run } = useAction(); const [over, setOver] = useState<string | null>(null);
  const move = (id: string, stage: string) => run(async () => { await api.post(`/leads/${id}/stage`, { stage }); await leads.reload(); });
  return (
    <div>
      <div className="row between mb"><h1>Leads pipeline</h1>
        <div className="row"><select style={{ width: 170 }} value={tripId} onChange={(e) => setTripId(e.target.value)} aria-label="Filter by trip"><option value="">All trips</option>{trips.data?.map((t: any) => <option key={t._id} value={t._id}>{t.title}</option>)}</select>
          <input style={{ width: 120 }} placeholder="Source" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Filter by source" />
          <select style={{ width: 130 }} value={days} onChange={(e) => setDays(e.target.value)} aria-label="Date range"><option value="">All time</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option></select></div></div>
      <Async s={leads}>{(ls) => <div className="kanban">{STAGES.map(([k, l]) => { const items = ls.filter((x: any) => x.stage === k); return (
        <div key={k} className={`kcol ${over === k ? 'drop' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(k); }} onDragLeave={() => setOver(null)} onDrop={(e) => { e.preventDefault(); setOver(null); const id = e.dataTransfer.getData('text/plain'); if (id) void move(id, k); }}>
          <h3><span>{l}</span><Badge>{items.length}</Badge></h3>
          {items.map((x: any) => <div key={x._id} className="kcard" draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', x._id)}>
            <strong>{x.customer?.name ?? `+${x.customer?.phone}`}</strong><div className="small muted">{x.tripTitle ?? 'No trip yet'}{x.seats ? ` · ${x.seats} seats` : ''}</div>
            {x.lastMessage && <div className="small" style={{ margin: '4px 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>“{x.lastMessage}”</div>}
            <div className="row between small muted"><span>{x.ageHours < 48 ? `${x.ageHours}h old` : `${Math.round(x.ageHours / 24)}d old`}{x.source ? ` · ${x.source}` : ''}</span>{x.conversationId && <Link to="/inbox">Chat</Link>}</div>
            <select aria-label="Move to stage" style={{ marginTop: 6, minHeight: 32, padding: '4px 8px', fontSize: 13 }} value={x.stage} onChange={(e) => move(x._id, e.target.value)}>{STAGES.map(([s, n]) => <option key={s} value={s}>{n}</option>)}</select></div>)}
        </div>); })}</div>}</Async>
    </div>
  );
}
