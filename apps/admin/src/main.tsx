import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, getToken, setToken } from './api';
import './styles.css';
import { Dashboard } from './pages/Dashboard';
import { Recepcion } from './pages/Recepcion';
import { Housekeeping } from './pages/Housekeeping';
import { Finanzas } from './pages/Finanzas';
import { Ingresos } from './pages/Ingresos';
import { Onboarding } from './pages/Onboarding';
import { Facturas } from './pages/Facturas';
import { Cadena } from './pages/Cadena';
import { Marketing } from './pages/Marketing';
import { Usuarios } from './pages/Usuarios';
import { Comercial } from './pages/Comercial';
import { Auditoria } from './pages/Auditoria';
import { getLang, setLang, subscribeLang, t, type Lang } from './i18n';

type Page = 'dashboard' | 'ingresos' | 'recepcion' | 'housekeeping' | 'finanzas' | 'facturas' | 'cadena' | 'marketing' | 'comercial' | 'auditoria' | 'usuarios' | 'onboarding';

const NAV: Array<{ id: Page; label: string }> = [
  { id: 'dashboard', label: 'dashboard' },
  { id: 'ingresos', label: 'ingresos' },
  { id: 'recepcion', label: 'recepcion' },
  { id: 'housekeeping', label: 'housekeeping' },
  { id: 'finanzas', label: 'finanzas' },
  { id: 'facturas', label: 'facturas' },
  { id: 'cadena', label: 'cadena' },
  { id: 'marketing', label: 'marketing' },
  { id: 'comercial', label: 'comercial' },
  { id: 'auditoria', label: 'auditoria' },
  { id: 'usuarios', label: 'usuarios' },
  { id: 'onboarding', label: 'onboarding' }
];

function useLang(): Lang {
  const [lang, setLangState] = useState(getLang());
  useEffect(() => subscribeLang(() => setLangState(getLang())), []);
  return lang;
}

function Login({ onLogin }: { onLogin: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await api<{ token?: string; twoFactorRequired?: boolean; challengeToken?: string }>('/gateway/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password })
      });
      if (res.twoFactorRequired && res.challengeToken) {
        const code = window.prompt(t('twoFactorCode') ?? 'Código 2FA');
        if (!code) return;
        const verified = await api<{ token: string }>('/gateway/auth/2fa/verify', {
          method: 'POST',
          body: JSON.stringify({ challengeToken: res.challengeToken, code })
        });
        setToken(verified.token);
      } else if (res.token) {
        setToken(res.token);
      }
      onLogin();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={submit} className="login">
      <h1>SistemaHoteles</h1>
      <input type="email" placeholder={t('email')} value={email} onChange={(e) => setEmail(e.target.value)} required />
      <input type="password" placeholder={t('password')} value={password} onChange={(e) => setPassword(e.target.value)} required />
      {error && <p className="error">{error}</p>}
      <button type="submit">{t('login')}</button>
    </form>
  );
}

function App() {
  const lang = useLang();
  const [authed, setAuthed] = useState(Boolean(getToken()));
  const [page, setPage] = useState<Page>('dashboard');
  const [hotels, setHotels] = useState<Array<{ id: string; name: string }>>([]);
  const [hotelId, setHotelId] = useState(localStorage.getItem('sh_hotel') ?? '');

  const loadHotels = () => {
    api<Array<{ id: string; name: string }>>('/core-pms/hotels')
      .then((list) => {
        setHotels(list);
        if (!list.find((h) => h.id === hotelId)) {
          const first = list[0]?.id ?? '';
          setHotelId(first);
          localStorage.setItem('sh_hotel', first);
        }
      })
      .catch(() => setHotels([]));
  };

  useEffect(loadHotels, []);

  if (!authed) return <Login onLogin={() => setAuthed(true)} />;

  return (
    <div className="layout">
      <nav>
        <strong>SistemaHoteles</strong>
        {NAV.map((item) => (
          <button key={item.id} className={page === item.id ? 'active' : ''} onClick={() => setPage(item.id)}>
            {t(item.label)}
          </button>
        ))}
        <select
          value={hotelId}
          onChange={(e) => {
            setHotelId(e.target.value);
            localStorage.setItem('sh_hotel', e.target.value);
          }}
        >
          {hotels.map((h) => (
            <option key={h.id} value={h.id}>
              {h.name}
            </option>
          ))}
        </select>
        <select
          value={lang}
          onChange={(e) => setLang(e.target.value as Lang)}
        >
          <option value="es">ES</option>
          <option value="en">EN</option>
        </select>
        <button
          className="logout"
          onClick={() => {
            setToken(null);
            setAuthed(false);
          }}
        >
          {t('logout')}
        </button>
      </nav>
      <main>
        {page === 'dashboard' && <Dashboard />}
        {page === 'recepcion' && <Recepcion />}
        {page === 'housekeeping' && <Housekeeping />}
        {page === 'finanzas' && <Finanzas />}
        {page === 'ingresos' && <Ingresos />}
        {page === 'facturas' && <Facturas hotels={hotels} hotelId={hotelId} />}
        {page === 'cadena' && <Cadena />}
        {page === 'marketing' && <Marketing hotelId={hotelId} />}
        {page === 'comercial' && <Comercial hotelId={hotelId} />}
        {page === 'auditoria' && <Auditoria hotelId={hotelId} />}
        {page === 'usuarios' && <Usuarios />}
        {page === 'onboarding' && <Onboarding onCreated={loadHotels} />}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}
