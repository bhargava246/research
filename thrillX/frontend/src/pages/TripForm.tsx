import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, toInputDate } from '../api';
import { Field, Loading, useAction } from '../ui';

const empty = () => ({
  title: '', destination: '', description: '', start_date: '', end_date: '', price: 0, advance_amount: 0, balance_due_date: '', seats_total: 10,
  itinerary: [] as { day: number; title: string; details: string }[], inclusions: '', exclusions: '', pickup_points: [{ name: '', time: '' }] as { name: string; time?: string }[],
  policy: { cancellation: [{ daysBefore: 30, refundPercent: 90 }, { daysBefore: 15, refundPercent: 50 }, { daysBefore: 7, refundPercent: 25 }] as { daysBefore: number; refundPercent: number }[], text: '' },
  captainContact: '', emergencyNumber: '', packingList: '', weatherNote: '',
});

export default function TripForm() {
  const { id } = useParams(); const nav = useNavigate(); const { run, busy } = useAction();
  const [f, setF] = useState<ReturnType<typeof empty> | null>(id ? null : empty()); const [file, setFile] = useState<File | null>(null); const [publish, setPublish] = useState(false); const [published, setPublished] = useState(false);
  useEffect(() => { if (!id) return; api.get(`/trips/${id}`).then(({ trip: t }) => { setPublished(t.published); setPublish(t.published); setF({ ...empty(), ...t, start_date: toInputDate(t.start_date), end_date: toInputDate(t.end_date), balance_due_date: toInputDate(t.balance_due_date), description: t.description ?? '', inclusions: t.inclusions.join('\n'), exclusions: t.exclusions.join('\n'), captainContact: t.captainContact ?? '', emergencyNumber: t.emergencyNumber ?? '', packingList: t.packingList ?? '', weatherNote: t.weatherNote ?? '', pickup_points: t.pickup_points.length ? t.pickup_points : [{ name: '', time: '' }] }); }); }, [id]);
  if (!f) return <Loading />;
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF({ ...f, [k]: v });
  const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);
  const save = () => run(async () => {
    const body = { ...f, price: Number(f.price), advance_amount: Number(f.advance_amount), seats_total: Number(f.seats_total), balance_due_date: f.balance_due_date || null, inclusions: lines(f.inclusions), exclusions: lines(f.exclusions), pickup_points: f.pickup_points.filter((p) => p.name.trim()).map((p) => ({ name: p.name.trim(), time: p.time || undefined })), itinerary: f.itinerary.map((d, i) => ({ ...d, day: i + 1 })), captainContact: f.captainContact || undefined, emergencyNumber: f.emergencyNumber || undefined, packingList: f.packingList || undefined, weatherNote: f.weatherNote || undefined, description: f.description || undefined };
    delete (body as any)._id; delete (body as any).tenant_id; delete (body as any).seats_held; delete (body as any).seats_booked; delete (body as any).status; delete (body as any).published; delete (body as any).announcements; delete (body as any).waitlist; delete (body as any).createdAt; delete (body as any).roomsPublished; delete (body as any).seats_available; delete (body as any).itineraryDocKey; delete (body as any).itineraryDocName; delete (body as any).itineraryDocUrl;
    const t = id ? (await api.put(`/trips/${id}`, body), { _id: id }) : await api.post('/trips', body);
    if (file) { const fd = new FormData(); fd.append('file', file); await api.upload(`/trips/${t._id}/itinerary-file`, fd); }
    if (publish !== published && (publish || id)) await api.post(`/trips/${t._id}/publish`, { published: publish });
    nav(`/trips/${t._id}`);
  }, 'Trip saved');
  const num = (k: 'price' | 'advance_amount' | 'seats_total') => <input type="number" min={0} value={f[k]} onChange={(e) => set(k, e.target.value as never)} inputMode="numeric" />;
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="col">
      <h1>{id ? 'Edit trip' : 'New trip'}</h1>
      <div className="card"><h3 className="mb">Basics</h3><div className="grid g2">
        <Field label="Title"><input required value={f.title} onChange={(e) => set('title', e.target.value)} /></Field><Field label="Destination"><input required value={f.destination} onChange={(e) => set('destination', e.target.value)} /></Field>
        <Field label="Start date"><input required type="date" value={f.start_date} onChange={(e) => set('start_date', e.target.value)} /></Field><Field label="End date"><input required type="date" value={f.end_date} min={f.start_date} onChange={(e) => set('end_date', e.target.value)} /></Field>
        <Field label="Price per person (₹)">{num('price')}</Field><Field label="Seats">{num('seats_total')}</Field>
        <Field label="Advance per person (₹)" hint="0 = full payment upfront">{num('advance_amount')}</Field><Field label="Balance due date"><input type="date" value={f.balance_due_date} onChange={(e) => set('balance_due_date', e.target.value)} /></Field></div>
        <Field label="Description"><textarea value={f.description} onChange={(e) => set('description', e.target.value)} /></Field></div>
      <div className="card"><h3 className="mb">Inclusions, exclusions & pickup</h3><div className="grid g2">
        <Field label="Inclusions (one per line)"><textarea value={f.inclusions} onChange={(e) => set('inclusions', e.target.value)} /></Field><Field label="Exclusions (one per line)"><textarea value={f.exclusions} onChange={(e) => set('exclusions', e.target.value)} /></Field></div>
        <label>Pickup points</label>{f.pickup_points.map((p, i) => <div className="row mb" key={i} style={{ flexWrap: 'nowrap' }}><input placeholder="Place" value={p.name} onChange={(e) => { const a = [...f.pickup_points]; a[i] = { ...p, name: e.target.value }; set('pickup_points', a); }} /><input style={{ width: 110 }} placeholder="19:00" value={p.time ?? ''} onChange={(e) => { const a = [...f.pickup_points]; a[i] = { ...p, time: e.target.value }; set('pickup_points', a); }} /><button type="button" className="btn sm" aria-label="Remove pickup point" onClick={() => set('pickup_points', f.pickup_points.filter((_, j) => j !== i))}>✕</button></div>)}
        <button type="button" className="btn sm" onClick={() => set('pickup_points', [...f.pickup_points, { name: '', time: '' }])}>+ Add pickup point</button></div>
      <div className="card"><div className="row between mb"><h3>Itinerary</h3><button type="button" className="btn sm" onClick={() => set('itinerary', [...f.itinerary, { day: f.itinerary.length + 1, title: '', details: '' }])}>+ Add day</button></div>
        {f.itinerary.map((d, i) => <div key={i} className="mb" style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 10 }}><div className="row between"><strong>Day {i + 1}</strong><button type="button" className="btn sm ghost" onClick={() => set('itinerary', f.itinerary.filter((_, j) => j !== i))}>Remove</button></div>
          <input placeholder="Title" value={d.title} onChange={(e) => { const a = [...f.itinerary]; a[i] = { ...d, title: e.target.value }; set('itinerary', a); }} style={{ margin: '6px 0' }} /><textarea placeholder="Details" value={d.details} onChange={(e) => { const a = [...f.itinerary]; a[i] = { ...d, details: e.target.value }; set('itinerary', a); }} /></div>)}
        <Field label="Itinerary PDF or image (the bot can send it)"><input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field></div>
      <div className="card"><h3 className="mb">Cancellation policy</h3><Field label="Policy text"><textarea value={f.policy.text} onChange={(e) => set('policy', { ...f.policy, text: e.target.value })} /></Field>
        <label>Refund tiers</label>{f.policy.cancellation.map((c, i) => <div className="row mb" key={i} style={{ flexWrap: 'nowrap' }}>
          <span className="small">≥</span><input type="number" min={0} style={{ width: 90 }} value={c.daysBefore} onChange={(e) => { const a = [...f.policy.cancellation]; a[i] = { ...c, daysBefore: Number(e.target.value) }; set('policy', { ...f.policy, cancellation: a }); }} /><span className="small">days before → refund</span>
          <input type="number" min={0} max={100} style={{ width: 90 }} value={c.refundPercent} onChange={(e) => { const a = [...f.policy.cancellation]; a[i] = { ...c, refundPercent: Number(e.target.value) }; set('policy', { ...f.policy, cancellation: a }); }} /><span className="small">%</span>
          <button type="button" className="btn sm" aria-label="Remove tier" onClick={() => set('policy', { ...f.policy, cancellation: f.policy.cancellation.filter((_, j) => j !== i) })}>✕</button></div>)}
        <button type="button" className="btn sm" onClick={() => set('policy', { ...f.policy, cancellation: [...f.policy.cancellation, { daysBefore: 0, refundPercent: 0 }] })}>+ Add tier</button></div>
      <div className="card"><h3 className="mb">Traveler info</h3><div className="grid g2">
        <Field label="Captain contact"><input value={f.captainContact} onChange={(e) => set('captainContact', e.target.value)} /></Field><Field label="Emergency number"><input value={f.emergencyNumber} onChange={(e) => set('emergencyNumber', e.target.value)} /></Field>
        <Field label="Packing list"><textarea value={f.packingList} onChange={(e) => set('packingList', e.target.value)} /></Field><Field label="Weather note"><textarea value={f.weatherNote} onChange={(e) => set('weatherNote', e.target.value)} /></Field></div></div>
      <div className="card row between"><label className="row" style={{ margin: 0, cursor: 'pointer' }}><input type="checkbox" style={{ width: 22, height: 22, minHeight: 0 }} checked={publish} onChange={(e) => setPublish(e.target.checked)} /><span><b>Publish</b> — the bot can answer about this trip & travelers can book</span></label>
        <div className="row"><button type="button" className="btn" onClick={() => nav(-1)}>Cancel</button><button className="btn primary" disabled={busy}>Save trip</button></div></div>
    </form>
  );
}
