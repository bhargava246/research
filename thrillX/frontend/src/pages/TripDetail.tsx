import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, downloadCsv, dt, dtt, inr } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Confirm, Empty, Field, Modal, Stat, Status, Tabs, useAction, useLoad, useToast } from '../ui';

export default function TripDetail() {
  const { id } = useParams(); const { me } = useAuth(); const owner = me!.user.role === 'owner';
  const d = useLoad(() => api.get(`/trips/${id}`), [id]);
  const [tab, setTab] = useState('overview'); const { run } = useAction();
  return <Async s={d}>{({ trip, stats, readiness }) => (
    <div>
      <div className="row between"><div><h1>{trip.title}</h1><div className="small muted">{trip.destination} · {dt(trip.start_date)} → {dt(trip.end_date)} · <Status s={trip.status} /></div></div>
        {owner && <div className="row"><Link className="btn" to={`/trips/${id}/edit`}>Edit</Link>
          <button className="btn" onClick={() => run(async () => { await api.post(`/trips/${id}/publish`, { published: !trip.published }); await d.reload(); }, trip.published ? 'Unpublished' : 'Published')}>{trip.published ? 'Unpublish' : 'Publish'}</button></div>}</div>
      <Tabs value={tab} onChange={setTab} tabs={([['overview', 'Overview'], ['travelers', 'Travelers'], ['payments', 'Payments'], ['rooms', 'Rooms'], ['documents', 'Documents'], ['expenses', 'Expenses'], ['photos', 'Photos'], ['messages', 'Messages']] as [string, string][]).filter(([k]) => owner || k !== 'payments')} />
      {tab === 'overview' && <div className="col">
        <div className="grid g4"><Stat label="Seats" value={`${trip.seats_booked + trip.seats_held}/${trip.seats_total}`} sub={`${trip.seats_booked} booked · ${trip.seats_held} held · ${trip.seats_available} left`} />{owner && <><Stat label="Revenue" value={inr(stats.revenue)} sub={stats.refunded ? `${inr(stats.refunded)} refunded` : undefined} /><Stat label="Outstanding balance" value={inr(stats.outstanding)} /></>}<Stat label="Docs to verify" value={stats.pendingDocs} /></div>
        <div className="card"><h3>Readiness checklist</h3>{readiness.map((r: any) => <div className="check" key={r.key}><span className={`dot ${r.done ? 'done' : ''}`}>{r.done ? '✓' : ''}</span>{r.label}</div>)}</div>
        <div className="grid g2"><div className="card"><h3>Details</h3><p className="small">Price {inr(trip.price)} · advance {inr(trip.advance_amount)}{trip.balance_due_date ? ` · balance due ${dt(trip.balance_due_date)}` : ''}<br />Pickup: {trip.pickup_points.map((p: any) => `${p.name}${p.time ? ' @ ' + p.time : ''}`).join(', ') || '—'}<br />Captain: {trip.captainContact ?? '—'} · Emergency: {trip.emergencyNumber ?? '—'}</p>
          {trip.itineraryDocUrl && <a href={trip.itineraryDocUrl} target="_blank" rel="noreferrer">📄 Itinerary file</a>}</div>
          <div className="card"><h3>Bot visibility</h3><p className="small">{trip.published ? <Badge tone="ok">Published</Badge> : <Badge tone="warn">Draft</Badge>} {trip.published ? 'The bot answers about this trip and can book seats.' : 'The bot does not know about this trip yet.'}</p></div></div></div>}
      {tab === 'travelers' && <Travelers tripId={id!} owner={owner} waitlist={!!me!.tenant?.settings?.features?.waitlist} onChange={d.reload} />}
      {tab === 'payments' && <Payments tripId={id!} owner={owner} />}
      {tab === 'rooms' && <Rooms tripId={id!} owner={owner} />}
      {tab === 'documents' && <Documents tripId={id!} owner={owner} />}
      {tab === 'expenses' && <Expenses tripId={id!} />}
      {tab === 'photos' && <Photos tripId={id!} />}
      {tab === 'messages' && <Messages tripId={id!} owner={owner} />}
    </div>)}</Async>;
}

