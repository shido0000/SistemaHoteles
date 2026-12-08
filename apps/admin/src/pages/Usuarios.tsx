import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { t } from '../i18n';

interface User {
  id: string;
  email: string;
  role: string;
  hotelId: string | null;
  active: boolean;
  twoFactorEnabled: boolean;
  createdAt: string;
}

const ROLES = ['recepcion', 'housekeeper', 'fnb', 'finanzas', 'marketing', 'gerente', 'direccion'] as const;

export function Usuarios() {
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<string>('recepcion');

  const load = useCallback(async () => {
    try {
      setUsers(await api<User[]>('/gateway/auth/users'));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await api('/gateway/auth/users', {
        method: 'POST',
        body: JSON.stringify({ email, password, role })
      });
      setEmail('');
      setPassword('');
      setNotice(t('userCreated'));
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function updateUser(id: string, patch: { role?: string; active?: boolean }) {
    setError(null);
    setNotice(null);
    try {
      await api(`/gateway/auth/users/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section>
      <h2>{t('usuarios')}</h2>
      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
      <table>
        <thead>
          <tr>
            <th>{t('email')}</th>
            <th>{t('role')}</th>
            <th>{t('active')}</th>
            <th>2FA</th>
            <th>{t('actions')}</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.email}</td>
              <td>
                <select value={u.role} onChange={(e) => updateUser(u.id, { role: e.target.value })}>
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </td>
              <td>{u.active ? '✓' : '✗'}</td>
              <td>{u.twoFactorEnabled ? '✓' : '—'}</td>
              <td>
                <button onClick={() => updateUser(u.id, { active: !u.active })}>
                  {u.active ? t('deactivate') : t('activate')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>{t('createUser')}</h3>
      <form onSubmit={createUser} className="inline-form">
        <input type="email" placeholder={t('email')} value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input
          type="password"
          placeholder={t('password')}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          minLength={8}
          required
        />
        <select value={role} onChange={(e) => setRole(e.target.value)}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <button type="submit">{t('create')}</button>
      </form>
    </section>
  );
}
