import type { EventKey } from "@pasa/types";

interface Subscription {
  handle(payload: unknown): void | Promise<void>;
}

function route<T>(event: EventKey<T>): string {
  return `${event.type}@${event.schemaVersion}`;
}

export class EventBus {
  private readonly routes = new Map<string, Set<Subscription>>();

  subscribe<T>(event: EventKey<T>, handler: (payload: T) => void | Promise<void>): () => void {
    const id = route(event);
    let subscriptions = this.routes.get(id);
    if (!subscriptions) {
      subscriptions = new Set();
      this.routes.set(id, subscriptions);
    }
    const subscription: Subscription = { handle: (payload) => handler(payload as T) };
    subscriptions.add(subscription);

    return () => {
      if (subscriptions.delete(subscription) && subscriptions.size === 0) this.routes.delete(id);
    };
  }

  async emit<T>(event: EventKey<T>, payload: T): Promise<void> {
    const id = route(event);
    const subscriptions = this.routes.get(id);
    if (!subscriptions) return;
    const errors: unknown[] = [];
    for (const subscription of [...subscriptions]) {
      if (!subscriptions.has(subscription)) continue;
      try {
        await subscription.handle(payload);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, `Event handlers failed for "${id}"`);
  }
}