/* ---------------- Travelers / manifest / bookings ---------------- */
function Travelers({ tripId, owner, waitlist, onChange }: { tripId: string; owner: boolean; waitlist: boolean; onChange: () => void }) {
  const m = useLoad(() => api.get(`/trips/${tripId}/manifest`), [tripId]); const bk = useLoad(() => (owner ? api.get(`/trips/${tripId}/bookings`) : Promise.resolve([])), [tripId, owner]); const wl = useLoad(() => (owner && waitlist ? api.get(`/trips/${tripId}/waitlist`) : Promise.resolve([])), [tripId, owner, waitlist]);
  const [view, setView] = useState<'manifest' | 'bookings' | 'waitlist'>('manifest'); const [newB, setNewB] = useState(false); const [open, setOpen] = useState<string | null>(null);
  const [trav, setTrav] = useState<string | null>(null);
  const reload = () => { void m.reload(); void bk.reload(); void wl.reload(); onChange(); };
  return <div>
    <div className="row between mb"><div className="row">{(['manifest', 'bookings', 'waitlist'] as const).filter((v) => owner && (v !== 'waitlist' || waitlist) || v === 'manifest').map((v) => <button key={v} className={`btn sm ${view === v ? 'primary' : ''}`} onClick={() => setView(v)}>{v}</button>)}</div>
      <div className="row"><button className="btn sm" onClick={() => downloadCsv(`/trips/${tripId}/manifest?format=csv`, 'manifest.csv')}>⬇ CSV</button><button className="btn sm" onClick={() => window.print()}>🖨 Print / PDF</button>{owner && <button className="btn sm primary" onClick={() => setNewB(true)}>+ Booking</button>}</div></div>
    {view === 'manifest' && <Async s={m}>{(rows) => !rows.length ? <Empty>No travelers yet.</Empty> : <div className="tbl-wrap"><table><thead><tr><th>Name</th><th>Age/Gender</th><th>Phone</th><th>Payment</th><th>Docs</th><th>Details</th><th>Room</th><th>Pickup</th></tr></thead><tbody>{rows.map((r: any) => <tr key={r.travelerId} onClick={() => setTrav(r.travelerId)} style={{ cursor: 'pointer' }}><td><strong>{r.name}</strong></td><td>{r.age ?? '—'} / {r.gender ?? '—'}</td><td>{r.phone}</td><td><Status s={r.payStatus} />{owner && r.balance > 0 && <div className="small muted">bal {inr(r.balance)}</div>}</td><td><Status s={r.docStatus} /></td><td>{r.detailsComplete ? <Badge tone="ok">complete</Badge> : <Badge tone="warn">incomplete</Badge>}</td><td>{r.room ?? '—'}</td><td>{r.pickup ?? '—'}</td></tr>)}</tbody></table></div>}</Async>}
    {view === 'bookings' && <Async s={bk}>{(rows) => !rows.length ? <Empty>No bookings yet.</Empty> : <div className="tbl-wrap"><table><thead><tr><th>Customer</th><th>Seats</th><th>Status</th><th>Paid / total</th><th>Source</th><th /></tr></thead><tbody>{rows.map((b: any) => <tr key={b._id}><td><strong>{b.customer?.name ?? '—'}</strong><div className="small muted">+{b.customer?.phone}</div></td><td>{b.seats}</td><td><Status s={b.status} />{b.hold_expires_at && <div className="small muted">hold till {dtt(b.hold_expires_at)}</div>}</td><td>{inr(b.amount_paid)} / {inr(b.amount_total)}</td><td>{b.source}</td><td><button className="btn sm" onClick={() => setOpen(b._id)}>Manage</button></td></tr>)}</tbody></table></div>}</Async>}
    {view === 'waitlist' && <Async s={wl}>{(rows) => <div>{owner && <WaitlistAdd tripId={tripId} onDone={reload} />}{!rows.length ? <Empty>Waitlist is empty.</Empty> : <div className="tbl-wrap mt"><table><tbody>{rows.map((w: any, i: number) => <tr key={i}><td>{w.customer?.name ?? '—'}<div className="small muted">+{w.customer?.phone}</div></td><td>{w.seats} seat(s)</td><td>{dt(w.at)}</td><td>{w.notified ? <Badge tone="ok">notified</Badge> : <Badge>waiting</Badge>}</td></tr>)}</tbody></table></div>}</div>}</Async>}
    {newB && <NewBooking tripId={tripId} onClose={() => setNewB(false)} onDone={reload} />}
    {open && <BookingModal id={open} onClose={() => setOpen(null)} onDone={reload} />}
    {trav && <TravelerModal id={trav} onClose={() => setTrav(null)} />}
  </div>;
}
function WaitlistAdd({ tripId, onDone }: { tripId: string; onDone: () => void }) {
  const [phone, setPhone] = useState(''); const [name, setName] = useState(''); const { run } = useAction();
  return <div className="row"><input style={{ width: 160 }} placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} /><input style={{ width: 160 }} placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} /><button className="btn sm" disabled={phone.length < 8} onClick={() => run(async () => { await api.post(`/trips/${tripId}/waitlist`, { name, phone }); setPhone(''); setName(''); onDone(); }, 'Added')}>Add to waitlist</button></div>;
}
function NewBooking({ tripId, onClose, onDone }: { tripId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: '', phone: '', seats: 1, pickup: '' }); const { run, busy } = useAction(); const [res, setRes] = useState<any>(null); const toast = useToast();
  return <Modal title="New booking" onClose={onClose}>{res ? <div className="col"><div className="alert ok">Booking created and seats held.</div><Field label="Traveler portal link"><input readOnly value={res.portalLink} onFocus={(e) => e.target.select()} /></Field>
    <div className="row"><button className="btn" onClick={() => navigator.clipboard?.writeText(res.portalLink).then(() => toast('Copied'))}>Copy link</button><button className="btn primary" onClick={onClose}>Done</button></div><p className="small muted">Open "Manage" on the booking to send a payment link.</p></div> :
    <form onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api.post(`/trips/${tripId}/bookings`, { ...f, seats: Number(f.seats), pickup: f.pickup || undefined }); setRes(r); onDone(); }); }}>
      <Field label="Lead traveler name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="WhatsApp number"><input required value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" /></Field>
      <Field label="Seats"><input type="number" min={1} max={20} value={f.seats} onChange={(e) => setF({ ...f, seats: Number(e.target.value) })} /></Field><Field label="Pickup point (optional)"><input value={f.pickup} onChange={(e) => setF({ ...f, pickup: e.target.value })} /></Field>
      <button className="btn primary" disabled={busy}>Create booking & hold seats</button></form>}</Modal>;
}
function BookingModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const d = useLoad(() => api.get(`/bookings/${id}`), [id]); const { run, busy } = useAction(); const toast = useToast();
  const [mp, setMp] = useState({ amount: '', method: 'upi', note: '' }); const [proof, setProof] = useState<File | null>(null); const [cancel, setCancel] = useState(false); const [refund, setRefund] = useState(''); const [xfer, setXfer] = useState(false);
  const trips = useLoad(() => api.get('/trips'), []);
  const act = (fn: () => Promise<unknown>, ok?: string) => run(async () => { await fn(); await d.reload(); onDone(); }, ok);
  return <Modal title="Booking" onClose={onClose} wide><Async s={d}>{({ booking: b, customer, trip, payments, refunds, travelers, refundSuggestion }) => <div className="col">
    <div className="row between"><div><strong>{customer?.name}</strong> <span className="muted">+{customer?.phone}</span><div className="small muted">{trip?.title} · {b.seats} seat(s) · pickup {b.pickup ?? '—'}</div></div><Status s={b.status} /></div>
    <div className="grid g3"><Stat label="Total" value={inr(b.amount_total)} /><Stat label="Paid" value={inr(b.amount_paid)} /><Stat label="Balance" value={inr(b.balance)} /></div>
    {b.amount_refunded > 0 && <div className="small">Refunded: {inr(b.amount_refunded)}</div>}
    {(b.status === 'held' || b.status === 'confirmed') && <div className="card"><h3>Collect payment</h3><div className="row mt">
      {b.status === 'held' && <button className="btn sm primary" disabled={busy} onClick={() => act(async () => { const p = await api.post(`/bookings/${id}/payment-link`, { purpose: 'advance', send: true }); await navigator.clipboard?.writeText(p.link_url).catch(() => {}); }, 'Advance link sent on WhatsApp (copied)')}>Send advance link</button>}
      {b.balance > 0 && <button className="btn sm" disabled={busy} onClick={() => act(async () => { const p = await api.post(`/bookings/${id}/payment-link`, { purpose: 'balance', send: true }); await navigator.clipboard?.writeText(p.link_url).catch(() => {}); }, 'Balance link sent (copied)')}>Send balance link</button>}
      {b.status === 'held' && <button className="btn sm" onClick={() => act(() => api.post(`/bookings/${id}/release-hold`), 'Hold released')}>Release hold</button>}</div>
      {b.balance > 0 && <form className="mt" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(); fd.append('amount', mp.amount); fd.append('method', mp.method); if (mp.note) fd.append('note', mp.note); if (proof) fd.append('file', proof); void act(async () => { if (proof) await api.upload(`/bookings/${id}/manual-payment`, fd); else await api.post(`/bookings/${id}/manual-payment`, { amount: Number(mp.amount), method: mp.method, note: mp.note || undefined }); setMp({ amount: '', method: 'upi', note: '' }); setProof(null); }, 'Payment recorded'); }}>
        <label>Record manual payment</label><div className="row" style={{ flexWrap: 'nowrap' }}><input type="number" min={1} max={b.balance} required placeholder="Amount ₹" value={mp.amount} onChange={(e) => setMp({ ...mp, amount: e.target.value })} /><select style={{ width: 110 }} value={mp.method} onChange={(e) => setMp({ ...mp, method: e.target.value })}><option value="upi">UPI</option><option value="cash">Cash</option><option value="bank">Bank</option><option value="other">Other</option></select></div>
        <div className="row mt"><input placeholder="Note / UTR" value={mp.note} onChange={(e) => setMp({ ...mp, note: e.target.value })} /><input type="file" accept="image/*,application/pdf" onChange={(e) => setProof(e.target.files?.[0] ?? null)} aria-label="Proof upload" /><button className="btn sm primary" disabled={busy}>Record</button></div></form>}</div>}
    <div className="card"><h3>Ledger</h3>{!payments.length ? <p className="small muted">No payments yet.</p> : <div className="tbl-wrap mt"><table><tbody>{payments.map((p: any) => <tr key={p._id}><td>{dtt(p.paid_at ?? p.createdAt)}</td><td>{p.amount ? inr(p.amount) : '—'}<div className="small muted">{p.method}{p.note ? ` · ${p.note}` : ''}</div></td><td><Status s={p.status} /></td><td>{p.proofUrl && <a href={p.proofUrl} target="_blank" rel="noreferrer">proof</a>}{p.status === 'pending' && p.method === 'upi' && p.amount === 0 && <ApproveProof id={p._id} max={b.balance} onDone={() => { void d.reload(); onDone(); }} />}{p.status === 'pending' && p.link_url && <a href={p.link_url} target="_blank" rel="noreferrer"> link</a>}</td></tr>)}</tbody></table></div>}
      {refunds.map((r: any) => <div className="small" key={r._id}>↩ Refund {inr(r.amount)} · {r.reason} · {dt(r.processed_at)}</div>)}</div>
    <div className="card"><h3>Travelers</h3>{travelers.map((t: any) => <div className="small row between" key={t._id} style={{ padding: '4px 0' }}><span>{t.name} {t.age ? `(${t.age})` : ''}</span><span>{t.detailsComplete ? '✅ details' : '⏳ details'} {t.id_number_masked}</span></div>)}
      <div className="small muted mt">Traveler link: <a href={b.portalLink}>{b.portalLink}</a></div></div>
    {(b.status === 'confirmed' || b.status === 'held') && <div className="row">
      <button className="btn danger sm" onClick={() => { setRefund(String(refundSuggestion?.amount ?? 0)); setCancel(true); }}>Cancel booking…</button><button className="btn sm" onClick={() => setXfer(true)}>Transfer to another trip…</button></div>}
    {b.status === 'cancelled' && b.amount_paid - b.amount_refunded > 0 && <RefundForm id={id} max={b.amount_paid - b.amount_refunded} onDone={() => { void d.reload(); onDone(); }} />}
    {cancel && <Modal title="Cancel booking" onClose={() => setCancel(false)}><p>Policy suggests <b>{refundSuggestion?.percent}%</b> refund ({inr(refundSuggestion?.amount)}) — {refundSuggestion?.daysBefore} days before departure. Seats are released and the waitlist is notified.</p>
      <Field label="Refund amount to record (₹)"><input type="number" min={0} max={b.amount_paid} value={refund} onChange={(e) => setRefund(e.target.value)} /></Field>
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={() => setCancel(false)}>Keep booking</button><button className="btn danger" disabled={busy} onClick={() => act(async () => { await api.post(`/bookings/${id}/cancel`, { reason: 'Cancelled by organizer', refundAmount: Number(refund) }); setCancel(false); }, 'Booking cancelled')}>Cancel & record refund</button></div></Modal>}
    {xfer && <TransferModal id={id} trips={(trips.data ?? []).filter((t: any) => t._id !== b.trip_id && t.status === 'open')} onClose={() => setXfer(false)} onDone={() => { setXfer(false); onClose(); onDone(); }} />}
    <button className="btn" onClick={() => { navigator.clipboard?.writeText(b.portalLink).then(() => toast('Link copied')); }}>Copy traveler link</button>
  </div>}</Async></Modal>;
}
function ApproveProof({ id, max, onDone }: { id: string; max: number; onDone: () => void }) {
  const [amt, setAmt] = useState(''); const { run } = useAction();
  return <span className="row" style={{ flexWrap: 'nowrap', gap: 4 }}><input style={{ width: 90, minHeight: 32 }} type="number" max={max} placeholder="₹" value={amt} onChange={(e) => setAmt(e.target.value)} /><button className="btn sm primary" disabled={!amt} onClick={() => run(async () => { await api.post(`/payments/${id}/approve`, { amount: Number(amt) }); onDone(); }, 'Approved')}>Approve</button><button className="btn sm" onClick={() => run(async () => { await api.post(`/payments/${id}/reject`); onDone(); })}>Reject</button></span>;
}
function RefundForm({ id, max, onDone }: { id: string; max: number; onDone: () => void }) {
  const [amt, setAmt] = useState(String(max)); const { run } = useAction();
  return <div className="card"><h3>Record refund</h3><div className="row mt"><input type="number" style={{ width: 140 }} min={1} max={max} value={amt} onChange={(e) => setAmt(e.target.value)} /><button className="btn sm" onClick={() => run(async () => { await api.post(`/bookings/${id}/refund`, { amount: Number(amt), reason: 'Manual refund' }); onDone(); }, 'Refund recorded')}>Record</button></div></div>;
}
function TransferModal({ id, trips, onClose, onDone }: { id: string; trips: any[]; onClose: () => void; onDone: () => void }) {
  const [to, setTo] = useState(''); const { run } = useAction();
  return <Modal title="Transfer booking" onClose={onClose}><Field label="Target trip"><select value={to} onChange={(e) => setTo(e.target.value)}><option value="">Select…</option>{trips.map((t) => <option key={t._id} value={t._id}>{t.title} ({dt(t.start_date)}) · {t.seats_available} left</option>)}</select></Field>
    <button className="btn primary" disabled={!to} onClick={() => run(async () => { await api.post(`/bookings/${id}/transfer`, { tripId: to }); onDone(); }, 'Transferred')}>Transfer</button></Modal>;
}
function TravelerModal({ id, onClose }: { id: string; onClose: () => void }) {
  const d = useLoad(() => api.get(`/travelers/${id}`), [id]);
  return <Modal title="Traveler profile" onClose={onClose}><Async s={d}>{({ traveler: t, booking, customer, documents }) => <div className="col">
    <div><strong>{t.name}</strong> · {t.age ?? '—'} · {t.gender ?? '—'}<div className="small muted">+{customer?.phone} · booking {booking?.status}</div></div>
    <div className="card small"><b>ID:</b> {t.id_type ?? '—'} {t.id_number ?? ''}<br /><b>Emergency:</b> {t.emergency_contact ? `${t.emergency_contact.name} (${t.emergency_contact.relation ?? ''}) +${t.emergency_contact.phone}` : '—'}<br /><b>Dietary:</b> {t.dietary_notes ?? '—'}<br /><b>Medical:</b> {t.medical_notes ?? '—'}<br /><b>Room preference:</b> {t.room_preference ?? '—'}<br /><b>Waiver:</b> {t.waiver_accepted_at ? dtt(t.waiver_accepted_at) : 'not accepted'}</div>
    <div className="small muted">Viewing ID numbers is audit-logged.</div>
    {documents.map((x: any) => <div key={x._id} className="row between"><a href={x.url} target="_blank" rel="noreferrer">📎 {x.type} – {x.file_name}</a><Status s={x.status} /></div>)}
    {customer && <Link to="/customers" className="small">Customer CRM →</Link>}</div>}</Async></Modal>;
}

