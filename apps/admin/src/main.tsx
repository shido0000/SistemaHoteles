import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, getToken, setToken } from './api';
import './styles.css';
import { Dashboard } from './pages/Dashboard';
import { Recepcion } from './pages/Recepcion';
import { Housekeeping } from './pages/Housekeeping';
import { Finanzas } from './pages/Finanzas';
import { Ingresos } from './pages/Ingresos';

type Page = 'dashboard' | 'ingresos' | 'recepcion' | 'housekeeping' | 'finanzas';

const NAV: Array<{ id: Page; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'ingresos', label: 'Ingresos' },
  { id: 'recepcion', label: 'Recepción' },
  { id: 'housekeeping', label: 'Housekeeping' },
  { id: 'finanzas', label: 'Finanzas' }
];

function Login({ onLogin }: { onLogin: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await api<{ token: string }>('/gateway/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password })
      });
      setToken(res.token);
      onLogin();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={submit} className="login">
      <h1>SistemaHoteles</h1>
      <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <input type="password" placeholder="Contraseña" value={password} onChange={(e) => setPassword(e.target.value)} required />
      {error && <p className="error">{error}</p>}
      <button type="submit">Entrar</button>
    </form>
  );
}

function App() {
  const [authed, setAuthed] = useState(Boolean(getToken()));
  const [page, setPage] = useState<Page>('dashboard');

  if (!authed) return <Login onLogin={() => setAuthed(true)} />;

  return (
    <div className="layout">
      <nav>
        <strong>SistemaHoteles</strong>
        {NAV.map((item) => (
          <button key={item.id} className={page === item.id ? 'active' : ''} onClick={() => setPage(item.id)}>
            {item.label}
          </button>
        ))}
        <button
          className="logout"
          onClick={() => {
            setToken(null);
            setAuthed(false);
          }}
        >
          Salir
        </button>
      </nav>
      <main>
        {page === 'dashboard' && <Dashboard />}
        {page === 'recepcion' && <Recepcion />}
        {page === 'housekeeping' && <Housekeeping />}
        {page === 'finanzas' && <Finanzas />}
        {page === 'ingresos' && <Ingresos />}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
