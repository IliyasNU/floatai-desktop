import { beforeEach, describe, expect, it, vi } from 'vitest';
import { autoStartOpenTabs, autoStartTab } from '../../src/background/injection';
import { saveSettings } from '../../src/background/settingsStore';
import { installFakeChrome } from './fakeChrome';

describe('automatic launch', () => {
  const executeScript = vi.fn();
  const contains = vi.fn();
  const get = vi.fn();
  const query = vi.fn();
  beforeEach(async () => {
    installFakeChrome();
    executeScript.mockReset().mockResolvedValue([{ documentId: 'doc', result: { html: true, handled: true } }]);
    contains.mockReset().mockResolvedValue(true);
    get.mockReset().mockResolvedValue({ id: 1, url: 'https://moodle.example/quiz' });
    query.mockReset().mockResolvedValue([{ id: 1 }, { id: 2 }]);
    Object.assign(chrome, { scripting: { executeScript }, permissions: { contains }, tabs: { get, query } });
    await saveSettings({ autoStart: true, answerTrigger: 'click' });
  });

  it('starts silently on accessible HTTPS tabs without remembering an activeTab grant', async () => {
    await autoStartOpenTabs();
    expect(executeScript).toHaveBeenCalledTimes(2);
    expect(executeScript.mock.calls[0]?.[0].args).toEqual(['auto']);
    expect(contains).toHaveBeenCalledWith({ origins: ['https://moodle.example/*'] });
  });

  it('does nothing when disabled, in selection mode, or access is withheld', async () => {
    await saveSettings({ autoStart: false });
    await autoStartTab(1);
    await saveSettings({ autoStart: true, answerTrigger: 'selection' });
    await autoStartTab(1);
    await saveSettings({ answerTrigger: 'click' });
    contains.mockResolvedValue(false);
    await autoStartTab(1);
    expect(executeScript).not.toHaveBeenCalled();
  });

  it.each(['https://sub.excluded.example/quiz', 'chrome://extensions', 'http://moodle.example/quiz', 'https://chromewebstore.google.com/detail/foo'])('skips %s', async (url) => {
    await saveSettings({ exclusions: ['excluded.example'] });
    get.mockResolvedValue({ id: 1, url });
    await autoStartTab(1);
    expect(executeScript).not.toHaveBeenCalled();
  });

  it('tolerates closed tabs and a denied script injection', async () => {
    get.mockRejectedValueOnce(new Error('closed'));
    await autoStartTab(1);
    executeScript.mockRejectedValue(new Error('blocked'));
    await expect(autoStartTab(1)).resolves.toBeUndefined();
  });
});
