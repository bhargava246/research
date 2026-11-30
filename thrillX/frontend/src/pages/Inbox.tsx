import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ago, dtt, inr } from '../api';
import { useAuth } from '../auth';
import { Badge, Empty, Loading, Status, stageTone, useAction, useLoad, useToast } from '../ui';

const FILTERS: [string, string][] = [['all', 'All'], ['unread', 'Unread'], ['needs_human', 'Needs human'], ['payment_pending', 'Payment pending']];

export default function Inbox() {
  const [filter, setFilter] = useState('all'); const [search, setSearch] = useState(''); const [sel, setSel] = useState<string | null>(null);
  const list = useLoad(() => api.get(`/inbox?filter=${filter}&search=${encodeURIComponent(search)}`), [filter, search]);
  useEffect(() => { const t = setInterval(() => void list.reload(), 6000); return () => clearInterval(t); }, [filter, search]); // eslint-disable-line react-hooks/exhaustive-deps
  const [sd, setSd] = useState(search); useEffect(() => { const t = setTimeout(() => setSearch(sd), 350); return () => clearTimeout(t); }, [sd]);
  return (
    <div>
      <div className="row between mb"><h1>Inbox</h1>{import.meta.env.DEV && <Simulator onSent={() => list.reload()} />}</div>
      <div className="inbox">
        <div className={`pane list ${sel ? 'hide' : ''}`}>
          <div style={{ padding: 8 }}><input placeholder="Search name, number or keyword" value={sd} onChange={(e) => setSd(e.target.value)} />
            <div className="row mt" style={{ gap: 4 }}>{FILTERS.map(([k, l]) => <button key={k} className={`btn sm ${filter === k ? 'primary' : ''}`} onClick={() => setFilter(k)}>{l}</button>)}</div></div>
          <div style={{ overflow: 'auto', flex: 1 }}>
            {list.loading && !list.data ? <Loading /> : !list.data?.length ? <div className="muted" style={{ padding: 20 }}>No conversations yet.</div> : list.data.map((c: any) => (
              <div key={c._id} className={`conv ${sel === c._id ? 'on' : ''}`} onClick={() => setSel(c._id)}>
                <div className="t"><span>{c.customer?.name ?? `+${c.customer?.phone}`}</span><span className="small muted">{ago(c.last_message_at)}</span></div>
                <div className="p">{c.last_message_preview || '—'}</div>
                <div className="row" style={{ gap: 4, marginTop: 4 }}>{c.unread > 0 && <Badge tone="brand">{c.unread} new</Badge>}{c.needsHuman && <Badge tone="bad">needs human</Badge>}{c.status === 'human' && !c.needsHuman && <Badge tone="info">human</Badge>}{c.paymentPending && <Badge tone="warn">payment pending</Badge>}</div>
              </div>))}
          </div>
        </div>
        {sel ? <Thread key={sel} id={sel} onBack={() => setSel(null)} onChange={() => list.reload()} /> : <div className="pane chat"><Empty>Select a conversation</Empty></div>}
      </div>
    </div>
  );
}

