import { NavLink, Outlet } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { api } from './api';
import { useAuth } from './auth';

const OWNER_NAV: [string, string, string][] = [
  ['/', '🏠', 'Home'], ['/inbox', '💬', 'Inbox'], ['/leads', '🧲', 'Leads'], ['/trips', '🧳', 'Trips'], ['/customers', '👥', 'Customers'],
  ['/broadcasts', '📣', 'Broadcasts'], ['/bot', '🤖', 'Bot & KB'], ['/analytics', '📈', 'Analytics'], ['/whatsapp', '🟢', 'WhatsApp'], ['/team', '🧑‍🤝‍🧑', 'Team'], ['/settings', '⚙️', 'Settings'],
];
const CAPTAIN_NAV: [string, string, string][] = [['/trips', '🧳', 'My trips'], ['/inbox', '💬', 'Inbox']];
const ADMIN_NAV: [string, string, string][] = [['/admin', '🛠️', 'Tenants'], ['/admin/sessions', '📡', 'Sessions'], ['/admin/usage', '💸', 'Usage']];
const MOBILE_OWNER = ['/', '/inbox', '/leads', '/trips', '/whatsapp'];

export default function Layout() {
  const { me, logout } = useAuth();
  const role = me!.user.role;
  const features = me!.tenant?.settings?.features ?? {};
  const nav = (role === 'admin' ? ADMIN_NAV : role === 'captain' ? CAPTAIN_NAV : OWNER_NAV).filter((n) => n[0] !== '/broadcasts' || features.broadcasts);
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (role === 'admin') return;
    const load = () => api.get('/inbox?filter=unread&limit=100').then((l: any[]) => setUnread(l.length)).catch(() => {});
    void load(); const t = setInterval(load, 20000); return () => clearInterval(t);
  }, [role]);
  const mobile = role === 'owner' ? nav.filter((n) => MOBILE_OWNER.includes(n[0])) : nav;
  const link = (n: [string, string, string]) => (
    <NavLink key={n[0]} to={n[0]} end={n[0] === '/' || n[0] === '/admin'} className={({ isActive }) => (isActive ? 'on' : '')}>
      <span className="ic">{n[1]}</span><span>{n[2]}</span>{n[0] === '/inbox' && unread > 0 && <span className="badge brand n">{unread}</span>}
    </NavLink>
  );
  return (
    <div className="app">
      <aside className="side" aria-label="Main navigation">
        <div className="logo">🧳 TripDesk</div>
        <div className="small muted" style={{ padding: '0 12px 10px' }}>{me!.tenant?.brand ?? 'Platform admin'}</div>
        {nav.map(link)}
        <div style={{ padding: 12, marginTop: 16 }} className="small muted">{me!.user.name} · {role}<br /><a href="#" onClick={(e) => { e.preventDefault(); void logout(); }}>Sign out</a></div>
      </aside>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="top"><strong>🧳 TripDesk</strong><span className="small"><a href="#" onClick={(e) => { e.preventDefault(); void logout(); }}>Sign out</a></span></div>
        <main className="main"><Outlet /></main>
      </div>
      <nav className="bottom-nav" aria-label="Quick navigation">{mobile.map(link)}</nav>
    </div>
  );
}
