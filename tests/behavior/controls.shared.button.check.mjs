// The sentences in the `behavior` of the Button card, one test for each, named after its key.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bothBrowsers, draw } from '../helpers/drawn-cards.mjs';
import { writeAll } from '../helpers/written-cards.mjs';

const browsers = bothBrowsers();

// "The app shows the words in a tooltip, and a screen reader still says them."
// The tooltip belongs to the app: the Button draws none, so nothing here looks for one.
test('isLabelHidden', async () => {
  const [chromium, webkit] = await browsers();
  for (const browser of [chromium, webkit]) {
    for (const platform of ['desktop', 'mobile']) {
      const page = await draw(browser, writeAll(platform).files, platform,
        '<C.Button id="shown" label="Rename" icon="Pencil" /><C.Button id="hidden" label="Rename" icon="Pencil" isLabelHidden />');
      assert.deepEqual(page.messages, [], platform);
      // innerText holds only the words that are drawn.
      const drawn = (id) => page.$eval(id, (button) => button.innerText.trim());
      assert.equal(await drawn('#shown'), 'Rename');
      assert.equal(await drawn('#hidden'), '');
      assert.ok(await page.locator('#hidden svg').isVisible(), 'the icon stays');
      assert.equal(await page.getByRole('button', { name: 'Rename', exact: true }).count(), 2, platform);
      if (browser === chromium) {
        // What Chromium itself hands to a screen reader.
        const session = await page.context().newCDPSession(page);
        const { nodes } = await session.send('Accessibility.getFullAXTree');
        const said = nodes.filter(({ role }) => role?.value === 'button').map(({ name }) => name.value);
        assert.deepEqual(said, ['Rename', 'Rename'], platform);
      }
      await page.close();
    }
  }
});
