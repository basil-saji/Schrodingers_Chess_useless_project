import { afterEach, expect, it, vi } from 'vitest';
import { createVersionDelivery } from './versionDelivery';

afterEach(() => vi.useRealTimers());

it('retries dropped notices with no HTTP requests and stops on an opponent receipt', async () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const delivery = createVersionDelivery(send);
  delivery.publish(1);
  delivery.seen(0);
  await vi.advanceTimersByTimeAsync(750);
  expect(send.mock.calls).toEqual([[1], [1]]);
  delivery.publish(2);
  delivery.seen(2);
  await vi.advanceTimersByTimeAsync(60000);
  expect(send.mock.calls).toEqual([[1], [1], [2]]);
});
