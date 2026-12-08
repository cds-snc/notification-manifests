import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const secret = (envName) => readFileSync(`/mnt/secrets-store/${env(envName)}`, 'utf8').trim();

const signozUrl = env('SIGNOZ_URL').replace(/\/$/, '');
const publicUrl = env('SIGNOZ_PUBLIC_URL').replace(/\/$/, '');
const dashboards = JSON.parse(env('REPORT_DASHBOARDS'));
const recipients = JSON.parse(env('REPORT_RECIPIENTS'));
const defaultRange = env('REPORT_DEFAULT_RELATIVE_TIME');
const timeZone = env('REPORT_TIME_ZONE');
const viewport = {
  width: Number(env('REPORT_VIEWPORT_WIDTH')),
  height: Number(env('REPORT_VIEWPORT_HEIGHT')),
};
const settleMs = Number(env('REPORT_SETTLE_SECONDS')) * 1000;
const notifyUrl = env('NOTIFY_API_URL').replace(/\/$/, '');
const templateId = env('NOTIFY_TEMPLATE_ID');

if (dashboards.length === 0) throw new Error('No dashboards configured');
if (recipients.length === 0) throw new Error('No recipients configured');

const tzParts = (epochMs) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(epochMs))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );

// Epoch ms of local midnight for a calendar date in the report time zone (DST-safe)
function zonedMidnight(year, month, day) {
  const wallClock = Date.UTC(year, month - 1, day);
  let epoch = wallClock;
  for (let i = 0; i < 2; i++) {
    const p = tzParts(epoch);
    epoch += wallClock - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  }
  return epoch;
}

// Previous Monday 00:00:00.000 to Sunday 23:59:59.999 in the report time zone
function previousWeekRange(now = Date.now()) {
  const today = tzParts(now);
  const daysSinceMonday = (new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay() + 6) % 7;
  const monday = (offsetDays) => {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day - daysSinceMonday + offsetDays));
    return zonedMidnight(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  };
  return { startTime: monday(-7), endTime: monday(0) - 1 };
}

async function login(page) {
  await page.goto(`${signozUrl}/login`, { waitUntil: 'networkidle' });
  await page.locator('input[type="email"], input[name="email"], #loginEmail').first().fill(secret('SECRET_SIGNOZ_EMAIL'));
  const password = page.locator('input[type="password"]').first();
  if (!(await password.isVisible())) {
    await page.getByRole('button', { name: /next/i }).click();
  }
  await password.fill(secret('SECRET_SIGNOZ_PASSWORD'));
  await page.keyboard.press('Enter');
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30000 });
}

// Crops to the bottom of the last panel; grows the viewport first if panels overflow it
async function screenshotContent(page) {
  const padding = 16;
  const measure = () =>
    page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('.react-grid-item')].map((el) => el.getBoundingClientRect().bottom)));

  let bottom = await measure();
  if (bottom === 0) return page.screenshot();

  if (bottom + padding > viewport.height) {
    await page.setViewportSize({ width: viewport.width, height: Math.ceil(bottom + padding) });
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(settleMs);
    bottom = await measure();
  }
  return page.screenshot({ clip: { x: 0, y: 0, width: viewport.width, height: Math.ceil(bottom + padding) } });
}

const browser = await chromium.launch({ args: ['--no-sandbox'] });
// Container locale is unset, which makes the SigNoz UI crash in Intl.NumberFormat.
// timezoneId makes chart axes use the report time zone instead of the container's UTC.
const context = await browser.newContext({ viewport, locale: 'en-US', timezoneId: timeZone, ignoreHTTPSErrors: process.env.SIGNOZ_IGNORE_TLS_ERRORS === 'true' });
const page = await context.newPage();
// Production dashboard queries can take longer than Playwright's default 30 seconds.
page.setDefaultNavigationTimeout(120000);
page.on('pageerror', (err) => console.error('[pageerror]', err.stack ?? err.message));
page.on('console', (msg) => msg.type() === 'error' && console.error('[console]', msg.text()));
page.on('response', (res) => res.status() >= 400 && console.error(`[http ${res.status()}]`, res.request().method(), res.url()));
const personalisation = {};
const links = [];
const failures = [];

try {
  await login(page);

  for (const [index, dashboard] of dashboards.entries()) {
    let query;
    let rangeLabel;
    if (dashboard.previousWeek) {
      const { startTime, endTime } = previousWeekRange();
      query = new URLSearchParams({ startTime: String(startTime), endTime: String(endTime) });
      const fmt = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone });
      rangeLabel = `${fmt(startTime)} to ${fmt(endTime)}`;
    } else {
      const range = dashboard.relativeTime ?? defaultRange;
      query = new URLSearchParams({ relativeTime: range });
      rangeLabel = `last ${range}`;
    }
    if (dashboard.variables) query.set('variables', JSON.stringify(dashboard.variables));
    try {
      await page.goto(`${signozUrl}/dashboard/${dashboard.id}?${query}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(settleMs);
      const png = await screenshotContent(page);
      personalisation[`dashboard_${index + 1}`] = {
        file: png.toString('base64'),
        filename: `${dashboard.title.replace(/[^\w.-]+/g, '_')}.png`,
        sending_method: 'inline',
        alt_text: `${dashboard.title} (${rangeLabel})`,
        max_width: 1000,
      };
      links.push(`- [${dashboard.title}](${publicUrl}/dashboard/${dashboard.id}?${query}) (${rangeLabel})`);
    } catch (err) {
      console.error(`Failed to capture ${dashboard.title}:`, err);
      failures.push(dashboard.title);
    }
  }
} finally {
  await browser.close();
}

if (failures.length > 0) {
  links.push(`- Failed to capture: ${failures.join(', ')}`);
}
// Optional ((report_links)) placeholder in the template
personalisation.report_links = links.join('\n');

if (Object.keys(personalisation).length > 1) {
  const apiKey = secret('SECRET_NOTIFY_API_KEY');
  for (const emailAddress of recipients) {
    const res = await fetch(`${notifyUrl}/v2/notifications/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `ApiKey-v1 ${apiKey}` },
      body: JSON.stringify({ email_address: emailAddress, template_id: templateId, personalisation }),
    });
    if (!res.ok) throw new Error(`Notify returned ${res.status} for ${emailAddress}: ${await res.text()}`);
  }
}

if (failures.length > 0) process.exit(1);
