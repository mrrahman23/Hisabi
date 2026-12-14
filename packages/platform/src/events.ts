/** A versioned integration event. Topic format: `<module>.<entity>.<event>.v<N>`. */
export interface DomainEvent<T = unknown> {
  id: string;
  topic: string;
  tenantId: string;
  occurredAt: string;
  payload: T;
}

export type EventHandler = (event: DomainEvent) => Promise<void> | void;

/**
 * In-process event bus. Later this is swapped for NATS JetStream behind the
 * same interface; publishers and subscribers don't change.
 */
export interface EventBus {
  publish(event: DomainEvent): Promise<void>;
  subscribe(topic: string, handler: EventHandler): void;
}

export const EVENT_BUS = Symbol('EVENT_BUS');

export class InProcessEventBus implements EventBus {
  private readonly handlers = new Map<string, EventHandler[]>();

  subscribe(topic: string, handler: EventHandler): void {
    const list = this.handlers.get(topic) ?? [];
    list.push(handler);
    this.handlers.set(topic, list);
  }

  async publish(event: DomainEvent): Promise<void> {
    const list = [...(this.handlers.get(event.topic) ?? []), ...(this.handlers.get('*') ?? [])];
    for (const h of list) await h(event);
  }
}
