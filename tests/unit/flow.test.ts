import { describe, expect, it } from 'vitest';
import { decide, newFlow, type DecideInput } from '../../src/core/flow';
import type { Capabilities, FlowState, PageSnapshot, Product } from '../../src/types';

const FULL: Capabilities = { autoMonitor: true, autoCart: true, autoCheckout: true };
const NONE: Capabilities = { autoMonitor: false, autoCart: false, autoCheckout: false };

const product: Product = { id: 'p', name: '限定', url: 'https://x.test/products/a', quantity: 1, maxPrice: 5000, enabled: true };

function input(over: {
  snap?: Partial<PageSnapshot>;
  flow?: Partial<FlowState>;
  product?: Partial<Product>;
  caps?: Capabilities;
  now?: number;
}): DecideInput {
  return {
    snapshot: { kind: 'product', productKey: 'a', stock: 'in', price: 3300, ...over.snap },
    flow: { ...newFlow('r1'), ...over.flow },
    product: { ...product, ...over.product },
    caps: over.caps ?? FULL,
    productKey: 'a',
    now: over.now ?? 10_000,
    flowTimeoutMs: 60_000,
    queueTimeoutMs: 1_800_000,
  };
}

describe('decide: product page', () => {
  it('waits while out of stock', () => {
    expect(decide(input({ snap: { stock: 'out' } }))).toMatchObject({ type: 'wait', status: 'out_of_stock' });
  });
  it('confirms on first in-stock sighting, then adds to cart', () => {
    expect(decide(input({}))).toEqual({ type: 'confirm' });
    expect(decide(input({ flow: { step: 'confirmed', detectedAt: 1 } }))).toEqual({ type: 'addToCart' });
  });
  it('never adds to cart twice (cartAttempted)', () => {
    const a = decide(input({ flow: { step: 'confirmed', detectedAt: 1, cartAttempted: true } }));
    expect(a).toMatchObject({ type: 'wait', reason: 'cart_pending' });
  });
  it('goes to the cart page (not straight to checkout) once the cart reflects the item', () => {
    const a = decide(input({ snap: { cartQuantity: 1 }, flow: { step: 'confirmed', detectedAt: 1, cartAttempted: true } }));
    expect(a).toEqual({ type: 'gotoCart' });
  });
  it('stops when price exceeds the cap', () => {
    expect(decide(input({ snap: { price: 5001 } }))).toMatchObject({ type: 'stop', code: 'price_exceeded' });
  });
  it('allows price equal to the cap', () => {
    expect(decide(input({ snap: { price: 5000 } }))).toEqual({ type: 'confirm' });
  });
  it('needs check when a cap is set but price cannot be read', () => {
    const snap = { kind: 'product', productKey: 'a', stock: 'in' } as PageSnapshot;
    expect(decide({ ...input({}), snapshot: snap })).toMatchObject({ type: 'wait', status: 'needs_check' });
  });
  it('stops when desired quantity exceeds the per-order limit', () => {
    expect(decide(input({ snap: { maxPerOrder: 1 }, product: { quantity: 2 } }))).toMatchObject({ type: 'stop', code: 'quantity_limit' });
  });
  it('flags unreadable stock as needs_check (structure changed)', () => {
    expect(decide(input({ snap: { stock: 'unknown' } }))).toMatchObject({ type: 'wait', status: 'needs_check' });
  });
  it('stops when the sale has ended', () => {
    expect(decide(input({ snap: { stock: 'ended' } }))).toMatchObject({ type: 'stop', code: 'sale_ended' });
  });
  it('ignores other products while merely watching', () => {
    expect(decide(input({ snap: { productKey: 'other' } }))).toMatchObject({ type: 'wait', reason: 'not_target_page' });
  });
  it('stops on a different product once a purchase is in progress', () => {
    const a = decide(input({ snap: { productKey: 'other' }, flow: { step: 'confirmed', detectedAt: 1 } }));
    expect(a).toMatchObject({ type: 'stop', code: 'product_mismatch' });
  });
  it('stops if stock disappears after the cart click', () => {
    const a = decide(input({ snap: { stock: 'out' }, flow: { step: 'confirmed', detectedAt: 1, cartAttempted: true } }));
    expect(a).toMatchObject({ type: 'stop', code: 'unexpected_page' });
  });
  it('does nothing when the product is disabled', () => {
    expect(decide(input({ product: { enabled: false } }))).toMatchObject({ type: 'wait', reason: 'product_disabled' });
  });
  it('does nothing after the flow finished or stopped', () => {
    expect(decide(input({ flow: { step: 'stopped' } }))).toMatchObject({ type: 'wait' });
    expect(decide(input({ flow: { step: 'done' } }))).toMatchObject({ type: 'wait' });
  });
});

