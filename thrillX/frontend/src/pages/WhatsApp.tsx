import { useEffect, useState } from 'react';
import { api, dtt } from '../api';
import { Async, Badge, Confirm, Field, Stat, Status, useAction, useLoad } from '../ui';

export default function WhatsApp() {
  const s = useLoad(() => api.get('/whatsapp/status'), []);
  const { run, busy } = useAction();
  const [phone, setPhone] = useState(''); const [test, setTest] = useState(''); const [confirmOff, setConfirmOff] = useState(false);
  const st = s.data?.status;
  useEffect(() => { const t = setInterval(() => void s.reload(), st === 'connected' ? 15000 : 2500); return () => clearInterval(t); }, [st]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="col">
      <h1>WhatsApp connection</h1>
      <Async s={s}>{(d) => <>
        {d.status === 'banned' && <div className="alert error">Your number looks <b>restricted</b>. All sending is stopped. Switch to a new dedicated number or migrate to the official Cloud API.</div>}
        {d.status === 'logged_out' && <div className="alert error">Session logged out. Re-link your number below.</div>}
        {d.needsManualResume && d.status === 'connected' && <div className="alert warn row between">Sending is paused after a disconnect. Queued messages are on hold ({d.queuePending}).<button className="btn sm primary" disabled={busy} onClick={() => run(async () => { await api.post('/whatsapp/resume'); await s.reload(); }, 'Resuming')}>Confirm & resume</button></div>}
        <div className="grid g4">
          <div className="card stat"><div className="l">Status</div><div className="v" style={{ fontSize: 18 }}><Status s={d.status} /></div><div className="small muted">{d.number ? `+${d.number}` : 'No number linked'}</div></div>
          <Stat label="Last activity" value={<span style={{ fontSize: 16 }}>{dtt(d.lastSeen)}</span>} />
          <Stat label="Sent today" value={`${d.dailySent} / ${d.dailyCap}`} sub={d.warmup ? 'Warm-up period: low volume cap' : 'Daily cap'} />
          <Stat label="Queue" value={d.queuePending} sub={d.queueBlocked ? `${d.queueBlocked} blocked/failed (7d)` : 'pending messages'} />
        </div>
        <div className="grid g2">
          <div className="card"><h3>Link a number</h3>
            <p className="small muted">Use a <b>dedicated business number</b> — never a personal or employer number. WhatsApp → Linked devices → Link a device.</p>
            {d.status === 'qr' && d.qr && <div className="mb">{d.qr.startsWith('data:') ? <img className="qr" src={d.qr} alt="WhatsApp QR code" /> : <code style={{ wordBreak: 'break-all' }}>{d.qr}</code>}<div className="small muted">QR refreshes automatically. Scan with the phone.</div></div>}
            {d.pairingCode && <div className="alert info mb">Pairing code: <b style={{ fontSize: 20, letterSpacing: 2 }}>{d.pairingCode}</b></div>}
            {d.status !== 'connected' && <>
              <button className="btn primary" disabled={busy || d.status === 'connecting'} onClick={() => run(async () => { await api.post('/whatsapp/connect', {}); await s.reload(); }, 'Requesting QR…')}>{d.status === 'qr' ? 'Regenerate QR' : 'Show QR code'}</button>
              <div className="mt"><Field label="…or use a pairing code (enter number with country code)"><div className="row"><input style={{ flex: 1 }} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="9198XXXXXXXX" inputMode="tel" /><button className="btn" disabled={busy || phone.length < 8} onClick={() => run(async () => { await api.post('/whatsapp/connect', { phone }); await s.reload(); }, 'Requesting code…')}>Get code</button></div></Field></div></>}
            {d.status === 'connected' && <button className="btn danger" onClick={() => setConfirmOff(true)}>Disconnect</button>}
          </div>
          <div className="card"><h3>Bot</h3>
            <p className="small muted">When off, messages still arrive in the Inbox but the assistant never replies.</p>
            <label className="row" style={{ cursor: 'pointer' }}><input type="checkbox" style={{ width: 22, height: 22, minHeight: 0 }} checked={d.botEnabled} onChange={(e) => run(async () => { await api.post('/whatsapp/bot', { enabled: e.target.checked }); await s.reload(); }, e.target.checked ? 'Bot is live' : 'Bot paused')} /><b>Bot {d.botEnabled ? 'ON' : 'OFF'}</b></label>
            <hr style={{ border: 0, borderTop: '1px solid var(--line)', margin: '16px 0' }} />
            <h3>Send a test message</h3>
            <div className="row mt"><input style={{ flex: 1 }} value={test} onChange={(e) => setTest(e.target.value)} placeholder="Your own number, e.g. 9198…" inputMode="tel" /><button className="btn" disabled={busy || d.status !== 'connected' || test.length < 8} onClick={() => run(async () => { const r = await api.post('/whatsapp/test-message', { phone: test }); if (!r.queued) throw new Error(r.reason); }, 'Test message queued')}>Send</button></div>
          </div>
        </div>
        {d.disconnects.length > 0 && <div className="card"><h3>Recent disconnects</h3>{d.disconnects.map((x: any, i: number) => <div key={i} className="small row between" style={{ padding: '6px 0' }}><span>{x.reason}</span><Badge>{dtt(x.at)}</Badge></div>)}</div>}
        <div className="alert info small"><b>Safe-sending rules are always on:</b> replies-first, human-like delays & typing, per-number daily cap with warm-up, no cold outreach, instant STOP opt-outs, quiet hours. WhatsApp via Baileys is unofficial — plan a move to the official Cloud API before scaling.</div>
      </>}</Async>
      {confirmOff && <Confirm danger text="Disconnect and log out this WhatsApp session? The bot will stop replying until you re-link." onNo={() => setConfirmOff(false)} onYes={() => { setConfirmOff(false); void run(async () => { await api.post('/whatsapp/disconnect'); await s.reload(); }, 'Disconnect requested'); }} />}
    </div>
  );
}
