/**
 * The tab's icon with a dot on it while something is waiting. The base icon is drawn to a canvas
 * and the dot added, so the badge follows whatever `favicon.svg` looks like; the result is a
 * `data:` URL (allowed by `img-src`). Any failure leaves the plain icon, and the title count
 * still says the same thing.
 */

const SIZE = 64;
let badged: string | null = null;
let base: { href: string; type: string } | null = null;
/** What the last call asked for, so a slow draw cannot put a dot back after it was cleared. */
let wanted = false;

function link(): HTMLLinkElement | null {
  return document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
}

function draw(href: string): Promise<string> {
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
      ctx.beginPath();
      ctx.arc(SIZE - 17, 17, 16, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(SIZE - 17, 17, 12, 0, Math.PI * 2);
      ctx.fillStyle = '#d6293e';
      ctx.fill();
      resolve(canvas.toDataURL('image/png'));
    };
    image.onerror = () => reject(new Error('icon did not load'));
    image.src = href;
  });
}

/** Show or remove the dot. Safe to call as often as the count changes. */
export async function setFaviconBadge(on: boolean): Promise<void> {
  wanted = on;
  const el = link();
  if (!el) return;
  base ??= { href: el.getAttribute('href') ?? '/favicon.svg', type: el.type };
  if (!on) {
    el.href = base.href;
    el.type = base.type;
    return;
  }
  try {
    badged ??= await draw(base.href);
    if (!wanted) return;
    el.href = badged;
    el.type = 'image/png';
  } catch {
    // The plain icon stays.
  }
}
