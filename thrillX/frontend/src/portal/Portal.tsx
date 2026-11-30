import { createContext, useContext, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { ApiError, api, dt, dtt, inr, tapi, travelerSession } from '../api';
import { Async, Badge, Empty, Field, Loading, Modal, useAction, useLoad, useToast } from '../ui';
import { t, type PLang } from './i18n';

const Ctx = createContext<{ token: string; lang: PLang; api: ReturnType<typeof tapi> }>(null as never);
const useP = () => useContext(Ctx);

export default function Portal() {
  const { token } = useParams() as { token: string };
  const [authed, setAuthed] = useState(() => !!travelerSession.get(token)); const [lang, setLang] = useState<PLang>(() => (localStorage.getItem('td_lang') as PLang) || 'en');
  useEffect(() => { const h = (e: Event) => { if ((e as CustomEvent).detail === token) { travelerSession.clear(token); setAuthed(false); } }; window.addEventListener('td-traveler-expired', h); return () => window.removeEventListener('td-traveler-expired', h); }, [token]);
  useEffect(() => { try { localStorage.setItem('td_lang', lang); } catch { /* ignore */ } }, [lang]);
  if (!authed) return <Join token={token} lang={lang} setLang={setLang} onDone={() => setAuthed(true)} />;
  return <Ctx.Provider value={{ token, lang, api: tapi(token) }}><Shell lang={lang} setLang={setLang} token={token} /></Ctx.Provider>;
}

/** T-01 Join / verify: magic link + phone OTP (sent on WhatsApp). */
function Join({ token, lang, setLang, onDone }: { token: string; lang: PLang; setLang: (l: PLang) => void; onDone: () => void }) {
  const info = useLoad(() => api.get(`/portal/link/${token}`), [token]); const { run, busy } = useAction(); const [sent, setSent] = useState(false); const [code, setCode] = useState(''); const [dev, setDev] = useState<string | null>(null);
  return <div className="portal"><div className="row between mb"><span /><button className="btn sm" onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}>{lang === 'en' ? 'हिंदी' : 'English'}</button></div>
    <Async s={info}>{(i) => <div className="card" style={{ textAlign: 'center' }}>
      {i.logoUrl && <img src={i.logoUrl} alt="" style={{ height: 56, marginBottom: 8 }} />}<h2>{i.brand}</h2><p className="muted">{i.trip}</p><h3 className="mt">{t('verify', lang)}</h3>
      {!sent ? <><p className="small muted">We’ll send a code to the WhatsApp number ending {i.phoneHint}.</p><button className="btn primary" style={{ width: '100%' }} disabled={busy} onClick={() => run(async () => { const r = await api.post('/portal/otp/request', { token }); setDev(r.devOtp ?? null); setSent(true); })}>{t('sendCode', lang)}</button></> :
        <form onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api.post('/portal/otp/verify', { token, code }); travelerSession.set(token, r.accessToken); onDone(); }); }}>
          <Field label={t('enterCode', lang)}><input autoFocus inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} style={{ textAlign: 'center', fontSize: 22, letterSpacing: 6 }} /></Field>
          {dev && <div className="alert info mb">Dev code: <b>{dev}</b></div>}<button className="btn primary" style={{ width: '100%' }} disabled={busy || code.length !== 6}>{t('continue', lang)}</button></form>}</div>}</Async></div>;
}