function Thread({ id, onBack, onChange }: { id: string; onBack: () => void; onChange: () => void }) {
  const { me } = useAuth(); const toast = useToast();
  const d = useLoad(() => api.get(`/inbox/${id}`), [id]);
  const { run, busy } = useAction();
  const [text, setText] = useState(''); const [note, setNote] = useState(''); const end = useRef<HTMLDivElement>(null);
  const qr = useLoad(() => api.get('/quick-replies'), []);
  useEffect(() => { const t = setInterval(() => void d.reload(), 4000); return () => clearInterval(t); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [d.data?.messages.length]);
  if (!d.data) return <div className="pane chat"><Loading /></div>;
  const { conversation: c, customer, messages, leads, bookings } = d.data;
  const act = (fn: () => Promise<unknown>, ok?: string) => run(async () => { await fn(); await d.reload(); onChange(); }, ok);
  const send = () => { const t = text.trim(); if (!t) return; void run(async () => { await api.post(`/inbox/${id}/send`, { text: t }); setText(''); await d.reload(); onChange(); }); };
  return <>
    <div className="pane chat">
      <div className="row between" style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)' }}>
        <div className="row"><button className="btn sm ghost" onClick={onBack} aria-label="Back to list" style={{ display: 'inline-flex' }}>←</button><div><strong>{customer?.name ?? `+${customer?.phone}`}</strong><div className="small muted">+{customer?.phone}</div></div></div>
        <div className="row"><Badge tone={c.status === 'bot' ? 'brand' : 'info'}>{c.status === 'bot' ? '🤖 bot' : c.status === 'human' ? '🙋 human' : 'closed'}</Badge>
          {c.status === 'bot' ? <button className="btn sm" disabled={busy} onClick={() => act(() => api.post(`/inbox/${id}/takeover`), 'You took over — bot paused')}>Take over</button> : c.status === 'human' ? <button className="btn sm primary" disabled={busy} onClick={() => act(() => api.post(`/inbox/${id}/handback`), 'Handed back to the bot')}>Hand back to bot</button> : null}</div>
      </div>
      {c.needsHuman && <div className="alert warn" style={{ borderRadius: 0 }}>🔔 Needs a human: {c.handoffReason}</div>}
      <div className="thread">
        {messages.map((m: any) => <div key={m._id} className={`bub ${m.direction}`}>
          {m.mediaUrl && (m.type === 'image' ? <a href={m.mediaUrl} target="_blank" rel="noreferrer"><img src={m.mediaUrl} alt="attachment" /></a> : <a href={m.mediaUrl} target="_blank" rel="noreferrer">📎 {m.media_name ?? 'document'}</a>)}
          {m.text}
          <div className="meta">{m.direction === 'out' ? (m.sender === 'bot' ? '🤖 bot' : m.sender === 'human' ? '🙋 staff' : '⚙️ system') + ' · ' : ''}{dtt(m.timestamp)}{m.direction === 'out' && ` · ${m.delivery_status}`}{m.error && ` · ${m.error}`}{m.botMeta?.intent && ` · ${m.botMeta.intent}`}</div></div>)}
        <div ref={end} />
      </div>
      <div style={{ padding: 10, borderTop: '1px solid var(--line)' }}>
        {qr.data?.length ? <div className="row mb" style={{ gap: 4, overflowX: 'auto', flexWrap: 'nowrap' }}>{qr.data.map((q: any) => <button key={q._id} className="btn sm" onClick={() => setText((t) => (t ? t + '\n' : '') + q.body)}>{q.name}</button>)}</div> : null}
        <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'nowrap' }}>
          <textarea style={{ minHeight: 44, height: 44 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a reply (pauses the bot on this thread)" onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
          <button className="btn primary" disabled={busy || !text.trim()} onClick={send}>Send</button></div>
      </div>
    </div>
    <div className="pane info" style={{ overflow: 'auto', padding: 14 }}>
      <h3>Customer</h3>
      <p className="small">{customer?.name ?? '—'}<br />+{customer?.phone}<br />{customer?.opted_out ? <Badge tone="bad">opted out</Badge> : customer?.opted_in ? <Badge tone="ok">opted in</Badge> : <span className="muted">no marketing consent</span>}</p>
      <div className="row" style={{ gap: 4 }}>{customer?.tags?.map((t: string) => <Badge key={t}>{t}</Badge>)}</div>
      {me!.user.role === 'owner' && <Link to={`/customers`} className="small">Open in CRM →</Link>}
      <h3 className="mt">Leads</h3>{!leads.length ? <p className="small muted">None</p> : leads.map((l: any) => <div key={l._id} className="small row between"><span>{d.data.trips.find((t: any) => String(t._id) === String(l.trip_id))?.title ?? 'General'}</span><Badge tone={stageTone(l.stage)}>{l.stage.replace('_', ' ')}</Badge></div>)}
      <h3 className="mt">Bookings</h3>{!bookings.length ? <p className="small muted">None</p> : bookings.map((b: any) => <div key={b._id} className="small" style={{ padding: '4px 0' }}><div className="row between"><Link to={`/trips/${b.trip_id}`}>{d.data.trips.find((t: any) => String(t._id) === String(b.trip_id))?.title}</Link><Status s={b.status} /></div>{b.seats} seat(s) · {inr(b.amount_paid)}/{inr(b.amount_total)}</div>)}
      <h3 className="mt">Internal notes</h3>
      {c.internalNotes.map((n: any, i: number) => <div key={i} className="small" style={{ background: 'var(--warn-soft)', padding: 6, borderRadius: 8, marginBottom: 4 }}>{n.text}<div className="muted">{dtt(n.at)}</div></div>)}
      <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (never sent to the customer)" />
      <button className="btn sm mt" disabled={!note.trim() || busy} onClick={() => act(async () => { await api.post(`/inbox/${id}/notes`, { text: note }); setNote(''); })}>Add note</button>
      <div className="row mt"><button className="btn sm" onClick={() => act(() => api.post(`/inbox/${id}/close`), 'Closed')}>Close thread</button>
        <button className="btn sm ghost" onClick={() => { navigator.clipboard?.writeText(`+${customer?.phone}`).then(() => toast('Number copied')); }}>Copy number</button></div>
    </div>
  </>;
}

/** Dev/demo helper: pretend to be a customer messaging your number. */
function Simulator({ onSent }: { onSent: () => void }) {
  const [open, setOpen] = useState(false); const [from, setFrom] = useState('919999900001'); const [text, setText] = useState('Manali trip kab hai? price?');
  const { run, busy } = useAction();
  if (!open) return <button className="btn sm" onClick={() => setOpen(true)}>🧪 Simulate customer message</button>;
  return <div className="card row" style={{ padding: 8, gap: 6 }}>
    <input style={{ width: 150 }} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Customer number" /><input style={{ width: 240 }} value={text} onChange={(e) => setText(e.target.value)} aria-label="Message" />
    <button className="btn sm primary" disabled={busy} onClick={() => run(async () => { await api.post('/dev/simulate-inbound', { from, text, name: 'Test Traveler' }); setTimeout(onSent, 1500); }, 'Queued — the bot will reply shortly')}>Send</button>
    <button className="btn sm ghost" onClick={() => setOpen(false)}>✕</button></div>;
}
