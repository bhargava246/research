import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import { Loading } from './ui';
import Layout from './Layout';
import Login from './pages/Login';
import Home from './pages/Home';
import WhatsApp from './pages/WhatsApp';
import Inbox from './pages/Inbox';
import Leads from './pages/Leads';
import Trips from './pages/Trips';
import TripForm from './pages/TripForm';
import TripDetail from './pages/TripDetail';
import Customers from './pages/Customers';
import Broadcasts from './pages/Broadcasts';
import Bot from './pages/Bot';
import Analytics from './pages/Analytics';
import Team from './pages/Team';
import Settings from './pages/Settings';
import Admin from './pages/Admin';
import Portal from './portal/Portal';

export default function App() {
  const { me, loading } = useAuth();
  return (
    <Routes>
      <Route path="/t/:token/*" element={<Portal />} />
      <Route path="/login" element={me ? <Navigate to={me.user.role === 'admin' ? '/admin' : '/'} replace /> : <Login />} />
      <Route path="/*" element={loading ? <Loading /> : !me ? <Navigate to="/login" replace /> : <Layout />}>
        {me?.user.role === 'admin' ? (
          <>
            <Route path="admin/*" element={<Admin />} />
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </>
        ) : (
          <>
            <Route index element={me?.user.role === 'captain' ? <Navigate to="/trips" replace /> : <Home />} />
            <Route path="inbox" element={<Inbox />} />
            <Route path="trips" element={<Trips />} />
            <Route path="trips/:id" element={<TripDetail />} />
            {me?.user.role === 'owner' && (
              <>
                <Route path="whatsapp" element={<WhatsApp />} />
                <Route path="leads" element={<Leads />} />
                <Route path="trips/new" element={<TripForm />} />
                <Route path="trips/:id/edit" element={<TripForm />} />
                <Route path="customers" element={<Customers />} />
                {me?.tenant?.settings?.features?.broadcasts && <Route path="broadcasts" element={<Broadcasts />} />}
                <Route path="bot" element={<Bot />} />
                <Route path="analytics" element={<Analytics />} />
                <Route path="team" element={<Team />} />
                <Route path="settings" element={<Settings />} />
              </>
            )}
            <Route path="*" element={<Navigate to="/" replace />} />
          </>
        )}
      </Route>
    </Routes>
  );
}
