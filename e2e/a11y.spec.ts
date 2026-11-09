import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  answered,
  ask,
  asking,
  newSessionId,
  openConversation,
  openSidebar,
  script,
  seedConversations,
  withBackend,
} from './multi.ts';

/**
 * Automated accessibility checks on the states a chemist actually sits in.
 *
 * What this is and is not: axe catches the mechanical half — a control with no name, a landmark
 * nested wrong, a colour pair below ratio, an `aria-*` that points at nothing. It cannot tell you
 * whether the reading order makes sense or whether a live region says something useful, which is
 * why `scripts/check-contrast.mjs` and the announcer tests exist alongside it rather than being
 * replaced by it.
 *
 * Both themes, because the palette differs and half of what axe checks here is contrast.
 */

const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * Choose the theme before the page loads, rather than by driving the menu.
 *
 * Clicking the toggle leaves the pointer on its trigger, so its tooltip opens instantly and axe
 * measures the text mid-fade — a real 2.13:1 reading of a state that exists for 150ms. Setting
 * the stored choice is also what a returning reader's browser does, so it is the more
 * representative starting point anyway. `e2e/shell.spec.ts` covers the toggle itself.
 */
async function useTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key as string, value as string),
    ['chemclaw3.theme', theme],
  );
}

async function expectTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/**
 * `exclude` is a deliberate hole in the scan, and there is exactly one.
 *
 * Excluding a region is how a scan stops meaning anything, so the only selector ever passed here
 * is `[data-sketcher-canvas]` — a third-party WASM structure editor whose markup this repository
 * does not write and cannot fix. Scanning it would produce violations no commit here can close,
 * and a permanently red gate is one everybody learns to skip. What the exclusion costs is written
 * down in `ISSUES.md` rather than absorbed, and what it does not excuse is asserted directly: the
 * dialog around the canvas still gets scanned, and the text alternative it offers is checked.
 */
