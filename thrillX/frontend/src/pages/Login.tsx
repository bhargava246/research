import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Field, useAction } from '../ui';

export default function Login() {
  const { login } = useAuth();
  const { run, busy } = useAction();
  const [step, setStep] = useState<'id' | 'otp' | 'signup'>('id');
  const [identifier, setIdentifier] = useState(''); const [code, setCode] = useState(''); const [devOtp, setDevOtp] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState(''); const [name, setName] = useState('');

  const request = () => run(async () => { const r = await api.post('/auth/otp/request', { identifier }); setDevOtp(r.devOtp ?? null); setStep('otp'); }, 'Code sent');
  const verify = (extra?: object) => run(async () => {
    const r = await api.post('/auth/otp/verify', { identifier, code, ...extra });
    if (r.needsSignup) { setStep('signup'); return; }
    await login(r.accessToken, r.refreshToken);
  });
  return (
    <div style={{ minHeight: '100%', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div className="card" style={{ width: '100%', maxWidth: 400 }}>
        <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--brand)' }}>🧳 TripDesk</div>
        <p className="muted">AI WhatsApp assistant & operations desk for trip organizers.</p>
        {step === 'id' && <form onSubmit={(e) => { e.preventDefault(); void request(); }}>
          <Field label="Email or phone number"><input autoFocus value={identifier} onChange={(e) => setIdentifier(e.target.value)} placeholder="you@example.com or 98765 43210" inputMode="email" required minLength={5} /></Field>
          <button className="btn primary" style={{ width: '100%' }} disabled={busy}>Send code</button></form>}
        {step === 'otp' && <form onSubmit={(e) => { e.preventDefault(); void verify(); }}>
          <Field label={`6-digit code sent to ${identifier}`}><input autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="••••••" required minLength={6} /></Field>
          {devOtp && <div className="alert info mb">Dev mode code: <b>{devOtp}</b></div>}
          <button className="btn primary" style={{ width: '100%' }} disabled={busy || code.length !== 6}>Verify & continue</button>
          <button type="button" className="btn ghost" style={{ width: '100%', marginTop: 6 }} onClick={() => setStep('id')}>Back</button></form>}
        {step === 'signup' && <form onSubmit={(e) => { e.preventDefault(); void verify({ workspace, name }); }}>
          <div className="alert info mb">New here? Create your workspace.</div>
          <Field label="Your name"><input value={name} onChange={(e) => setName(e.target.value)} required /></Field>
          <Field label="Organization / trip club name"><input value={workspace} onChange={(e) => setWorkspace(e.target.value)} required minLength={2} /></Field>
          <button className="btn primary" style={{ width: '100%' }} disabled={busy}>Create workspace</button></form>}
      </div>
    </div>
  );
}
