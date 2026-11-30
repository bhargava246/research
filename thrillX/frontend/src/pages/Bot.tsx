import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Async, Badge, Empty, Field, Tabs, useAction, useLoad } from '../ui';

export default function Bot() {
  const [tab, setTab] = useState('sandbox');
  return <div><h1>Bot & knowledge base</h1><Tabs value={tab} onChange={setTab} tabs={[['sandbox', 'Test the bot'], ['faq', 'FAQs & policies'], ['review', 'Review queue'], ['quick', 'Quick replies'], ['settings', 'Tone & hours']]} />
    {tab === 'sandbox' && <Sandbox />}{tab === 'faq' && <Faqs />}{tab === 'review' && <Review />}{tab === 'quick' && <Quick />}{tab === 'settings' && <BotSettings />}</div>;
}

function Sandbox() {
  const [msgs, setMsgs] = useState<{ who: 'me' | 'bot'; text: string; meta?: any }[]>([]); const [text, setText] = useState(''); const [state, setState] = useState<any>(null); const [lang, setLang] = useState<string | undefined>(); const { run, busy } = useAction(); const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs.length]);
  const send = (t = text) => { if (!t.trim()) return; setText(''); setMsgs((m) => [...m, { who: 'me', text: t }]);
    void run(async () => { const r = await api.post('/bot/test', { text: t, state, lang }); setState(r.state); setLang(r.lang); setMsgs((m) => [...m, ...r.replies.map((x: string, i: number) => ({ who: 'bot' as const, text: x, meta: i === 0 ? r : undefined })), ...(r.docs?.length ? [{ who: 'bot' as const, text: `📎 would send: ${r.docs.join(', ')}` }] : [])]); }); };
  return <div className="grid g2"><div className="card" style={{ display: 'flex', flexDirection: 'column', height: 520 }}>
    <div className="row between"><h3>Sandbox chat</h3><button className="btn sm" onClick={() => { setMsgs([]); setState(null); setLang(undefined); }}>Reset</button></div>
    <p className="small muted">Runs the real bot against your published trips & FAQs. Nothing is sent, booked or charged.</p>
    <div className="thread" style={{ borderRadius: 10 }}>{msgs.length === 0 && <div className="muted small">Try: “Manali trip kab hai? price?”, “I want to book 2 seats”, “refund chahiye”.</div>}
      {msgs.map((m, i) => <div key={i} className={`bub ${m.who === 'me' ? 'out' : 'in'}`}>{m.text}{m.meta && <div className="meta">{m.meta.log.intent} · {m.meta.log.language}{m.meta.log.handoff ? ' · HANDOFF' : ''}{m.meta.log.llm ? ' · llm' : ''}</div>}</div>)}<div ref={end} /></div>
    <form className="row mt" style={{ flexWrap: 'nowrap' }} onSubmit={(e) => { e.preventDefault(); send(); }}><input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type like a customer…" aria-label="Test message" /><button className="btn primary" disabled={busy}>Send</button></form></div>
    <div className="card"><h3>What to check</h3><ul className="small"><li>Prices, dates and seats match your trip exactly</li><li>Unknown questions are handed off, never guessed</li><li>Refund / complaint / safety topics go to a human</li><li>Hinglish gets a Hinglish reply</li></ul>
      {msgs.some((m) => m.meta?.handoff) && <div className="alert warn small">Handoff triggered: {msgs.filter((m) => m.meta?.handoff).slice(-1)[0].meta.handoff.reason}</div>}</div></div>;
}

function Faqs() {
  const d = useLoad(() => api.get('/kb/faqs'), []); const { run, busy } = useAction(); const [f, setF] = useState({ question: '', answer: '', category: 'faq' });
  return <div className="col"><div className="card"><h3>Add FAQ / policy</h3><p className="small muted">The bot answers only from trips, FAQs and policies you add here. Anything else is handed to you.</p>
    <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.post('/kb/faqs', f); setF({ ...f, question: '', answer: '' }); await d.reload(); }, 'Added'); }}>
      <div className="grid g2"><Field label="Question"><input required value={f.question} onChange={(e) => setF({ ...f, question: e.target.value })} placeholder="Is it safe for solo women?" /></Field><Field label="Type"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="faq">FAQ</option><option value="policy">Policy</option><option value="packing">Packing</option><option value="safety">Safety</option></select></Field></div>
      <Field label="Answer"><textarea required value={f.answer} onChange={(e) => setF({ ...f, answer: e.target.value })} /></Field><button className="btn primary" disabled={busy}>Add</button></form></div>
    <Async s={d}>{(rows) => !rows.length ? <Empty>No FAQs yet.</Empty> : rows.map((r: any) => <FaqRow key={r._id} r={r} onDone={d.reload} />)}</Async></div>;
}
function FaqRow({ r, onDone }: { r: any; onDone: () => void }) {
  const [e, setE] = useState(false); const [f, setF] = useState(r); const { run } = useAction();
  return <div className="card">{e ? <><input value={f.question} onChange={(x) => setF({ ...f, question: x.target.value })} /><textarea className="mt" value={f.answer} onChange={(x) => setF({ ...f, answer: x.target.value })} /><div className="row mt"><button className="btn sm primary" onClick={() => run(async () => { await api.put(`/kb/faqs/${r._id}`, { question: f.question, answer: f.answer, category: f.category }); setE(false); onDone(); }, 'Saved')}>Save</button><button className="btn sm" onClick={() => setE(false)}>Cancel</button></div></> :
    <><div className="row between"><strong>{r.question}</strong><Badge>{r.category}</Badge></div><p className="small" style={{ whiteSpace: 'pre-wrap' }}>{r.answer}</p><div className="row"><button className="btn sm" onClick={() => setE(true)}>Edit</button><button className="btn sm ghost" onClick={() => run(async () => { await api.del(`/kb/faqs/${r._id}`); onDone(); })}>Delete</button></div></>}</div>;
}