describe('decide: capabilities (site permission)', () => {
  it('only notifies when automation is not permitted', () => {
    expect(decide(input({ caps: NONE }))).toMatchObject({ type: 'notifyManual' });
  });
  it('notifies even when the price cannot be read (the user buys manually)', () => {
    const snap = { kind: 'product', productKey: 'a', stock: 'in' } as PageSnapshot;
    expect(decide({ ...input({ caps: NONE }), snapshot: snap })).toMatchObject({ type: 'notifyManual' });
  });
  it('never returns addToCart / gotoCart / gotoCheckout when disabled', () => {
    for (const flow of [{}, { step: 'confirmed' as const }, { step: 'confirmed' as const, cartAttempted: true }]) {
      const a = decide(input({ caps: NONE, flow, snap: { cartQuantity: 1 } }));
      expect(['addToCart', 'gotoCart', 'gotoCheckout']).not.toContain(a.type);
    }
  });
  it('adds to cart but hands off before checkout when autoCheckout is off', () => {
    const caps = { ...FULL, autoCheckout: false };
    expect(decide(input({ caps, flow: { step: 'confirmed', detectedAt: 1 } }))).toEqual({ type: 'addToCart' });
    const a = decide(input({ caps, snap: { kind: 'cart', cartQuantity: 1 }, flow: { step: 'carted', detectedAt: 1, cartAttempted: true } }));
    expect(a).toMatchObject({ type: 'notifyManual' });
  });
});

describe('decide: safety stops on any page', () => {
  const inFlow = { step: 'confirmed' as const, detectedAt: 1, cartAttempted: true };
  it.each([
    ['login', 'auth_required'],
    ['blocked', 'access_restricted'],
    ['error', 'server_error'],
  ] as const)('stops on %s', (kind, code) => {
    expect(decide(input({ snap: { kind }, flow: inFlow }))).toMatchObject({ type: 'stop', code });
    expect(decide(input({ snap: { kind } }))).toMatchObject({ type: 'stop', code });
  });
  it('stops when an unknown page appears mid-flow', () => {
    expect(decide(input({ snap: { kind: 'unknown' }, flow: inFlow }))).toMatchObject({ type: 'stop', code: 'unexpected_page' });
  });
  it('does nothing on unrelated pages while watching', () => {
    expect(decide(input({ snap: { kind: 'unknown' } }))).toMatchObject({ type: 'wait' });
  });
  it('times out after the flow limit', () => {
    const a = decide(input({ flow: { ...inFlow, detectedAt: 1_000 }, snap: { cartQuantity: 1 }, now: 62_000 }));
    expect(a).toMatchObject({ type: 'stop', code: 'timeout' });
  });
});

describe('decide: cart / checkout / queue / payment', () => {
  const carted = { step: 'carted' as const, detectedAt: 1, cartAttempted: true };
  it('proceeds to checkout from a clean cart', () => {
    expect(decide(input({ snap: { kind: 'cart', cartQuantity: 1 }, flow: carted }))).toEqual({ type: 'gotoCheckout' });
  });
  it('waits for an empty cart to update', () => {
    expect(decide(input({ snap: { kind: 'cart', cartQuantity: 0 }, flow: carted }))).toMatchObject({ type: 'wait' });
  });
  it('stops if another item is in the cart', () => {
    expect(decide(input({ snap: { kind: 'cart', cartQuantity: 1, cartHasOther: true }, flow: carted }))).toMatchObject({ type: 'stop', code: 'product_mismatch' });
  });
  it('stops if the cart holds more than desired', () => {
    expect(decide(input({ snap: { kind: 'cart', cartQuantity: 2 }, flow: carted }))).toMatchObject({ type: 'stop', code: 'quantity_limit' });
  });
  it('stops on cart/checkout/payment pages the flow never started', () => {
    for (const kind of ['cart', 'checkout', 'payment'] as const)
      expect(decide(input({ snap: { kind } }))).toMatchObject({ type: 'stop', code: 'unexpected_page' });
  });
  it('stops if the checkout total exceeds cap × quantity', () => {
    const a = decide(input({ snap: { kind: 'checkout', total: 5001 }, flow: { ...carted, step: 'checkout' } }));
    expect(a).toMatchObject({ type: 'stop', code: 'price_exceeded' });
  });
  it('just waits on checkout (never fills forms)', () => {
    expect(decide(input({ snap: { kind: 'checkout', total: 3300 }, flow: { ...carted, step: 'checkout' } }))).toMatchObject({ type: 'wait', reason: 'checkout_reached' });
  });
  it('waits in the queue and does not time out early', () => {
    const flow = { ...carted, step: 'queued' as const, timestamps: { T4: 1_000 } };
    expect(decide(input({ snap: { kind: 'queue' }, flow, now: 600_000 }))).toMatchObject({ type: 'wait', reason: 'queue' });
  });
  it('times out in the queue after the queue limit', () => {
    const flow = { ...carted, step: 'queued' as const, timestamps: { T4: 1_000 } };
    expect(decide(input({ snap: { kind: 'queue' }, flow, now: 1_900_000 }))).toMatchObject({ type: 'stop', code: 'timeout' });
  });
  it('hands off at the payment page (user pays)', () => {
    expect(decide(input({ snap: { kind: 'payment' }, flow: { ...carted, step: 'checkout' } }))).toEqual({ type: 'handoff' });
  });
});
