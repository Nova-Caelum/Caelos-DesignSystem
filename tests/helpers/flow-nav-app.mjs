// The written phone bar in an app that decides what is current, as the real one does. Shared by the checks of the bar and of its button.
import assert from 'node:assert/strict';

import { bothBrowsers, draw } from './drawn-cards.mjs';
import { writeAll } from './written-cards.mjs';

const APP = `
  const record = [];
  const places = [
    ['chat', 'Chat', 'MessagesCircle'],
    ['taskGraph', 'Task graph', 'GraphPath'],
    ['files', 'Files', 'FolderOpen'],
    ['apps', 'Apps', 'PlayingCardsFan'],
  ];
  function App({ variant, size, ...first }) {
    const [host, setHost] = useState({ current: 'chat', ...first });
    window.record = record;
    window.update = (next) => flushSync(() => setHost((state) => ({ ...state, ...next })));
    const item = places.map(([id, label, glyph]) => ({
      control: {
        'aria-label': label,
        icon: id === 'apps' && host.appsIcon === 'gamepad' ? 'GamepadDirectional' : glyph,
        selected: id === host.current,
        disabled: host.disabled.includes(id),
        tone: host.textFieldFocused ? 'cloud' : 'rest',
        behavior: { onSelect: () => record.push(id) },
      },
    }));
    return <>
      <C.FlowNav variant={variant} size={size} item={item} behavior={host} />
      <input id="after" aria-label="Composer" />
    </>;
  }
`;

/** Gives inBar: runs `run` on the bar in both browsers, and refuses what the browser or React had to say. */
export function flowNavApp() {
  const { files } = writeAll('mobile');
  const browsers = bothBrowsers();
  return async function inBar(run, { variant = 'tonal', size = 'default', disabled = [], safeArea = 0 } = {}) {
    for (const browser of await browsers()) {
      // Safari passes by a button with Tab alone.
      const tab = browser.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
      const page = await draw(browser, files, 'mobile', `<App {...${JSON.stringify({ variant, size, disabled, safeArea })}} />`, {
        app: APP, size: [393, 659], css: 'body { margin: 0 }',
      });
      const nav = page.locator('[role=navigation]');
      const button = (name) => nav.getByRole('button', { name, exact: true });
      const update = (next) => page.evaluate((value) => window.update(value), next);
      const record = () => page.evaluate(() => window.record);
      try {
        await run({ page, nav, button, update, tab, record });
        assert.deepEqual(page.messages, []);
      } finally {
        await page.close();
      }
    }
  };
}