function Review() {
  const d = useLoad(() => api.get('/bot/review'), []); const { run } = useAction(); const [ans, setAns] = useState<Record<string, string>>({}); const [cor, setCor] = useState<Record<string, string>>({});
  return <Async s={d}>{({ unanswered, answers }) => <div className="col">
    <h3>Unanswered questions ({unanswered.length})</h3>
    {!unanswered.length ? <Empty>Nothing waiting. Questions the bot couldn't answer appear here.</Empty> : unanswered.map((q: any) => <div className="card" key={q._id}><strong>“{q.question}”</strong>
      <textarea className="mt" placeholder="Write the correct answer to add it to your FAQs" value={ans[q._id] ?? ''} onChange={(e) => setAns({ ...ans, [q._id]: e.target.value })} />
      <div className="row mt"><button className="btn sm primary" disabled={!ans[q._id]} onClick={() => run(async () => { await api.post(`/bot/review/unanswered/${q._id}`, { answer: ans[q._id], addToKb: true }); await d.reload(); }, 'Added to FAQs')}>Add to FAQs</button><button className="btn sm" onClick={() => run(async () => { await api.post(`/bot/review/unanswered/${q._id}`, { addToKb: false }); await d.reload(); })}>Dismiss</button></div></div>)}
    <h3 className="mt">Recent bot answers (audit)</h3>
    <div className="tbl-wrap"><table><thead><tr><th>Answer</th><th>Intent</th><th>Data used</th><th /></tr></thead><tbody>{answers.map((m: any) => <tr key={m._id}><td style={{ maxWidth: 360 }}>{m.text}{m.botMeta?.corrected && <div className="alert ok small mt">Correction: {m.botMeta.corrected}</div>}</td><td>{m.botMeta?.intent}{m.botMeta?.handoff && <Badge tone="bad">handoff</Badge>}</td><td className="small muted">{(m.botMeta?.dataUsed ?? []).join(', ') || '—'}</td>
      <td>{!m.botMeta?.corrected && <details><summary className="small" style={{ cursor: 'pointer' }}>Correct</summary><textarea value={cor[m._id] ?? ''} onChange={(e) => setCor({ ...cor, [m._id]: e.target.value })} placeholder="Correct answer" /><button className="btn sm mt" disabled={!cor[m._id]} onClick={() => run(async () => { await api.post(`/bot/review/answers/${m._id}/correct`, { correction: cor[m._id], question: 'Correction: ' + (m.text ?? '').slice(0, 80) }); await d.reload(); }, 'Saved to FAQs')}>Save to FAQs</button></details>}</td></tr>)}</tbody></table></div></div>}</Async>;
}

function Quick() {
  const d = useLoad(() => api.get('/quick-replies'), []); const { run } = useAction(); const [f, setF] = useState({ name: '', body: '' });
  return <div className="col"><div className="card"><h3>Saved snippets for the Inbox</h3><form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.post('/quick-replies', f); setF({ name: '', body: '' }); await d.reload(); }, 'Saved'); }}><div className="grid g2"><Field label="Label"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Message"><textarea required value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field></div><button className="btn primary">Add</button></form></div>
    <Async s={d}>{(rows) => rows.map((r: any) => <div className="card row between" key={r._id}><div><strong>{r.name}</strong><div className="small muted">{r.body}</div></div><button className="btn sm ghost" onClick={() => run(async () => { await api.del(`/quick-replies/${r._id}`); await d.reload(); })}>Delete</button></div>)}</Async></div>;
}

function BotSettings() {
  const s = useLoad(() => api.get('/settings'), []); const { run, busy } = useAction(); const [f, setF] = useState<any>(null);
  useEffect(() => { if (s.data) setF({ botTone: s.data.settings.botTone, botLanguage: s.data.settings.botLanguage, greeting: s.data.settings.greeting, workingHours: s.data.settings.workingHours, holdingMessageMinutes: s.data.settings.holdingMessageMinutes, botBookingMode: s.data.settings.botBookingMode ?? 'review' }); }, [s.data]);
  if (!f) return null;
  return <div className="card"><div className="grid g2"><Field label="Tone"><select value={f.botTone} onChange={(e) => setF({ ...f, botTone: e.target.value })}><option value="friendly">Friendly</option><option value="formal">Formal</option><option value="casual">Casual</option></select></Field>
    <Field label="Reply language"><select value={f.botLanguage} onChange={(e) => setF({ ...f, botLanguage: e.target.value })}><option value="auto">Match the traveler (English / Hindi / Hinglish)</option><option value="en">Always English</option><option value="hinglish">Always Hinglish</option><option value="hi">Always Hindi</option></select></Field></div>
    <Field label="When a traveler wants to book"><select value={f.botBookingMode} onChange={(e) => setF({ ...f, botBookingMode: e.target.value })}><option value="review">Bot collects details, then my team confirms & sends the payment link (recommended for the first month)</option><option value="auto">Bot holds seats and sends the payment link by itself</option></select></Field>
    <Field label="Greeting message"><textarea value={f.greeting} onChange={(e) => setF({ ...f, greeting: e.target.value })} placeholder="Leave empty for the default greeting" /></Field>
    <Field label="Minutes before a 'please wait' message is sent on a handoff"><input type="number" min={1} max={240} value={f.holdingMessageMinutes} onChange={(e) => setF({ ...f, holdingMessageMinutes: Number(e.target.value) })} /></Field>
    <button className="btn primary" disabled={busy} onClick={() => run(async () => { await api.put('/settings', f); await s.reload(); }, 'Saved')}>Save</button></div>;
}
