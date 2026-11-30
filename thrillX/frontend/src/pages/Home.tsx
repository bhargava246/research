import { Link } from 'react-router-dom';
import { api, dt, inr } from '../api';
import { Async, Stat, useLoad } from '../ui';

export default function Home() {
  const home = useLoad(() => api.get('/analytics/home'), []);
  const onb = useLoad(() => api.get('/onboarding'), []);
  const fmtSec = (s: number | null) => (s == null ? '—' : s < 60 ? `${Math.round(s)}s` : `${(s / 60).toFixed(1)}m`);
  return (
    <div className="col">
      <h1>Overview</h1>
      <Async s={onb}>{(o) => o.steps.some((s: any) => !s.done) && (
        <div className="card"><h3>Get live in under an hour</h3>
          <div className="mt">{o.steps.map((s: any) => <div className="check" key={s.key}><span className={`dot ${s.done ? 'done' : ''}`}>{s.done ? '✓' : ''}</span><Link to={s.href} className="grow" style={{ color: 'inherit', textDecoration: s.done ? 'line-through' : 'none', opacity: s.done ? .6 : 1 }}>{s.label}</Link></div>)}</div></div>)}</Async>
      <Async s={home}>{(h) => <>
        {h.alerts.map((a: any, i: number) => <div key={i} className={`alert ${a.level}`}>{a.href ? <Link to={a.href} style={{ color: 'inherit', fontWeight: 600 }}>{a.text} →</Link> : a.text}</div>)}
        <div className="grid g4">
          <Stat label="New leads today" value={h.newLeadsToday} /><Stat label="Median first response" value={fmtSec(h.medianResponseSec)} sub="last 30 days · target < 60s" />
          <Stat label="Bookings this week" value={h.bookingsThisWeek} /><Stat label="Revenue this month" value={inr(h.revenueThisMonth)} /><Stat label="Pending payments" value={inr(h.pendingPayments)} />
        </div>
        <div className="card"><div className="row between"><h3>Upcoming trips</h3><Link to="/trips">All trips →</Link></div>
          {!h.upcomingTrips.length ? <p className="muted">No open trips. <Link to="/trips/new">Create one</Link>.</p> : h.upcomingTrips.map((t: any) => (
            <Link to={`/trips/${t._id}`} key={t._id} style={{ color: 'inherit', display: 'block', padding: '10px 0', borderBottom: '1px solid var(--line)' }}>
              <div className="row between"><strong>{t.title}</strong><span className="small muted">{dt(t.start_date)}</span></div>
              <div className="bar mt"><i style={{ width: `${Math.min(100, (t.seats_filled / t.seats_total) * 100)}%` }} /></div>
              <div className="small muted">{t.seats_filled}/{t.seats_total} seats filled · {t.seats_available} left</div></Link>))}</div></>}</Async>
    </div>
  );
}
