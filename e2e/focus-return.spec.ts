import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  answered,
  asking,
  newSessionId,
  openSidebar,
  seedConversations,
  withBackend,
} from './multi.ts';

/**
 * Every overlay hands focus back when it closes: to what opened it, or to the composer when it
 * navigated. Dropping it to <body> strands a keyboard or screen-reader user at the top of the page.
 */

const accountMenu = (page: Page): Locator =>
  page.getByRole('button', { name: /Account and build details/ });

interface Overlay {
  name: string;
  /** Opens it and returns what must hold focus once Escape has closed everything. */
  open: (page: Page, isMobile: boolean, project: string) => Promise<Locator>;
  /** Escape presses needed to close every layer. */
  escapes?: number;
  only?: 'desktop' | 'mobile';
}

const OVERLAYS: Overlay[] = [
  {
    name: 'quick switcher, from its button',
    open: async (page) => {
      const opener = page.getByRole('button', { name: 'Switch conversation' });
      await opener.click();
      await expect(page.getByRole('dialog')).toBeVisible();
      return opener;
    },
  },
  {
    name: 'quick switcher, from the composer',
    open: async (page) => {
      const composer = page.locator('#composer-input');
      await composer.focus();
      await page.keyboard.press('ControlOrMeta+k');
      await expect(page.getByRole('dialog')).toBeVisible();
      return composer;
    },
  },
  {
    name: 'attention list',
    open: async (page) => {
      const opener = page
        .getByRole('group', { name: 'What needs attention' })
        .getByRole('button', { name: /needs? you/ });
      await opener.click();
      await expect(page.getByRole('menu')).toBeVisible();
      return opener;
    },
  },
  {
    name: 'account menu',
    open: async (page) => {
      await accountMenu(page).click();
      await expect(page.getByRole('menu')).toBeVisible();
      return accountMenu(page);
    },
  },
  {
    name: 'notifications panel, opened from the account menu',
    escapes: 1,
    open: async (page) => {
      await accountMenu(page).click();
      await page.getByRole('menuitem', { name: 'Notifications' }).click();
      await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
      return accountMenu(page);
    },
  },
  {
    name: 'notifications panel, opened from the bell',
    open: async (page) => {
      const bell = page.getByRole('button', { name: /^Notifications/ });
      await bell.click();
      await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
      return bell;
    },
  },
  {
    name: 'reset confirmation, opened from the account menu',
    escapes: 2,
    open: async (page) => {
      await accountMenu(page).click();
      await page.getByRole('menuitem', { name: /Reset app/ }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      return accountMenu(page);
    },
  },
  {
    name: 'shortcut sheet',
    open: async (page) => {
      const before = page.getByRole('button', { name: 'Switch conversation' });
      await before.focus();
      await page.keyboard.press('Shift+?');
      await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
      return before;
    },
  },
  {
    name: 'conversation actions, then its move menu',
    escapes: 2,
    open: async (page, isMobile, project) => {
      await openSidebar(page, isMobile);
      // The groups replace the plain list once the project routes answer; opening a menu before
      // that swaps its row out from under it.
      await expect(
        page.getByRole('list', { name: project }).getByRole('button', { name: /^Alpha/ }),
      ).toBeVisible();
      const opener = page.getByRole('button', { name: 'Actions for Alpha' });
      await opener.click();
      await page.getByRole('menuitem', { name: /Move to project/ }).click();
      await expect(page.getByRole('menuitemradio').first()).toBeVisible();
      return opener;
    },
  },
  {
    name: 'conversation actions, then delete confirmation',
    escapes: 2,
    open: async (page, isMobile, project) => {
      await openSidebar(page, isMobile);
      // The groups replace the plain list once the project routes answer; opening a menu before
      // that swaps its row out from under it.
      await expect(
        page.getByRole('list', { name: project }).getByRole('button', { name: /^Alpha/ }),
      ).toBeVisible();
      const opener = page.getByRole('button', { name: 'Actions for Alpha' });
      await opener.click();
      await page.getByRole('menuitem', { name: /Delete conversation/ }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      return opener;
    },
  },
  {
    name: 'project actions',
    open: async (page, isMobile, project) => {
      await openSidebar(page, isMobile);
      const opener = page.getByRole('button', { name: `Actions for project ${project}` });
      await opener.click();
      await expect(page.getByRole('menu')).toBeVisible();
      return opener;
    },
  },
  {
    name: 'the new-project form',
    open: async (page, isMobile) => {
      await openSidebar(page, isMobile);
      const opener = page.getByRole('button', { name: 'New project' });
      await opener.click();
      await expect(page.getByRole('textbox', { name: 'Project name' })).toBeFocused();
      return opener;
    },
  },
  {
    name: 'a conversation rename field',
    open: async (page, isMobile, project) => {
      await openSidebar(page, isMobile);
      await expect(
        page.getByRole('list', { name: project }).getByRole('button', { name: /^Alpha/ }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Actions for Alpha' }).click();
      await page.getByRole('menuitem', { name: 'Rename' }).click();
      await expect(page.getByRole('textbox', { name: 'Conversation name' })).toBeFocused();
      // The field closes on Escape and hands focus to the row's actions.
      return page.getByRole('button', { name: 'Actions for Alpha' });
    },
  },
  {
    name: 'the conversation drawer',
    only: 'mobile',
    open: async (page) => {
      const opener = page.getByRole('button', { name: 'Conversations', exact: true });
      await opener.click();
      await expect(page.getByRole('dialog', { name: 'Conversations' })).toBeVisible();
      return opener;
    },
  },
];

for (const overlay of OVERLAYS) {
  test(`Escape returns focus: ${overlay.name}`, async ({ page, request, isMobile }) => {
    test.skip(overlay.only === 'desktop' && isMobile, 'a desktop-only overlay');
    test.skip(overlay.only === 'mobile' && !isMobile, 'a phone-only overlay');
    await withBackend(page, ['projects', 'rename']);
    const created = await request.post('http://127.0.0.1:4322/projects', {
      headers: { 'x-fixture-backend': 'projects' },
      data: { name: `Heck ${newSessionId().slice(0, 8)}`, color: 'rose' },
    });
    const project = (await created.json()) as { id: string; name: string };
    await seedConversations(page, [
      {
        id: 'c-alpha',
        sessionId: newSessionId(),
        title: 'Alpha',
        projectId: project.id,
        messages: answered('q'),
      },
      {
        id: 'c-ask',
        sessionId: newSessionId(),
        title: 'Beta',
        messages: answered('q', { trace: [asking()] }),
      },
    ]);
    await page.goto('/c/c-alpha');
    await expect(page.locator('#composer-input')).toBeVisible();

    const opener = await overlay.open(page, isMobile, project.name);
    for (let i = 0; i < (overlay.escapes ?? 1); i += 1) {
      // A layer finishes opening (and takes focus) before Escape means anything, and finishes
      // closing (and hands focus on) before the next one does.
      await expect
        .poll(() =>
          page.evaluate(
            (first) =>
              document.activeElement !== document.body &&
              (!first ||
                document.activeElement?.closest(
                  '[role="dialog"], [role="alertdialog"], input, [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
                ) != null),
            i === 0,
          ),
        )
        .toBe(true);
      const before = await page.evaluateHandle(() => document.activeElement);
      await page.keyboard.press('Escape');
      if (i < (overlay.escapes ?? 1) - 1) {
        // The layer that held focus is gone and focus has landed on the one beneath it; a frame
        // later its own handlers are attached.
        await expect
          .poll(() =>
            page.evaluate(
              (el) => !el?.isConnected && document.activeElement !== document.body,
              before,
            ),
          )
          .toBe(true);
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
      }
    }

    await expect(opener).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });
}
