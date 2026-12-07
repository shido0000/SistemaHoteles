export interface PmsClientOptions {
  baseUrl: string;
  apiKey?: string;
}

export class PmsClient {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;

  constructor(options: PmsClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.headers = { 'content-type': 'application/json' };
    if (options.apiKey) this.headers['x-api-key'] = options.apiKey;
  }

  async request<T>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { ...this.headers, ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const payload = (await response.json().catch(() => null)) as { message?: string } | null;
    if (!response.ok) {
      const error = new Error(payload?.message ?? `PMS request failed: ${method} ${path} ${response.status}`);
      Object.assign(error, { statusCode: response.status, code: 'pms_error', detail: payload });
      throw error;
    }
    return payload as T;
  }

  events(after: number, limit = 100) {
    return this.request<Array<{ id: number; type: string; payload: Record<string, unknown>; occurred_at: string }>>(
      'GET',
      `/events?after=${after}&limit=${limit}`
    );
  }
}

export interface OutboxEventPayload {
  id: number;
  type: string;
  payload: Record<string, unknown>;
  occurred_at: string;
}

export class OutboxPoller {
  private readonly pms: PmsClient;
  private readonly handlers: Record<string, (event: OutboxEventPayload) => void | Promise<void>>;
  private readonly intervalMs: number;
  private lastId = 0;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(pms: PmsClient, handlers: Record<string, (event: OutboxEventPayload) => void | Promise<void>>, options: { intervalMs?: number } = {}) {
    this.pms = pms;
    this.handlers = handlers;
    this.intervalMs = options.intervalMs ?? 3000;
  }

  async poll(): Promise<number> {
    const events = await this.pms.events(this.lastId);
    for (const event of events) {
      this.lastId = Math.max(this.lastId, event.id);
      const handler = this.handlers[event.type] ?? this.handlers['*'];
      if (handler) {
        try {
          await handler(event);
        } catch (err) {
          console.error(`outbox handler failed for ${event.type}#${event.id}`, err);
        }
      }
    }
    return events.length;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      this.poll()
        .catch((err) => console.error('outbox poll failed', err.message))
        .finally(() => {
          this.running = false;
        });
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
