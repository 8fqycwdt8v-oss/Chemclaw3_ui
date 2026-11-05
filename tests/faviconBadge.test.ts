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
  fill: vi.fn(),
  fillStyle: '',
};

let icon: HTMLLinkElement;

beforeEach(() => {
  vi.resetModules();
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
    await setFaviconBadge(true);
    expect(icon.getAttribute('href')).toBe('data:image/png;base64,AAAA');
    expect(icon.type).toBe('image/png');
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    // A ring and a dot, so it reads on a dark tab strip.
    expect(ctx.arc).toHaveBeenCalledTimes(2);

    await setFaviconBadge(false);
    expect(icon.getAttribute('href')).toBe('/favicon.svg');
    expect(icon.type).toBe('image/svg+xml');
  });

  it('does not put the dot back after it was cleared while still drawing', async () => {
    const { setFaviconBadge } = await import('../src/lib/faviconBadge.ts');
    const drawing = setFaviconBadge(true);
    await setFaviconBadge(false);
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
    await setFaviconBadge(true);
    expect(icon.getAttribute('href')).toBe('/favicon.svg');
  });
});
