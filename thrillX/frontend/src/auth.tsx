import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, staffSession } from './api';

export interface Me { user: { _id: string; name: string; role: 'owner' | 'captain' | 'admin'; tripIds: string[]; email?: string; phone?: string }; tenant: any | null }
interface Ctx { me: Me | null; loading: boolean; refresh: () => Promise<void>; login: (a: string, r: string) => Promise<void>; logout: () => Promise<void> }
const C = createContext<Ctx>(null as never);
export const useAuth = () => useContext(C);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null); const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    if (!staffSession.access && !staffSession.refresh) { setMe(null); setLoading(false); return; }
    try { setMe(await api.get('/auth/me')); } catch { setMe(null); } finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); const h = () => setMe(null); window.addEventListener('td-logout', h); return () => window.removeEventListener('td-logout', h); }, [refresh]);
  const login = async (a: string, r: string) => { staffSession.set(a, r); await refresh(); };
  const logout = async () => { const rt = staffSession.refresh; try { await api.post('/auth/logout', { refreshToken: rt }); } catch { /* ignore */ } staffSession.clear(); setMe(null); };
  return <C.Provider value={{ me, loading, refresh, login, logout }}>{children}</C.Provider>;
}
