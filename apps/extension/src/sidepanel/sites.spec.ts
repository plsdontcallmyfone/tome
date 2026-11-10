import { blockedReason } from './sites';

describe('blockedReason', () => {
  it('allows ordinary web pages', () => {
    expect(blockedReason('https://example.com/a?b=1')).toBeNull();
    expect(blockedReason('http://127.0.0.1:12224/')).toBeNull();
  });

  it('refuses when there is no page or no real address', () => {
    expect(blockedReason(undefined)).toBe('no page is open');
    expect(blockedReason('not a url')).toBe('this is not a web page');
  });

  it('refuses browser, file and extension pages', () => {
    for (const u of ['chrome://extensions', 'file:///etc/hosts', 'chrome-extension://abc/x.html'])
      expect(blockedReason(u)).toMatch(/only works on web pages/);
  });

  it('refuses the Chrome Web Store', () => {
    expect(blockedReason('https://chromewebstore.google.com/detail/x')).toMatch(/Web Store/);
    expect(blockedReason('https://chrome.google.com/webstore/detail/x')).toMatch(/Web Store/);
    expect(blockedReason('https://chrome.google.com/other')).toBeNull();
  });
});