function Shell({ lang, setLang, token }: { lang: PLang; setLang: (l: PLang) => void; token: string }) {
  const { api: A } = useP(); const trip = useLoad(() => A.get('/portal/trip'), [token]);
  const nav = ([['', '🏠', t('home', lang)], ['itinerary', '🗺️', t('itinerary', lang)], ['booking', '💳', t('booking', lang)], ['details', '📝', t('details', lang)], ['room', '🛏️', t('room', lang)], ['photos', '📷', t('photos', lang)], ['expenses', '🧾', t('expenses', lang)], ['help', '❓', t('help', lang)]] as [string, string, string][]).filter((n) => n[0] !== 'expenses' || trip.data?.features?.expenses);
  return <div className="portal">
    <div className="row between mb"><strong>{trip.data?.brand ?? ''}</strong><div className="row"><button className="btn sm" onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}>{lang === 'en' ? 'हिंदी' : 'English'}</button><button className="btn sm ghost" onClick={() => { travelerSession.clear(token); location.reload(); }}>↪</button></div></div>
    <Async s={trip}>{(tr) => <Routes>
      <Route index element={<TripHome d={tr} />} /><Route path="itinerary" element={<Itinerary />} /><Route path="booking" element={<Booking onChange={trip.reload} />} /><Route path="details" element={<Details />} /><Route path="room" element={<RoomPage />} /><Route path="photos" element={<Photos />} /><Route path="expenses" element={<Expenses />} /><Route path="help" element={<Help />} /><Route path="*" element={<Navigate to="" replace />} />
    </Routes>}</Async>
    <nav className="bottom-nav" style={{ overflowX: 'auto' }} aria-label="Trip navigation">{nav.map(([to, ic, l]) => <NavLink key={to} to={`/t/${token}/${to}`} end={to === ''} className={({ isActive }) => (isActive ? 'on' : '')} style={{ minWidth: 64 }}><span className="ic">{ic}</span><span>{l}</span></NavLink>)}</nav></div>;
}
const Locked = () => <Empty>🔒 This opens once your booking is confirmed. Complete your payment in the Booking tab.</Empty>;

/** T-02 */
function TripHome({ d }: { d: any }) {
  const { lang } = useP(); const days = Math.ceil((new Date(d.trip.start_date).getTime() - Date.now()) / 86400_000);
  return <div className="col"><div className="hero"><div className="small" style={{ opacity: .85 }}>{d.trip.destination}</div><h1>{d.trip.title}</h1><div>{dt(d.trip.start_date)} → {dt(d.trip.end_date)}</div>{days > 0 && <div style={{ fontSize: 34, fontWeight: 800, marginTop: 8 }}>{days} <span style={{ fontSize: 15, fontWeight: 500 }}>{t('countdown', lang)}</span></div>}</div>
    {d.bookingStatus === 'held' && <div className="alert warn">⏳ Your seats are held{d.holdExpiresAt ? ` until ${dtt(d.holdExpiresAt)}` : ''}. Complete payment to confirm.</div>}
    {d.bookingStatus === 'cancelled' && <div className="alert error">This booking was cancelled.</div>}
    {d.trip.description && <div className="card"><p style={{ margin: 0 }}>{d.trip.description}</p></div>}
    <div className="card"><h3>{t('pickup', lang)}</h3><p style={{ margin: '6px 0 0' }}>{d.pickup ?? d.trip.pickup_points.map((p: any) => `${p.name}${p.time ? ' @ ' + p.time : ''}`).join(' · ')}</p></div>
    {d.confirmed && <><div className="card"><h3>{t('announcements', lang)}</h3>{!d.announcements.length ? <p className="muted small">No announcements yet.</p> : d.announcements.map((a: any, i: number) => <div key={i} style={{ padding: '8px 0', borderBottom: '1px solid var(--line)' }}>{a.text}<div className="small muted">{dtt(a.at)}</div></div>)}</div>
      <div className="card"><h3>{t('contacts', lang)}</h3><p className="small">Captain: {d.contacts.captain ? <a href={`tel:${d.contacts.captain}`}>{d.contacts.captain}</a> : '—'}<br />Emergency: {d.contacts.emergency ? <a href={`tel:${d.contacts.emergency}`}>{d.contacts.emergency}</a> : '—'}</p></div></>}</div>;
}

/** T-03 */
function Itinerary() {
  const { api: A } = useP(); const d = useLoad(() => A.get('/portal/itinerary'), []);
  return <Async s={d}>{(i) => <div className="col">{i.pdfUrl && <a className="btn primary" href={i.pdfUrl} target="_blank" rel="noreferrer">⬇ Download itinerary PDF</a>}
    {i.days.map((x: any) => <div className="card" key={x.day}><Badge tone="brand">Day {x.day}</Badge><h3 style={{ marginTop: 6 }}>{x.title}</h3><p className="small" style={{ margin: '4px 0 0', whiteSpace: 'pre-wrap' }}>{x.details}</p></div>)}
    <div className="grid g2"><div className="card"><h3>✅ Included</h3><ul className="small">{i.inclusions.map((x: string) => <li key={x}>{x}</li>)}</ul></div><div className="card"><h3>❌ Not included</h3><ul className="small">{i.exclusions.map((x: string) => <li key={x}>{x}</li>)}</ul></div></div>
    {i.packingList && <div className="card"><h3>🎒 Packing list</h3><p className="small" style={{ whiteSpace: 'pre-wrap' }}>{i.packingList}</p></div>}</div>}</Async>;
}

