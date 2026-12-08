export interface PmsOptions {
  baseUrl: string;
  apiKey?: string;
}

export class PmsClient {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;

  constructor(options: PmsOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.headers = { 'content-type': 'application/json' };
    if (options.apiKey) this.headers['x-api-key'] = options.apiKey;
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: this.headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const payload = (await response.json().catch(() => null)) as { message?: string } | null;
    if (!response.ok) {
      const error = new Error(payload?.message ?? `PMS request failed: ${method} ${path} ${response.status}`);
      Object.assign(error, {
        statusCode: response.status,
        code: 'pms_error',
        detail: payload
      });
      throw error;
    }
    return payload as T;
  }

  hotel(hotelId: string) {
    return this.request<Record<string, unknown>>('GET', `/hotels/${hotelId}`);
  }

  ratePlans(hotelId: string) {
    return this.request<Array<Record<string, unknown>>>('GET', `/hotels/${hotelId}/rate-plans`);
  }

  rateCalendar(hotelId: string, from: string, to: string) {
    return this.request<Array<{ roomTypeId: string; date: string; priceCents: number }>>(
      'GET',
      `/hotels/${hotelId}/rate-calendar?from=${from}&to=${to}`
    );
  }

  availability(hotelId: string, from: string, to: string) {
    return this.request<Record<string, unknown>>('GET', `/hotels/${hotelId}/availability?from=${from}&to=${to}`);
  }

  restrictions(hotelId: string, from: string, to: string) {
    return this.request<
      Array<{
        id: string;
        roomTypeId: string | null;
        fromDate: string;
        toDate: string;
        minStay: number | null;
        closedToArrival: boolean;
        closedToDeparture: boolean;
      }>
    >('GET', `/hotels/${hotelId}/restrictions?from=${from}&to=${to}`);
  }

  createReservation(hotelId: string, body: Record<string, unknown>) {
    return this.request<Record<string, unknown>>('POST', `/hotels/${hotelId}/reservations`, body);
  }

  reservation(code: string) {
    return this.request<Record<string, unknown>>('GET', `/reservations/${code}`);
  }
}