/* ---------------- Payments ---------------- */
function Payments({ tripId, owner }: { tripId: string; owner: boolean }) {
  const d = useLoad(() => api.get(`/trips/${tripId}/payments`), [tripId]); const [open, setOpen] = useState<string | null>(null);
  return <Async s={d}>{({ payments, refunds, pending, totals }) => <div className="col">
    <div className="grid g3"><Stat label="Collected" value={inr(totals.collected)} /><Stat label="Refunded" value={inr(totals.refunded)} /><Stat label="Outstanding" value={inr(totals.pending)} /></div>
    {pending.length > 0 && <div className="card"><h3>Pending balances</h3>{pending.map((p: any) => <div key={p.bookingId} className="row between" style={{ padding: '6px 0' }}><span>{p.customerName ?? `+${p.phone}`}</span><span className="row">{inr(p.balance)}{owner && <button className="btn sm" onClick={() => setOpen(p.bookingId)}>Manage</button>}</span></div>)}</div>}
    <div className="tbl-wrap"><table><thead><tr><th>Date</th><th>Traveler</th><th>Amount</th><th>Method</th><th>Status</th></tr></thead><tbody>{payments.map((p: any) => <tr key={p._id}><td>{dtt(p.paid_at ?? p.createdAt)}</td><td>{p.customerName}</td><td>{p.amount ? inr(p.amount) : '—'}</td><td>{p.method}{p.proofUrl && <> · <a href={p.proofUrl} target="_blank" rel="noreferrer">proof</a></>}</td><td><Status s={p.status} />{p.note && <div className="small muted">{p.note}</div>}</td></tr>)}{refunds.map((r: any) => <tr key={r._id}><td>{dtt(r.processed_at)}</td><td>{r.customerName}</td><td>−{inr(r.amount)}</td><td>refund</td><td className="small muted">{r.reason}</td></tr>)}</tbody></table></div>
    {open && <BookingModal id={open} onClose={() => setOpen(null)} onDone={d.reload} />}</div>}</Async>;
}

