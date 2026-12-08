import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

test('report sends dashboard screenshots inline with alt text and keeps report links', async () => {
  const png = Buffer.from('dashboard screenshot');
  const requests = [];
  const page = {
    goto: async () => {},
    locator: () => ({ first: () => ({ fill: async () => {}, isVisible: async () => true }) }),
    keyboard: { press: async () => {} },
    waitForURL: async () => {},
    waitForTimeout: async () => {},
    evaluate: async () => 0,
    screenshot: async () => png,
    setDefaultNavigationTimeout: () => {},
    on: () => {},
  };
  let closed = false;
  const browser = {
    newContext: async () => ({ newPage: async () => page }),
    close: async () => { closed = true; },
  };
  const modules = {
    'node:fs': { readFileSync: () => 'test-secret' },
    playwright: { chromium: { launch: async () => browser } },
  };
  const context = createContext({
    process: { env: {
      SIGNOZ_URL: 'http://signoz',
      SIGNOZ_PUBLIC_URL: 'https://signoz.example.com',
      REPORT_DASHBOARDS: JSON.stringify([
        { id: 'weekly', title: 'Weekly Activity', previousWeek: true },
        { id: 'daily', title: 'Daily Activity', relativeTime: '24h' },
      ]),
      REPORT_RECIPIENTS: '["first@example.com","second@example.com"]',
      REPORT_DEFAULT_RELATIVE_TIME: '24h',
      REPORT_TIME_ZONE: 'America/Toronto',
      REPORT_VIEWPORT_WIDTH: '1920',
      REPORT_VIEWPORT_HEIGHT: '2400',
      REPORT_SETTLE_SECONDS: '0',
      NOTIFY_API_URL: 'https://notify.example.com',
      NOTIFY_TEMPLATE_ID: 'template-id',
      SECRET_SIGNOZ_EMAIL: 'email',
      SECRET_SIGNOZ_PASSWORD: 'password',
      SECRET_NOTIFY_API_KEY: 'api-key',
    } },
    URLSearchParams,
    console,
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return { ok: true };
    },
  });
  const report = new SourceTextModule(
    readFileSync(new URL('../helmfile/charts/signoz-report/scripts/report.mjs', import.meta.url), 'utf8'),
    { context },
  );
  await report.link((specifier) => {
    const mock = modules[specifier];
    return new SyntheticModule(Object.keys(mock), function () {
      for (const [name, value] of Object.entries(mock)) this.setExport(name, value);
    }, { context });
  });
  await report.evaluate();
  assert.equal(closed, true);
  assert.equal(requests.length, 2);
  for (const [index, { url, body }] of requests.entries()) {
    assert.equal(url, 'https://notify.example.com/v2/notifications/email');
    assert.equal(body.email_address, ['first@example.com', 'second@example.com'][index]);
    assert.equal(body.template_id, 'template-id');
    for (const [key, title] of [['dashboard_1', 'Weekly Activity'], ['dashboard_2', 'Daily Activity']]) {
      assert.equal(body.personalisation[key].file, png.toString('base64'));
      assert.equal(body.personalisation[key].filename, `${title.replaceAll(' ', '_')}.png`);
      assert.equal(body.personalisation[key].sending_method, 'inline');
      assert.equal(body.personalisation[key].max_width, 1000);
    }
    assert.match(body.personalisation.dashboard_1.alt_text, /^Weekly Activity \(\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\)$/);
    assert.equal(body.personalisation.dashboard_2.alt_text, 'Daily Activity (last 24h)');
    assert.match(body.personalisation.report_links, /https:\/\/signoz\.example\.com\/dashboard\/weekly\?startTime=/);
    assert.match(body.personalisation.report_links, /https:\/\/signoz\.example\.com\/dashboard\/daily\?relativeTime=24h/);
  }
});