/** T-04 */
function Booking({ onChange }: { onChange: () => void }) {
  const { api: A, lang } = useP(); const d = useLoad(() => A.get('/portal/booking'), []); const sh = useLoad(() => A.get('/portal/shared-documents').catch(() => []), []); const { run, busy } = useAction();
  const toast = useToast();
  useEffect(() => { const t = setInterval(() => { void d.reload(); }, 8000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pay = () => run(async () => { const r = await A.post('/portal/pay'); window.location.href = r.url; });
  return <Async s={d}>{(b) => <div className="col">
    <div className="card"><div className="row between"><h3>{t('booking', lang)}</h3><Badge tone={b.status === 'confirmed' ? 'ok' : b.status === 'held' ? 'warn' : 'bad'}>{b.status}</Badge></div>
      <div className="grid g3 mt"><div><div className="small muted">{t('total', lang)}</div><b>{inr(b.total)}</b></div><div><div className="small muted">{t('paid', lang)}</div><b>{inr(b.paid)}</b></div><div><div className="small muted">{t('balance', lang)}</div><b>{inr(b.balance)}</b></div></div>
      {b.balanceDueDate && b.balance > 0 && b.status === 'confirmed' && <p className="small muted">Due by {dt(b.balanceDueDate)}</p>}
      {(b.status === 'held' || b.status === 'confirmed') && b.balance > 0 && <button className="btn primary mt" style={{ width: '100%' }} disabled={busy} onClick={pay}>{t('payNow', lang)}</button>}
      {b.status === 'held' && <p className="small muted">Seats are held for a limited time. This page updates automatically once payment is received.</p>}
      {b.refunded > 0 && <p className="small">Refunded: {inr(b.refunded)}</p>}</div>
    <div className="card"><h3>{t('receipts', lang)}</h3>{!b.receipts.length ? <p className="muted small">No payments yet.</p> : b.receipts.map((r: any) => <div key={r.id} className="row between small" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}><span>{r.receiptNo} · {dt(r.paidAt)}<div className="muted">{r.method}{r.ref ? ` · ${r.ref}` : ''}</div></span><b>{inr(r.amount)}</b></div>)}</div>
    {sh.data?.length ? <div className="card"><h3>Tickets & vouchers</h3>{sh.data.map((x: any) => <div key={x.id}><a href={x.url} target="_blank" rel="noreferrer">📎 {x.type} – {x.name}</a></div>)}</div> : null}
    <button className="btn ghost small" onClick={() => { onChange(); toast('Refreshed'); void d.reload(); }}>↻ Refresh</button></div>}</Async>;
}

/** T-05 */
function Details() {
  const { api: A, lang } = useP(); const d = useLoad(() => A.get('/portal/travelers'), []); const [open, setOpen] = useState<string | null>(null);
  return <Async s={d}>{(x) => <div className="col"><h2>{t('tasks', lang)}</h2>
    {x.travelers.map((tv: any) => <div className="card" key={tv.id}><div className="row between"><strong>{tv.name}</strong><Badge tone={tv.detailsComplete ? 'ok' : 'warn'}>{tv.detailsComplete ? 'details done' : 'incomplete'}</Badge></div>
      <div className="mt">{tv.tasks.map((k: any) => <div className="check" key={k.key}><span className={`dot ${k.done ? 'done' : ''}`}>{k.done ? '✓' : ''}</span>{({ details: 'Personal details & ID', emergency_contact: 'Emergency contact', id_document: 'Upload ID photo', waiver: 'Accept waiver' } as any)[k.key] ?? k.key}</div>)}</div>
      {tv.documents.map((dc: any) => <div key={dc.id} className="small row between"><span>📎 {dc.name}</span><Badge tone={dc.status === 'verified' ? 'ok' : dc.status === 'rejected' ? 'bad' : 'warn'}>{dc.status}</Badge></div>)}
      {tv.documents.filter((dc: any) => dc.status === 'rejected').map((dc: any) => <div className="alert error small mt" key={dc.id}>Rejected: {dc.reason}. Please upload again.</div>)}
      <button className="btn primary mt" style={{ width: '100%' }} onClick={() => setOpen(tv.id)}>Fill details / upload ID</button></div>)}
    {open && <TravelerForm tv={x.travelers.find((q: any) => q.id === open)} waiver={x.waiverText} onClose={() => setOpen(null)} onDone={() => { void d.reload(); }} />}</div>}</Async>;
}
function TravelerForm({ tv, waiver, onClose, onDone }: { tv: any; waiver: string; onClose: () => void; onDone: () => void }) {
  const { api: A, lang } = useP(); const { run, busy } = useAction();
  const [f, setF] = useState({ name: tv.name ?? '', age: tv.age ?? '', gender: tv.gender ?? '', id_type: tv.id_type ?? '', id_number: '', ec_name: tv.emergency_contact?.name ?? '', ec_phone: tv.emergency_contact?.phone ?? '', ec_rel: tv.emergency_contact?.relation ?? '', dietary_notes: tv.dietary_notes ?? '', medical_notes: tv.medical_notes ?? '', room_preference: tv.room_preference ?? '', consent: !!tv.id_number_masked, waiver: !!tv.waiver_accepted_at });
  const [file, setFile] = useState<File | null>(null);
  const submit = () => run(async () => {
    const body: any = { name: f.name, ...(f.age && { age: Number(f.age) }), ...(f.gender && { gender: f.gender }), ...(f.id_type && { id_type: f.id_type }), ...(f.id_number && { id_number: f.id_number, consent_ids: f.consent }), dietary_notes: f.dietary_notes, medical_notes: f.medical_notes, room_preference: f.room_preference, ...(f.waiver && !tv.waiver_accepted_at && { accept_waiver: true }) };
    if (f.ec_name && f.ec_phone) body.emergency_contact = { name: f.ec_name, phone: f.ec_phone, relation: f.ec_rel || undefined };
    await A.put(`/portal/travelers/${tv.id}`, body);
    if (file) { const fd = new FormData(); fd.append('travelerId', tv.id); fd.append('type', f.id_type || 'id'); fd.append('file', file); await A.upload('/portal/documents', fd); }
    onDone(); onClose();
  }, 'Saved ✓');
  return <Modal title={tv.name} onClose={onClose}><form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
    <Field label="Full name (as on ID)"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
    <div className="grid g2"><Field label="Age"><input type="number" min={1} max={110} value={f.age} onChange={(e) => setF({ ...f, age: e.target.value })} inputMode="numeric" /></Field><Field label="Gender"><select value={f.gender} onChange={(e) => setF({ ...f, gender: e.target.value })}><option value="">Select</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option></select></Field></div>
    <div className="grid g2"><Field label="ID type"><select value={f.id_type} onChange={(e) => setF({ ...f, id_type: e.target.value })}><option value="">Select</option><option value="aadhaar">Aadhaar</option><option value="passport">Passport</option><option value="driving_license">Driving licence</option><option value="voter_id">Voter ID</option><option value="pan">PAN</option></select></Field>
      <Field label="ID number" hint={tv.id_number_masked ? `Saved: ${tv.id_number_masked}` : undefined}><input value={f.id_number} onChange={(e) => setF({ ...f, id_number: e.target.value })} autoComplete="off" /></Field></div>
    {f.id_number && <label className="row mb" style={{ cursor: 'pointer', color: 'var(--ink)' }}><input type="checkbox" style={{ width: 20, height: 20, minHeight: 0 }} checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} /><span className="small">I consent to the organizer storing my ID securely for this trip.</span></label>}
    <Field label={t('upload', lang)} hint="Clear photo or PDF, up to 10 MB"><input type="file" accept="image/*,application/pdf" capture={undefined} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
    <h3 className="mb">Emergency contact</h3><div className="grid g2"><Field label="Name"><input value={f.ec_name} onChange={(e) => setF({ ...f, ec_name: e.target.value })} /></Field><Field label="Phone"><input value={f.ec_phone} onChange={(e) => setF({ ...f, ec_phone: e.target.value })} inputMode="tel" /></Field></div>
    <Field label="Relation"><input value={f.ec_rel} onChange={(e) => setF({ ...f, ec_rel: e.target.value })} /></Field>
    <Field label="Dietary needs"><input value={f.dietary_notes} onChange={(e) => setF({ ...f, dietary_notes: e.target.value })} placeholder="Veg / Jain / allergies" /></Field><Field label="Medical notes (shared only with the captain)"><textarea value={f.medical_notes} onChange={(e) => setF({ ...f, medical_notes: e.target.value })} /></Field><Field label="Room preference"><input value={f.room_preference} onChange={(e) => setF({ ...f, room_preference: e.target.value })} placeholder="Share with…, quiet room…" /></Field>
    <div className="card small" style={{ whiteSpace: 'pre-wrap', maxHeight: 130, overflow: 'auto' }}>{waiver}</div>
    <label className="row mt mb" style={{ cursor: 'pointer', color: 'var(--ink)' }}><input type="checkbox" style={{ width: 22, height: 22, minHeight: 0 }} checked={f.waiver} disabled={!!tv.waiver_accepted_at} onChange={(e) => setF({ ...f, waiver: e.target.checked })} /><b>{t('waiver', lang)}</b></label>
    <button className="btn primary" style={{ width: '100%' }} disabled={busy}>{t('save', lang)}</button></form></Modal>;
}

/** T-06 */
function RoomPage() {
  const { api: A } = useP(); const d = useLoad(() => A.get('/portal/room').catch((e) => (e instanceof ApiError && e.status === 403 ? { locked: true } : Promise.reject(e))), []);
  return <Async s={d}>{(r: any) => r.locked ? <Locked /> : !r.published ? <Empty>Rooms haven’t been shared yet. We’ll let you know on WhatsApp.</Empty> : <div className="col">{r.rooms.map((x: any) => <div className="card" key={x.name}><h3>🛏️ {x.name}</h3><div className="small muted">{x.type}</div><div className="mt">{x.members.map((m: string) => <span className="chip" key={m} style={{ cursor: 'default' }}>{m}</span>)}</div></div>)}{!r.rooms.length && <Empty>No room assigned yet.</Empty>}</div>}</Async>;
}

/** T-07 */
function Photos() {
  const { api: A } = useP(); const d = useLoad(() => A.get('/portal/photos').catch((e) => (e instanceof ApiError && e.status === 403 ? { locked: true } : Promise.reject(e))), []); const { run, busy } = useAction(); const [view, setView] = useState<any>(null);
  const up = async (files: FileList | null) => { if (!files) return; for (const f of Array.from(files)) { await run(async () => { const fd = new FormData(); fd.append('file', f); await A.upload('/portal/photos', fd); }); } await d.reload(); };
  return <Async s={d}>{(p: any) => p.locked ? <Locked /> : <div className="col"><label className="btn primary" style={{ cursor: 'pointer' }}>{busy ? 'Uploading…' : '📷 Add photos'}<input type="file" accept="image/*" multiple hidden onChange={(e) => void up(e.target.files)} /></label>
    {!p.length ? <Empty>No photos yet — be the first to share!</Empty> : <div className="gallery">{p.map((x: any) => <img key={x.id} src={x.url} alt="Trip photo" loading="lazy" onClick={() => setView(x)} />)}</div>}
    {view && <Modal title="Photo" onClose={() => setView(null)}><img src={view.url} alt="Trip photo" style={{ width: '100%', borderRadius: 8 }} /><div className="row mt"><a className="btn sm" href={view.url} download target="_blank" rel="noreferrer">⬇ Download</a>
      {view.mine ? <button className="btn sm danger" onClick={() => run(async () => { await A.del(`/portal/photos/${view.id}`); setView(null); await d.reload(); }, 'Deleted')}>Delete</button> : <button className="btn sm" onClick={() => run(async () => { await A.post(`/portal/photos/${view.id}/report`); setView(null); await d.reload(); }, 'Reported to the organizer')}>Report</button>}</div></Modal>}</div>}</Async>;
}

/** T-08 */
function Expenses() {
  const { api: A } = useP(); const d = useLoad(() => A.get('/portal/expenses').catch((e) => (e instanceof ApiError && e.status === 403 ? { locked: true } : Promise.reject(e))), []); const ppl = useLoad(() => A.get('/portal/people').catch(() => null), []); const { run, busy } = useAction();
  const [f, setF] = useState({ description: '', amount: '', paid_by: '', split: [] as string[] });
  useEffect(() => { if (ppl.data) setF((x) => ({ ...x, paid_by: x.paid_by || ppl.data.me[0] || '', split: x.split.length ? x.split : ppl.data.people.map((p: any) => p.id) })); }, [ppl.data]);
  return <Async s={d}>{(e: any) => e.locked ? <Locked /> : <div className="col">
    <div className="card"><h3>Add a shared expense</h3><form onSubmit={(ev) => { ev.preventDefault(); void run(async () => { await A.post('/portal/expenses', { description: f.description, amount: Number(f.amount), paid_by: f.paid_by, split_among: f.split }); setF({ ...f, description: '', amount: '' }); await d.reload(); }, 'Added'); }}>
      <div className="grid g2 mt"><Field label="What for?"><input required value={f.description} onChange={(ev) => setF({ ...f, description: ev.target.value })} placeholder="Dinner, cab, bonfire wood…" /></Field><Field label="Amount ₹"><input required type="number" min={1} value={f.amount} onChange={(ev) => setF({ ...f, amount: ev.target.value })} inputMode="decimal" /></Field></div>
      <Field label="Paid by"><select value={f.paid_by} onChange={(ev) => setF({ ...f, paid_by: ev.target.value })}>{ppl.data?.people.filter((p: any) => ppl.data.me.includes(p.id)).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label="Split among"><div>{ppl.data?.people.map((p: any) => <label key={p.id} className="row" style={{ cursor: 'pointer', color: 'var(--ink)', margin: '2px 0' }}><input type="checkbox" style={{ width: 18, height: 18, minHeight: 0 }} checked={f.split.includes(p.id)} onChange={() => setF({ ...f, split: f.split.includes(p.id) ? f.split.filter((x) => x !== p.id) : [...f.split, p.id] })} />{p.name}</label>)}</div></Field>
      <button className="btn primary" style={{ width: '100%' }} disabled={busy || !f.split.length}>Add expense</button></form></div>
    <div className="card"><h3>Who owes whom</h3>{!e.settlements.length ? <p className="muted small">All settled 🎉</p> : e.settlements.map((s: any, i: number) => <div key={i} style={{ padding: '6px 0' }}><b>{e.names[s.from] ?? '?'}</b> → <b>{e.names[s.to] ?? '?'}</b> <span style={{ float: 'right' }}>{inr(s.amount)}</span></div>)}</div>
    <div className="card"><h3>Expenses</h3>{!e.expenses.length ? <p className="muted small">None yet.</p> : e.expenses.map((x: any) => <div key={x._id} className="row between small" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}><span>{x.description}<div className="muted">paid by {e.names[x.paid_by] ?? '?'} · split {x.split_among.length}</div></span><span className="row"><b>{inr(x.amount)}</b>{x.mine && <button className="btn sm ghost" aria-label="Delete expense" onClick={() => run(async () => { await A.del(`/portal/expenses/${x._id}`); await d.reload(); })}>🗑</button>}</span></div>)}</div></div>}</Async>;
}

/** T-09 */
function Help() {
  const { api: A, lang } = useP(); const d = useLoad(() => A.get('/portal/help'), []); const { run } = useAction(); const [opt, setOpt] = useState(false);
  return <Async s={d}>{(h) => <div className="col">{h.whatsappUrl && <a className="btn primary" href={h.whatsappUrl} target="_blank" rel="noreferrer">💬 {t('whatsapp', lang)}</a>}
    {(h.captain || h.emergency) && <div className="card small">Captain: {h.captain ?? '—'}<br />Emergency: {h.emergency ?? '—'}</div>}
    {h.faqs.map((f: any, i: number) => <details className="card" key={i}><summary style={{ cursor: 'pointer', fontWeight: 600 }}>{f.q}</summary><p className="small" style={{ whiteSpace: 'pre-wrap' }}>{f.a}</p></details>)}
    {h.cancellation?.cancellation?.length > 0 && <div className="card"><h3>Cancellation policy</h3><p className="small">{h.cancellation.text}</p>{h.cancellation.cancellation.map((c: any, i: number) => <div className="small" key={i}>{c.daysBefore}+ days before → {c.refundPercent}% refund</div>)}</div>}
    <div className="card"><h3>Updates</h3><label className="row" style={{ cursor: 'pointer', color: 'var(--ink)' }}><input type="checkbox" style={{ width: 20, height: 20, minHeight: 0 }} checked={opt} onChange={(e) => { setOpt(e.target.checked); void run(async () => { await A.put('/portal/consent', { updates: e.target.checked }); }, 'Preference saved'); }} /><span className="small">Send me news about future trips on WhatsApp (you can reply STOP anytime)</span></label></div></div>}</Async>;
}
void Loading;