/* ---------------- Rooms (drag & drop) ---------------- */
function Rooms({ tripId, owner }: { tripId: string; owner: boolean }) {
  const d = useLoad(() => api.get(`/trips/${tripId}/rooms`), [tripId]); const { run } = useAction();
  const [f, setF] = useState({ type: 'Triple sharing', capacity: 3, count: 1, genderRule: 'any' }); const [over, setOver] = useState<string | null>(null);
  const assign = (roomId: string, travelerId: string) => run(async () => { await api.post(`/rooms/${roomId}/assign`, { travelerId }); await d.reload(); });
  const unassign = (travelerId: string) => run(async () => { await api.post(`/trips/${tripId}/rooms/unassign`, { travelerId }); await d.reload(); });
  const chip = (t: any) => <span key={t.travelerId} className={`chip ${t.gender === 'female' ? 'f' : t.gender === 'male' ? 'm' : ''}`} draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', t.travelerId)} title={t.gender ?? ''}>{t.name}</span>;
  return <Async s={d}>{({ rooms, unassigned, published }) => <div className="col">
    <div className="card"><div className="row between"><h3>Rooms</h3><div className="row"><button className="btn sm" onClick={() => downloadCsv(`/trips/${tripId}/rooms/export`, 'rooming.csv')}>⬇ Export</button><button className="btn sm" onClick={() => window.print()}>🖨 Print</button>
      {owner && <button className={`btn sm ${published ? '' : 'primary'}`} onClick={() => run(async () => { await api.post(`/trips/${tripId}/rooms/publish`, { published: !published }); await d.reload(); }, published ? 'Hidden from travelers' : 'Shared with travelers')}>{published ? 'Unpublish room list' : 'Publish to travelers'}</button>}</div></div>
      <form className="row mt no-print" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.post(`/trips/${tripId}/rooms`, f); await d.reload(); }, 'Rooms added'); }}>
        <input style={{ width: 160 }} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} aria-label="Room type" /><input type="number" style={{ width: 80 }} min={1} value={f.capacity} onChange={(e) => setF({ ...f, capacity: Number(e.target.value) })} aria-label="Capacity" title="Capacity" /><input type="number" style={{ width: 80 }} min={1} value={f.count} onChange={(e) => setF({ ...f, count: Number(e.target.value) })} aria-label="How many rooms" title="Count" />
        <select style={{ width: 130 }} value={f.genderRule} onChange={(e) => setF({ ...f, genderRule: e.target.value })}><option value="any">Any gender</option><option value="male">Male only</option><option value="female">Female only</option></select><button className="btn sm primary">Add rooms</button></form></div>
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <div className="card" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const t = e.dataTransfer.getData('text/plain'); if (t) void unassign(t); }}><h3>Unassigned ({unassigned.length})</h3><div className="mt">{unassigned.length ? unassigned.map(chip) : <span className="muted small">Everyone has a room 🎉</span>}</div><div className="small muted mt">Drag a traveler onto a room. Drop back here to unassign. On touch devices use the picker.</div></div>
      <div className="col">{rooms.length === 0 ? <Empty>Define room types above.</Empty> : rooms.map((r: any) => <div key={r._id} className={`room ${over === r._id ? 'drop' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(r._id); }} onDragLeave={() => setOver(null)} onDrop={(e) => { e.preventDefault(); setOver(null); const t = e.dataTransfer.getData('text/plain'); if (t) void assign(r._id, t); }}>
        <div className="row between"><strong>{r.name}</strong><span className="small muted">{r.occupants.length}/{r.capacity}{r.genderRule && r.genderRule !== 'any' ? ` · ${r.genderRule} only` : ''}</span></div>
        <div className="mt">{r.occupantsDetail.map(chip)}{!r.occupantsDetail.length && <span className="small muted">Empty</span>}</div>
        {r.warnings.map((w: string) => <div key={w} className="alert warn small mt">⚠ {w}</div>)}
        <div className="row mt no-print"><select style={{ minHeight: 34, padding: '4px 8px', fontSize: 13 }} value="" onChange={(e) => e.target.value && assign(r._id, e.target.value)} aria-label={`Assign traveler to ${r.name}`}><option value="">+ Assign traveler…</option>{unassigned.map((u: any) => <option key={u.travelerId} value={u.travelerId}>{u.name}</option>)}</select>
          {r.occupants.length === 0 && <button className="btn sm ghost" onClick={() => run(async () => { await api.del(`/rooms/${r._id}`); await d.reload(); }, 'Room removed')}>Delete</button>}</div></div>)}</div></div>
    </div>}</Async>;
}

/* ---------------- Documents ---------------- */
function Documents({ tripId, owner }: { tripId: string; owner: boolean }) {
  const d = useLoad(() => api.get(`/trips/${tripId}/documents`), [tripId]); const { run, busy } = useAction(); const [rej, setRej] = useState<any>(null); const [reason, setReason] = useState(''); const [file, setFile] = useState<File | null>(null); const [type, setType] = useState('ticket');
  return <div className="col">
    {owner && <div className="card"><h3>Share a file with travelers (tickets, vouchers)</h3><div className="row mt"><select style={{ width: 140 }} value={type} onChange={(e) => setType(e.target.value)}><option value="ticket">Ticket</option><option value="voucher">Voucher</option><option value="itinerary">Itinerary</option><option value="other">Other</option></select><input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /><button className="btn sm primary" disabled={!file || busy} onClick={() => run(async () => { const fd = new FormData(); fd.append('type', type); fd.append('file', file!); await api.upload(`/trips/${tripId}/documents`, fd); setFile(null); await d.reload(); }, 'Shared with all travelers')}>Upload & share</button></div></div>}
    <Async s={d}>{(rows) => !rows.length ? <Empty>No documents yet.</Empty> : <div className="tbl-wrap"><table><thead><tr><th>Traveler</th><th>Type</th><th>File</th><th>Source</th><th>Status</th><th /></tr></thead><tbody>{rows.map((x: any) => <tr key={x._id}><td>{x.sharedWithTravelers ? <Badge tone="info">shared</Badge> : x.travelerName ?? '—'}</td><td>{x.type}</td><td><a href={x.url} target="_blank" rel="noreferrer">{x.file_name}</a></td><td>{x.source}</td><td><Status s={x.status} />{x.reason && <div className="small muted">{x.reason}</div>}</td>
      <td className="row">{!x.sharedWithTravelers && x.status !== 'verified' && <button className="btn sm primary" onClick={() => run(async () => { await api.post(`/documents/${x._id}/verify`); await d.reload(); }, 'Verified')}>Verify</button>}{!x.sharedWithTravelers && x.status !== 'rejected' && <button className="btn sm" onClick={() => { setRej(x); setReason(''); }}>Reject</button>}{owner && <button className="btn sm ghost" onClick={() => run(async () => { await api.del(`/documents/${x._id}`); await d.reload(); })}>🗑</button>}</td></tr>)}</tbody></table></div>}</Async>
    {rej && <Modal title="Reject document" onClose={() => setRej(null)}><p className="small">The traveler is told the reason on WhatsApp with a re-upload link.</p><Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Photo is blurry — please re-upload" /></Field><button className="btn danger" disabled={reason.length < 2} onClick={() => run(async () => { await api.post(`/documents/${rej._id}/reject`, { reason }); setRej(null); await d.reload(); }, 'Rejected & traveler notified')}>Reject</button></Modal>}</div>;
}

/* ---------------- Expenses ---------------- */
function Expenses({ tripId }: { tripId: string }) {
  const d = useLoad(() => api.get(`/trips/${tripId}/expenses`), [tripId]); const { run } = useAction(); const [f, setF] = useState({ description: '', amount: '', category: 'transport' });
  return <Async s={d}>{({ expenses, names, settlement, tripCosts }) => <div className="col">
    <div className="grid g3"><Stat label="Trip costs" value={inr(tripCosts.total)} />{tripCosts.revenue != null && <><Stat label="Revenue" value={inr(tripCosts.revenue)} /><Stat label="Margin" value={inr(tripCosts.margin)} /></>}</div>
    <div className="card"><h3>Add trip cost</h3><form className="row mt" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.post(`/trips/${tripId}/expenses`, { description: f.description, amount: Number(f.amount), category: f.category, kind: 'trip_cost' }); setF({ ...f, description: '', amount: '' }); await d.reload(); }, 'Added'); }}>
      <input required style={{ flex: 2 }} placeholder="Description" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /><input required type="number" min={1} style={{ width: 120 }} placeholder="₹" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
      <select style={{ width: 130 }} value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{['transport', 'stay', 'food', 'activities', 'permits', 'misc'].map((c) => <option key={c}>{c}</option>)}</select><button className="btn sm primary">Add</button></form></div>
    <div className="tbl-wrap"><table><thead><tr><th>Date</th><th>Description</th><th>Type</th><th>Amount</th><th /></tr></thead><tbody>{expenses.map((e: any) => <tr key={e._id}><td>{dt(e.createdAt)}</td><td>{e.description}{e.kind === 'shared' && <div className="small muted">paid by {names[e.paid_by] ?? '?'} · split {e.split_among.length}</div>}</td><td>{e.kind === 'shared' ? <Badge tone="info">shared</Badge> : e.category}</td><td>{inr(e.amount)}</td><td><button className="btn sm ghost" onClick={() => run(async () => { await api.del(`/expenses/${e._id}`); await d.reload(); })}>🗑</button></td></tr>)}</tbody></table></div>
    {settlement.settlements.length > 0 && <div className="card"><h3>Traveler expense settlement</h3>{settlement.settlements.map((s: any, i: number) => <div key={i} className="small" style={{ padding: '4px 0' }}><b>{names[s.from] ?? '?'}</b> pays <b>{names[s.to] ?? '?'}</b> {inr(s.amount)}</div>)}</div>}</div>}</Async>;
}

/* ---------------- Photos moderation ---------------- */
function Photos({ tripId }: { tripId: string }) {
  const d = useLoad(() => api.get(`/trips/${tripId}/photos`), [tripId]); const { run } = useAction();
  return <Async s={d}>{(ph) => !ph.length ? <Empty>No photos yet. Travelers upload from their trip page.</Empty> : <div className="gallery" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))' }}>{ph.map((p: any) => <div key={p._id} style={{ position: 'relative', opacity: p.status === 'removed' ? 0.4 : 1 }}><img src={p.url} alt="Trip photo" loading="lazy" />
    <div className="row" style={{ position: 'absolute', bottom: 4, left: 4, right: 4, justifyContent: 'space-between' }}>{p.status !== 'visible' && <Badge tone={p.status === 'reported' ? 'warn' : 'bad'}>{p.status}</Badge>}<span style={{ flex: 1 }} />
      <button className="btn sm" onClick={() => run(async () => { await api.post(`/photos/${p._id}/status`, { status: p.status === 'removed' ? 'visible' : 'removed' }); await d.reload(); })}>{p.status === 'removed' ? 'Restore' : 'Remove'}</button></div></div>)}</div>}</Async>;
}

/* ---------------- Messages ---------------- */
function Messages({ tripId, owner }: { tripId: string; owner: boolean }) {
  const sc = useLoad(() => api.get(`/trips/${tripId}/scheduled`), [tripId]); const { run, busy } = useAction(); const [text, setText] = useState(''); const [when, setWhen] = useState(''); const [confirm, setConfirm] = useState(false);
  return <div className="col">
    {owner && <div className="card"><h3>Announcement to confirmed travelers</h3><p className="small muted">Sent individually with human-like delays, only to people with an active booking. Also shown on their trip page.</p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Pickup moved to 6:30 PM at Sindhi Camp" /><div className="row mt"><button className="btn primary" disabled={!text.trim() || busy} onClick={() => setConfirm(true)}>Send now</button>
        <input type="datetime-local" style={{ width: 220 }} value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Schedule time" /><button className="btn" disabled={!text.trim() || !when || busy} onClick={() => run(async () => { const r = await api.post(`/trips/${tripId}/scheduled`, { body: text, send_at: new Date(when).toISOString() }); setText(''); setWhen(''); await sc.reload(); return r; }, 'Scheduled')}>Schedule</button></div></div>}
    <h3>Scheduled & automatic reminders</h3>
    <Async s={sc}>{(rows) => !rows.length ? <Empty>Automatic reminders are created when bookings are confirmed.</Empty> : <div className="tbl-wrap"><table><thead><tr><th>When</th><th>Message</th><th>Status</th><th /></tr></thead><tbody>{rows.map((r: any) => <tr key={r._id}><td>{dtt(r.send_at)}</td><td>{r.template_key}{r.body && <div className="small muted">{r.body.slice(0, 70)}</div>}</td><td><Status s={r.status} />{r.error && <div className="small muted">{r.error}</div>}</td><td>{owner && r.status === 'pending' && <button className="btn sm ghost" onClick={() => run(async () => { await api.del(`/scheduled/${r._id}`); await sc.reload(); })}>Cancel</button>}</td></tr>)}</tbody></table></div>}</Async>
    {confirm && <Confirm text="Send this announcement to all confirmed travelers now?" onNo={() => setConfirm(false)} onYes={() => { setConfirm(false); void run(async () => { const r = await api.post(`/trips/${tripId}/announce`, { text }); setText(''); return r; }, 'Announcement queued'); }} />}</div>;
}