async function scan(page: Page, exclude?: string): Promise<void> {
  await settled(page);
  let builder = new AxeBuilder({ page }).withTags(RULES);
  if (exclude) builder = builder.exclude(exclude);
  const { violations } = await builder.analyze();
  // Name the rule and the node, or a red CI run tells you nothing about what to open.
  const detail = violations
    .map(
      (v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.map((n) => n.target).join('\n    ')}`,
    )
    .join('\n');
  expect(
    violations.map((v) => v.id),
    detail,
  ).toEqual([]);
}

/**
 * Wait for every finite transition and animation to finish before axe reads the page.
 *
 * axe computes colour contrast from what is painted. Scanned a frame after a disclosure opens, the
 * rows are still fading in, so it measures a blend of text and surface and reports "color-contrast"
 * on nearly every small node at once, on a different run each time: `trace expanded` failed 5 of 8
 * repeats on one machine and passed in CI. An infinite animation (a spinner) never finishes, so it
 * is not waited for.
 */
async function settled(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

/** Seed one conversation bound to a fixture session, as a returning reader's browser holds it. */
async function seedArtefactConversation(page: Page, id: string, sessionId: string): Promise<void> {
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key as string, value as string),
    [
      'chemclaw3.chat.v2.dev-user',
      JSON.stringify({
        version: 3,
        state: {
          conversations: {
            [id]: {
              id,
              sessionId,
              title: 'Amination',
              createdAt: 1700000000000,
              updatedAt: 1700000000000,
              messages: [],
              contextLost: false,
              sessionOrigin: 'local',
            },
          },
          order: [id],
          activeId: id,
          jobFeed: [],
          notifyOnJobComplete: false,
        },
      }),
    ],
  );
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      await useTheme(page, theme);
    });

    test('the empty conversation', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByPlaceholder(/Ask about a reaction/)).toBeVisible();
      await expectTheme(page, theme);
      await scan(page);
    });

    test('a transcript that scrolls is a named region a keyboard can reach', async ({ page }) => {
      await seedConversations(page, [
        {
          id: 'c-long',
          sessionId: newSessionId(),
          title: 'Long one',
          messages: Array.from({ length: 8 }, (_, i) => answered(`Question ${i}`)).flat(),
        },
      ]);
      await page.setViewportSize({ width: 900, height: 420 });
      await page.goto('/c/c-long');
      await expectTheme(page, theme);
      const transcript = page.getByRole('region', { name: 'Conversation transcript' });
      await expect(transcript).toBeVisible();
      await expect(transcript).toHaveAttribute('tabindex', '0');
      await scan(page);
    });

    test('a finished turn, with its trace expanded', async ({ page }) => {
      await page.goto('/');
      await page.getByPlaceholder(/Ask about a reaction/).fill('What is the pKa of acetic acid?');
      await page.getByRole('button', { name: 'Send', exact: true }).click();

      const answer = page.getByRole('article', { name: 'Assistant answer' }).last();
      await expect(answer).toContainText('4.76', { timeout: 15_000 });
      // The trace is a disclosure with tool rows and a plan inside — the densest markup here, and
      // the part most likely to grow an unlabelled control.
      await page.getByRole('button', { name: /The agent’s work/ }).click();
      await expect(page.getByText('screen_hazards').first()).toBeVisible();
      await scan(page);
    });

    test('the full result panel', async ({ page }) => {
      // Denser than anything else in the app: a modal panel holding a data table, which is where
      // an unlabelled column header or an unreachable scroll region would go unnoticed. The
      // scroll region is not hypothetical — a real tool result overflows it, and axe caught that
      // the block had no keyboard access the first time a realistic one was put through it.
      await page.goto('/');
      await page.getByPlaceholder(/Ask about a reaction/).fill('Screen this azide.');
      await page.getByRole('button', { name: 'Send', exact: true }).click();

      // Opened from the block in the answer, which is the path a chemist actually takes now —
      // the same sheet, reached without opening the trace and hunting for the row.
      await page.getByRole('button', { name: 'Open full result' }).first().click();
      await expect(page.getByRole('dialog', { name: /full result/ })).toBeVisible();
      await scan(page);
    });

    test('the full text of a result cut for the assistant', async ({ page }) => {
      // A modal holding a large keyboard-scrollable region of untrusted text, a copy control with
      // a status line, and a download — the controls a chemist reaches for on a cut result.
      await page.goto('/');
      await page.getByPlaceholder(/Ask about a reaction/).fill('Read the SDS for 2-MeTHF.');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
        '4.76',
        { timeout: 15_000 },
      );
      await page.getByRole('button', { name: /The agent’s work/ }).click();
      await page.getByRole('button', { name: 'Expand all' }).click();
      await page
        .getByRole('button', { name: 'Result was shortened for the assistant — open full result' })
        .click();
      await expect(
        page.getByRole('region', { name: 'Full text returned by read_document' }),
      ).toContainText('Safety data sheet');
      await scan(page);
    });

    test('the review queue, with a plan waiting', async ({ page }) => {
      // A list of decisions somebody has to take, each linking back into the conversation that
      // raised it. Reached by URL rather than through the sidebar, because the drawer is already
      // covered below. This used to open a proposal sheet — a modal over the list with a labelled
      // textarea and two destructive controls — which went with the PR gate; the page's remaining
      // sections are plainer, and this pass is what says so rather than assuming it.
      await page.goto('/review');
      await expect(
        page.getByRole('heading', { name: 'Plans waiting on you', level: 2 }),
      ).toBeVisible();
      await expect(page.getByText('Which solvent for the Suzuki step?')).toBeVisible();
      // Waited for before the scan for the reason the line above is waited for: the check-in
      // section renders three different things depending on how its claim went, and a scan that
      // ran while it still said "Reading…" would be reporting on markup no chemist reads.
      await expect(page.getByText('Measured yield for the 2-MeTHF arm')).toBeVisible();
      // And the digest card, which renders nothing at all until the shell's claim lands — so a
      // scan that did not wait for it would pass over markup it never saw, including the
      // `disputed` badge whose contrast is the one thing on that card axe can measure.
      await expect(page.getByText('Suzuki couplings in 2-MeTHF')).toBeVisible();
      await scan(page);
    });

    test('the skills screen, with both tiers listed', async ({ page }) => {
      // The condition the stored skills tiers hold their exemption under, so the one page whose
      // absence is a control disappearing. Waited for the second tier before scanning, for the
      // review queue's reason: a scan while it still says "Loading" reports on markup nobody reads.
      await page.goto('/skills');
      await expect(page.getByRole('heading', { name: 'house-workup', level: 3 })).toBeVisible();
      await scan(page);
    });

    test('the protocol document, and the editor over it', async ({ page }) => {
      // The densest page in the app: five scrolling tables, a plate grid whose row and column
      // headers are the only thing locating a well, and then a modal form of two dozen numeric
      // inputs over the top of it. Every one of those inputs is labelled by its own species or arm
      // rather than by "Temperature" repeated eleven times, which is a property axe checks and a
      // reader would otherwise learn by tabbing.
      await page.goto('/protocols/design-0123456789ab');
      await expect(page.getByRole('region', { name: /Plate map/ })).toBeVisible();
      await scan(page);

      await page.getByRole('button', { name: /Edit this protocol/ }).click();
      await expect(page.getByLabel(/Change note/)).toBeVisible();
      await scan(page);
    });

    test('a conversation shared with the reader, with its people panel open', async ({
      page,
      isMobile,
    }) => {
      // Chemclaw3 #483: the member's view — sender labels over each question, a plan card whose
      // disabled controls are described by why, and the roster sheet with Leave.
      await page.goto('/');
      await expect(page).toHaveURL(/\/c\/[0-9a-f-]+$/);
      if (isMobile) await page.getByRole('button', { name: 'Conversations' }).click();
      await page
        .getByRole('list', { name: 'Shared with me' })
        .getByRole('button', { name: /^Shared amination screen/ })
        .click();
      await expect(page.getByRole('button', { name: 'Approve plan' })).toBeDisabled();
      await expectTheme(page, theme);
      await scan(page);

      await page.getByRole('button', { name: 'People in this shared conversation' }).click();
      await expect(page.getByRole('button', { name: 'Leave this conversation' })).toBeVisible();
      await scan(page);
    });

    test('a conversation with its artefact pane open, and its index tab', async ({
      page,
      isMobile,
    }) => {
      // The tabbed right column: a resizable separator (a focusable widget, so axe holds it to its
      // value attributes), two tabs, a revision picker, a menu trigger, a warning strip, and a
      // sortable data table whose cells are buttons — or, below `lg`, the same body in a sheet.
      // Its own fixture session (`EXHIBIT_SESSIONS`), which only ever streams the artefact turn.
      const conversation = 'e2e-a11y-artefacts';
      await page.addInitScript(
        ([key, value]) => window.localStorage.setItem(key as string, value as string),
        [
          'chemclaw3.chat.v2.dev-user',
          JSON.stringify({
            version: 3,
            state: {
              conversations: {
                [conversation]: {
                  id: conversation,
                  sessionId: '5'.repeat(32),
                  title: 'Amination solvents',
                  createdAt: 1700000000000,
                  updatedAt: 1700000000000,
                  messages: [],
                  contextLost: false,
                  sessionOrigin: 'local',
                },
              },
              order: [conversation],
              activeId: conversation,
              jobFeed: [],
              notifyOnJobComplete: false,
            },
          }),
        ],
      );
      await page.goto(`/c/${conversation}`);
      await page.getByPlaceholder(/Ask about a reaction/).fill('Rank the solvents in a table.');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      const open = page.getByRole('button', { name: /^Open artefact / });
      await expect(open).toBeVisible();
      if (isMobile) await open.click();
      const pane = isMobile
        ? page.getByRole('dialog', { name: 'Artefacts' })
        : page.getByRole('complementary', { name: 'Artefacts' });
      await expect(pane.getByRole('columnheader', { name: 'Yield (%)' })).toBeVisible();
      await expectTheme(page, theme);
      await scan(page);

      await pane.getByRole('tab', { name: /^Index/ }).click();
      await expect(pane.getByRole('tabpanel')).toBeVisible();
      await scan(page);
    });

    test('a 3D structure in the artefact pane, with its atom table open', async ({
      page,
      isMobile,
    }) => {
      // The geometry viewer: an `application` frame that takes the arrow keys, an SVG drawing named
      // by its summary, three buttons, and a disclosure holding a scrollable table — in the column,
      // or in the sheet below `lg`. Its own read-only fixture session (`GEOMETRY_SESSION`).
      await seedArtefactConversation(page, 'e2e-a11y-geometry', '2'.repeat(32));
      await page.goto('/c/e2e-a11y-geometry');
      await page.getByRole('button', { name: isMobile ? 'Artefacts (2)' : 'Artefacts: 2' }).click();
      const pane = isMobile
        ? page.getByRole('dialog', { name: 'Artefacts' })
        : page.getByRole('complementary', { name: 'Artefacts' });
      await pane.getByRole('combobox', { name: 'Artefact' }).selectOption('xb-9e0000000000a001');
      await expect(pane.getByRole('img', { name: /^Water, GFN2-xTB/ })).toBeVisible();
      await pane.getByText('Atom table (3)').click();
      await expect(pane.getByRole('region', { name: /atoms and coordinates/ })).toBeVisible();
      await expectTheme(page, theme);
      await scan(page);
    });

    test('linked values and a sandboxed HTML artefact in the artefact pane', async ({
      page,
      isMobile,
    }) => {
      // Wave 3: provenance markers (buttons named by their tool and pointer, one of them for a
      // source that is gone, with the strip above), then the HTML view — whose frame must carry a
      // title, and whose content axe scans *inside* the cross-origin frame.
      await seedArtefactConversation(page, 'e2e-a11y-wave3', '1'.repeat(32));
      await page.goto('/c/e2e-a11y-wave3');
      await page.getByRole('button', { name: isMobile ? 'Artefacts (3)' : 'Artefacts: 3' }).click();
      const pane = isMobile
        ? page.getByRole('dialog', { name: 'Artefacts' })
        : page.getByRole('complementary', { name: 'Artefacts' });
      const picker = pane.getByRole('combobox', { name: 'Artefact' });

      await picker.selectOption('xb-3b0000000000b001');
      await expect(
        pane.getByRole('button', { name: 'From predict_yield, /0/yield' }),
      ).toBeVisible();
      await expect(
        pane.getByRole('note').filter({ hasText: 'source no longer available' }),
      ).toBeVisible();
      await scan(page);

      await pane.getByRole('button', { name: 'From predict_yield, /0/yield' }).click();
      await expect(page.getByRole('dialog', { name: 'Where this value came from' })).toBeVisible();
      await scan(page);
      await page.keyboard.press('Escape');

      await picker.selectOption('xb-3b0000000000b003');
      const frame = pane.locator('iframe[title="Sandbox probe — sandboxed HTML preview"]');
      await expect(frame).toBeVisible();
      // Scanned with scripts running, which is the default now: with them off the content frame
      // is `sandbox=""`, where no script runs — axe's included, so it could not look inside. The
      // markup is the same in both modes, and so are the two frames' titles; the always-visible
      // notice and its docs link are part of what is scanned.
      await expect(pane.getByRole('button', { name: 'Disable scripts' })).toBeVisible();
      await expect(pane.getByRole('link', { name: 'How the sandbox works' })).toBeVisible();
      await expect(
        page
          .frameLocator('iframe[title="Sandbox probe — sandboxed HTML preview"]')
          .frameLocator('iframe[title="Sandbox probe — sandboxed HTML preview — content"]')
          .getByRole('heading', { name: 'Sandbox probe' }),
      ).toBeVisible();
      await expectTheme(page, theme);
      await scan(page);
    });

    test('a report being drafted in the artefact pane', async ({ page, isMobile }) => {
      // The draft: a heading, one polite status, and a busy body of rendered Markdown. At `lg`
      // only, where the draft opens the column by itself (`e2e/exhibits.spec.ts` says why).
      test.skip(isMobile, 'the draft opens the column, which a phone does not have');
      await seedArtefactConversation(page, 'e2e-a11y-draft', '3'.repeat(32));
      await page.goto('/c/e2e-a11y-draft');
      await page.getByPlaceholder(/Ask about a reaction/).fill('Write up the amination.');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      const pane = page.getByRole('complementary', { name: 'Artefacts' });
      await expect(pane.getByRole('heading', { name: /^Drafting/ })).toBeVisible();
      await expect(pane).toContainText('The Buchwald–Hartwig amination');
      await expectTheme(page, theme);
      await scan(page);
    });

    test('the conversation that is not on this device', async ({ page }) => {
      // A new page, a new focus target, and the one state reached by a link rather than a click.
      await page.goto('/c/does-not-exist');
      await expect(page.getByText(/isn’t on this device/)).toBeVisible();
      await scan(page);
    });

    test('the structure sketcher, and the alternative it names', async ({ page }) => {
      // The one state in this app with an inaccessible core: a pointer-driven canvas inside a
      // modal. The honest position — argued in `ISSUES.md` and stated in the dialog itself — is
      // that drawing is one of three doors and the other two are text, so what is asserted here is
      // that a screen-reader user is *told* that on open rather than meeting an unlabelled canvas.
      //
      // Ketcher is a multi-megabyte lazily-imported chunk, so this deliberately does not wait for
      // the editor: every assertion below is about the dialog chrome, which renders immediately
      // and is identical whether the editor loads, is still loading, or failed.
      await page.goto('/');
      await page.getByRole('button', { name: 'Insert a structure' }).click();

      // The alternative, before the modal: labelled, and reachable by keyboard like any input.
      await expect(page.getByLabel('SMILES')).toBeVisible();

      // `exact`, because the answer-rendering preference toggle is called "Draw structures in
      // answers" and a substring match resolves to both.
      await page.getByRole('button', { name: 'Draw', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      // Radix wires this to `aria-describedby`, so it is what a screen reader reads out with the
      // dialog's name. `tests/structureInput.test.tsx` pins the wiring; this pins that it survives
      // into a real browser with the real editor mounting underneath it.
      await expect(dialog).toContainText(/Cancel to paste SMILES or drop a MOL or SDF file/);

      await scan(page, '[data-sketcher-canvas]');
    });

    test('the conversation drawer', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'the drawer only exists below lg');
      await page.goto('/');
      await page.getByRole('button', { name: 'Conversations' }).click();
      await expect(page.getByRole('button', { name: /^More/ })).toBeVisible();
      await scan(page);
    });

    test('the sidebar, with projects and every status', async ({ page, request, isMobile }) => {
      await withBackend(page, ['projects', 'rename']);
      // Unique: the fixture's project list is shared by every run of this file.
      const projectName = `Suzuki ${theme} ${Date.now().toString(36)}`;
      const created = await request.post('http://127.0.0.1:4322/projects', {
        headers: { 'x-fixture-backend': 'projects' },
        data: { name: projectName, color: 'teal' },
      });
      const project = (await created.json()) as { id: string };
      const sids = Array.from({ length: 4 }, () => newSessionId());
      // One answer running for the whole scan, so the spinner state is on screen.
      await script(request, { sessionId: sids[0] as string, turns: [{ durationMs: 60_000 }] });
      await seedConversations(page, [
        {
          id: 'c-running',
          sessionId: sids[0] as string,
          title: 'Running one',
          projectId: project.id,
        },
        {
          id: 'c-asks',
          sessionId: sids[1] as string,
          title: 'Asks a question',
          messages: answered('q', { trace: [asking()] }),
        },
        {
          id: 'c-new',
          sessionId: sids[2] as string,
          title: 'Has a new result',
          projectId: project.id,
          viewedAgoMs: 120_000,
          messages: answered('q'),
        },
        {
          id: 'c-cut',
          sessionId: sids[3] as string,
          title: 'Cut off by a reload',
          messages: answered('q', { status: 'aborted', interrupted: true }),
        },
      ]);
      await page.goto('/c/c-running');
      await ask(page, 'Run the long one');
      await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
      await openSidebar(page, isMobile);
      await expect(page.getByRole('list', { name: 'Needs you', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: new RegExp(projectName) })).toBeVisible();
      await expectTheme(page, theme);
      await scan(page);
    });

    test('the quick switcher, open with results', async ({ page }) => {
      const sids = [newSessionId(), newSessionId()];
      await seedConversations(page, [
        {
          id: 'c-asks',
          sessionId: sids[0] as string,
          title: 'Asks a question',
          messages: answered('q', { trace: [asking()] }),
        },
        {
          id: 'c-new',
          sessionId: sids[1] as string,
          title: 'Has a new result',
          viewedAgoMs: 120_000,
          messages: answered('q'),
        },
      ]);
      await page.goto('/c/c-asks');
      await page.getByRole('heading', { name: 'Chemclaw', level: 1 }).click();
      await page.keyboard.press('ControlOrMeta+k');
      const dialog = page.getByRole('dialog', { name: 'Switch conversation' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('option')).not.toHaveCount(0);
      await expectTheme(page, theme);
      await scan(page);
    });

    test('a toast for work that finished elsewhere', async ({ page, request, isMobile }) => {
      const sa = newSessionId();
      const sb = newSessionId();
      await script(request, {
        sessionId: sa,
        turns: [{ durationMs: 3_000, text: 'Alpha is ready' }],
      });
      await seedConversations(page, [
        { id: 'c-alpha', sessionId: sa, title: 'Alpha' },
        { id: 'c-beta', sessionId: sb, title: 'Beta' },
      ]);
      await page.goto('/c/c-alpha');
      await ask(page, 'Alpha question');
      await openConversation(page, isMobile, 'Beta');
      const region = page.getByRole('region', { name: 'Notifications' });
      await expect(region).toContainText('Answer ready', { timeout: 15_000 });
      await expectTheme(page, theme);
      await scan(page);
    });

    test('the top bar: the attention strip with a lane open, and the account menu', async ({
      page,
    }) => {
      const sids = [newSessionId(), newSessionId(), newSessionId()];
      await seedConversations(page, [
        {
          id: 'c-plain',
          sessionId: sids[0] as string,
          title: 'Plain one',
          messages: answered('q'),
        },
        {
          id: 'c-asks',
          sessionId: sids[1] as string,
          title: 'Asks a question',
          messages: answered('q', { trace: [asking()] }),
        },
        {
          id: 'c-new',
          sessionId: sids[2] as string,
          title: 'Has a new result',
          viewedAgoMs: 120_000,
          messages: answered('q'),
        },
      ]);
      await page.goto('/c/c-plain');
      await expectTheme(page, theme);
      const strip = page.getByRole('group', { name: 'What needs attention' });
      await expect(strip.getByRole('button', { name: '1 needs you' })).toBeVisible();
      // The bar as it sits, strip counts and all, then with each menu open over it: the menus are
      // not modal, so the page behind them is not `aria-hidden` while its buttons stay focusable.
      await scan(page);

      await strip.getByRole('button', { name: '1 needs you' }).click();
      await expect(page.getByRole('menuitem', { name: /^Asks a question/ })).toBeVisible();
      await scan(page);
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: /Account and build details/ }).click();
      await expect(page.getByRole('menuitem', { name: 'Notifications' })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: /Reset app/ })).toBeVisible();
      await scan(page);
    });

    test('the notification history and settings', async ({ page }) => {
      await page.goto('/');
      await expectTheme(page, theme);
      await page.getByRole('button', { name: /Account and build details/ }).click();
      await page.getByRole('menuitem', { name: 'Notifications' }).click();
      await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
      await scan(page);
    });

    test('the sidebar with its views open, and the switcher with a typed filter', async ({
      page,
      isMobile,
    }) => {
      const sa = newSessionId();
      await seedConversations(page, [
        { id: 'c-a', sessionId: sa, title: 'Ligand screen', messages: answered('q') },
      ]);
      await page.goto('/c/c-a');
      await openSidebar(page, isMobile);
      await page.getByRole('button', { name: /^More/ }).click();
      await expect(page.getByRole('button', { name: 'Review queue' })).toBeVisible();
      await expectTheme(page, theme);
      await scan(page);
      if (isMobile) await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Switch conversation' }).click();
      await page.getByRole('combobox').fill('lig');
      await expect(page.getByRole('option').first()).toContainText('Ligand screen');
      await scan(page);
    });

    test('the activity board', async ({ page }) => {
      const sids = [newSessionId(), newSessionId(), newSessionId()];
      await seedConversations(page, [
        {
          id: 'c-asks',
          sessionId: sids[0] as string,
          title: 'Asks a question',
          messages: answered('q', { trace: [asking()] }),
        },
        {
          id: 'c-new',
          sessionId: sids[1] as string,
          title: 'Has a new result',
          viewedAgoMs: 120_000,
          messages: answered('q'),
        },
        {
          id: 'c-bad',
          sessionId: sids[2] as string,
          title: 'Failed',
          viewedAgoMs: 120_000,
          messages: answered('q', {
            status: 'error',
            error: { kind: 'capacity', message: 'Shed.' },
          }),
        },
      ]);
      await page.goto('/activity');
      await expect(page.getByRole('heading', { name: 'Activity', level: 2 })).toBeVisible();
      await expect(page.getByRole('link', { name: /^Asks a question/ })).toBeVisible();
      await expectTheme(page, theme);
      await scan(page);
    });
  });
}
