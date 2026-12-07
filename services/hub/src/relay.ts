import type { PmsClient } from '@sistema/service-kit';

export const EVENT_EXCHANGE = 'sistema.events';

export interface RelayState {
  lastEventId: number;
  published: number;
}

export async function startEventRelay(
  pms: PmsClient,
  options: { amqpUrl?: string; intervalMs?: number; log?: (msg: string) => void },
  state: RelayState = { lastEventId: 0, published: 0 }
): Promise<RelayState | null> {
  const log = options.log ?? ((msg: string) => console.log(`[relay] ${msg}`));
  if (!options.amqpUrl) return null;
  let amqp: typeof import('amqplib');
  try {
    amqp = await import('amqplib');
  } catch {
    log('amqplib not installed; event relay disabled');
    return null;
  }
  const connection = await amqp.connect(options.amqpUrl);
  const channel = await connection.createChannel();
  await channel.assertExchange(EVENT_EXCHANGE, 'topic', { durable: true });

  const intervalMs = options.intervalMs ?? 3000;
  const tick = async (): Promise<void> => {
    try {
      const events = await pms.events(state.lastEventId);
      for (const event of events) {
        channel.publish(EVENT_EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
          persistent: true,
          contentType: 'application/json'
        });
        state.published += 1;
        if (typeof event.id === 'number' && event.id > state.lastEventId) state.lastEventId = event.id;
      }
    } catch (err) {
      log(`relay poll failed: ${(err as Error).message}`);
    }
  };
  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  timer.unref();
  log(`event relay started: exchange ${EVENT_EXCHANGE} every ${intervalMs}ms`);
  return state;
}
