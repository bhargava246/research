import { Link, useNavigate } from 'react-router-dom';
import { api, dt, inr } from '../api';
import { useAuth } from '../auth';
import { Async, Empty, Status, useAction, useLoad } from '../ui';

export default function Trips() {
  const { me } = useAuth(); const nav = useNavigate(); const { run } = useAction();
  const trips = useLoad(() => api.get('/trips'), []); const owner = me!.user.role === 'owner';
  return (
    <div>
      <div className="row between mb"><h1>{owner ? 'Trips' : 'My trips'}</h1>{owner && <Link className="btn primary" to="/trips/new">+ New trip</Link>}</div>
      <Async s={trips}>{(ts) => !ts.length ? <Empty>{owner ? 'No trips yet. Create your first trip so the bot can answer enquiries.' : 'No trips assigned to you yet.'}</Empty> : (
        <div className="grid g2">{ts.map((t: any) => { const filled = t.seats_booked + t.seats_held; return (
          <div className="card" key={t._id}><div className="row between"><Link to={`/trips/${t._id}`}><h3>{t.title}</h3></Link><Status s={t.status} /></div>
            <div className="small muted">{t.destination} · {dt(t.start_date)} → {dt(t.end_date)}</div>
            <div className="bar mt"><i style={{ width: `${Math.min(100, (filled / t.seats_total) * 100)}%` }} /></div>
            <div className="row between small mt"><span>{filled}/{t.seats_total} seats ({t.seats_held} held)</span><span>{inr(t.price)}{t.revenue != null && ` · rev ${inr(t.revenue)}`}</span></div>
            <div className="row mt"><Link className="btn sm" to={`/trips/${t._id}`}>Open</Link>{owner && <><Link className="btn sm" to={`/trips/${t._id}/edit`}>Edit</Link>
              <button className="btn sm" onClick={() => run(async () => { const d = await api.post(`/trips/${t._id}/duplicate`); nav(`/trips/${d._id}/edit`); }, 'Duplicated as draft')}>Duplicate</button></>}
              {!t.published && <span className="badge warn">bot can't see this</span>}</div></div>); })}</div>)}</Async>
    </div>
  );
}
