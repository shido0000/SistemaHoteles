import { useEffect, useState } from 'react';
import { api } from '../api';

interface Task {
  id: string;
  type: string;
  room_id: string | null;
  status: string;
  assignee: string | null;
  due_at: string | null;
}

export function Housekeeping() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [room, setRoom] = useState('');
  const [type, setType] = useState('cleaning');
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const res = await api<Task[]>('/ops/tasks?status=open');
      setTasks(Array.isArray(res) ? res : []);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api('/ops/tasks', {
        method: 'POST',
        body: JSON.stringify({ type, roomId: room || undefined })
      });
      setRoom('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function complete(id: string) {
    try {
      await api(`/ops/tasks/${id}/complete`, { method: 'POST' });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section>
      <h1>Housekeeping</h1>
      {error && <p className="error">{error}</p>}
      <form onSubmit={create}>
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="cleaning">Limpieza</option>
          <option value="checkout_clean">Limpieza de salida</option>
          <option value="maintenance">Mantenimiento</option>
        </select>
        <input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="Habitación (UUID opcional)" size={40} />
        <button type="submit">Crear tarea</button>
      </form>
      <table>
        <thead>
          <tr>
            <th>Tipo</th>
            <th>Habitación</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => (
            <tr key={t.id}>
              <td>{t.type}</td>
              <td>{t.room_id ?? '—'}</td>
              <td>{t.status}</td>
              <td>
                {t.status !== 'completed' && <button onClick={() => complete(t.id)}>Completar</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
