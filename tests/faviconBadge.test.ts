/**
 * The dot on the tab icon: drawn over the base icon, taken off again, and never left in a state the
 * last call did not ask for.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => this.onload?.());
  }
}

const ctx = {
  drawImage: vi.fn(),
  beginPath: vi.fn(),
  arc: vi.fn(),
  moveTo: vi.fn(),
  lineTo: vi.fn(),
  closePath: vi.fn(),
  fill: vi.fn(),
  fillStyle: '' as string,
};
const fills: string[] = [];

let icon: HTMLLinkElement;

beforeEach(() => {
  vi.resetModules();
  fills.length = 0;
  vi.clearAllMocks();
  Object.defineProperty(ctx, 'fillStyle', {
    configurable: true,
    get: () => '',
    set: (value: string) => void fills.push(value),
  });
  document.head.innerHTML = '<link rel="icon" href="/favicon.svg" type="image/svg+xml">';
  icon = document.querySelector('link[rel~="icon"]') as HTMLLinkElement;
  (globalThis as Record<string, unknown>).Image = FakeImage;
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    if (tag !== 'canvas') return create(tag);
    return {
      width: 0,
      height: 0,
      getContext: () => ctx,
      toDataURL: () => 'data:image/png;base64,AAAA',
    };
  }) as typeof document.createElement);
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as Record<string, unknown>).Image;
});

describe('the favicon badge', () => {
  it('draws a dot over the icon, then restores the plain one', async () => {
    const { setFaviconBadge } = await import('../src/lib/faviconBadge.ts');
    await setFaviconBadge('new');
    expect(icon.getAttribute('href')).toBe('data:image/png;base64,AAAA');
    expect(icon.type).toBe('image/png');
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    // A ring and a dot, so it reads on a dark tab strip.
    expect(ctx.arc).toHaveBeenCalledTimes(2);

    await setFaviconBadge(null);
    expect(icon.getAttribute('href')).toBe('/favicon.svg');
    expect(icon.type).toBe('image/svg+xml');
  });

  it('does not put the dot back after it was cleared while still drawing', async () => {
    const { setFaviconBadge } = await import('../src/lib/faviconBadge.ts');
    const drawing = setFaviconBadge('new');
    await setFaviconBadge(null);
    await drawing;
    expect(icon.getAttribute('href')).toBe('/favicon.svg');
  });

  it('leaves the plain icon when the image will not load', async () => {
    (globalThis as Record<string, unknown>).Image = class {
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    };
    const { setFaviconBadge } = await import('../src/lib/faviconBadge.ts');
    await setFaviconBadge('new');
    expect(icon.getAttribute('href')).toBe('/favicon.svg');
  });

  it('says what kind of thing is waiting by colour and shape, and stays small', async () => {
    const { setFaviconBadge } = await import('../src/lib/faviconBadge.ts');
    await setFaviconBadge('failed');
    await setFaviconBadge('needs');
    await setFaviconBadge('new');
    // Ring then dot, per kind: red, amber and blue are three different colours.
    expect(fills.filter((c) => c !== '#ffffff')).toEqual(['#d6293e', '#e08a00', '#1d5fd1']);
    // Amber is a diamond (a path), the others circles: shape does not rest on colour alone.
    expect(ctx.moveTo).toHaveBeenCalled();
    // The dot's radius is at most a quarter of the icon's (32).
    const radii = ctx.arc.mock.calls.map((call) => call[2] as number);
    expect(Math.max(...radii)).toBeLessThanOrEqual(10);
    expect(Math.min(...radii)).toBeLessThanOrEqual(8);
  });
});
