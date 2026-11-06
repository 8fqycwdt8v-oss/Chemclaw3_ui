/**
 * The tab's icon with a dot on it while something is waiting. The base icon is drawn to a canvas
 * and the dot added, so the badge follows whatever `favicon.svg` looks like; the result is a
 * `data:` URL (allowed by `img-src`). The dot's colour and shape say what kind: amber diamond
 * for something waiting on the person, red circle for a failure, blue circle for news. It is small
 * (a quarter of the icon's radius, ringed) so the icon stays recognisable. Any failure leaves the
 * plain icon, and the title count still says the same thing.
 */

import type { IconBadge } from '../state/conversationStatus.ts';

const SIZE = 64;
/** A quarter of the icon's radius, so the mark never covers the logo. */
const DOT_R = SIZE / 8;
const RING_R = DOT_R + 2;
const CENTER = SIZE - RING_R;

const COLOUR: Record<IconBadge, string> = {
  failed: '#d6293e',
  needs: '#e08a00',
  new: '#1d5fd1',
};

const cache = new Map<IconBadge, string>();
let base: { href: string; type: string } | null = null;
/** What the last call asked for, so a slow draw cannot put a dot back after it was cleared. */
let wanted: IconBadge | null = null;

function link(): HTMLLinkElement | null {
  return document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
}

/** The mark: a diamond for "waiting on you", a circle for the rest. */
function mark(ctx: CanvasRenderingContext2D, radius: number, kind: IconBadge): void {
  ctx.beginPath();
  if (kind === 'needs') {
    ctx.moveTo(CENTER, CENTER - radius * 1.3);
    ctx.lineTo(CENTER + radius * 1.3, CENTER);
    ctx.lineTo(CENTER, CENTER + radius * 1.3);
    ctx.lineTo(CENTER - radius * 1.3, CENTER);
    ctx.closePath();
  } else {
    ctx.arc(CENTER, CENTER, radius, 0, Math.PI * 2);
  }
}

function draw(href: string, kind: IconBadge): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = SIZE;
      canvas.height = SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('no canvas'));
        return;
      }
      ctx.drawImage(image, 0, 0, SIZE, SIZE);
      // A ring in the page colour first, so the dot stays a dot on a dark tab strip.
      mark(ctx, RING_R, kind);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      mark(ctx, DOT_R, kind);
      ctx.fillStyle = COLOUR[kind];
      ctx.fill();
      resolve(canvas.toDataURL('image/png'));
    };
    image.onerror = () => reject(new Error('icon did not load'));
    image.src = href;
  });
}

/** Show a kind of dot, or `null` to remove it. Safe to call as often as the state changes. */
export async function setFaviconBadge(kind: IconBadge | null): Promise<void> {
  wanted = kind;
  const el = link();
  if (!el) return;
  base ??= { href: el.getAttribute('href') ?? '/favicon.svg', type: el.type };
  if (!kind) {
    el.href = base.href;
    el.type = base.type;
    return;
  }
  try {
    let url = cache.get(kind);
    if (!url) {
      url = await draw(base.href, kind);
      cache.set(kind, url);
    }
    if (wanted !== kind) return;
    el.href = url;
    el.type = 'image/png';
  } catch {
    // The plain icon stays.
  }
}
