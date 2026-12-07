/* Repro: expired admin session → click a menu → must land on Login, not an
   infinite spinner. Per page: fresh login, poison token, click, assert. */
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));

  const login = async () => {
    await page.evaluate(() => localStorage.removeItem('holai_token')).catch(() => {});
    await page.goto('http://localhost:8080/admin/');
    await page.fill('input:not([type="password"])', 'admin');
    await page.fill('input[type="password"]', 'admin');
    await page.click('form button:not([type="button"])');
    await page.waitForSelector('aside nav', { timeout: 10000 });
  };

  const labels = await (async () => {
    await login();
    const l = await page.$$eval('aside nav button', (btns) => btns.map((b) => b.textContent.trim()));
    return l.filter(Boolean);
  })();

  let failures = 0;
  for (const label of labels) {
    await login();
    await page.evaluate(() => localStorage.setItem('holai_token', 'expired.garbage.token'));
    await page.click(`aside nav button:has-text("${label.replace(/"/g, '\\"')}")`);
    await page.waitForTimeout(3000);
    const state = await page.evaluate(() => ({
      hash: window.location.hash,
      hasLogin: !!document.querySelector('input[type="password"]'),
      text: document.body.innerText.slice(0, 200).replace(/\n+/g, ' | '),
    }));
    const ok = state.hasLogin;
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} [${label}] hash=${state.hash} login=${state.hasLogin} :: ${state.text.slice(0, 110)}`);
  }
  if (errors.length) console.log('PAGE ERRORS:\n' + errors.slice(0, 5).join('\n'));
  console.log(failures ? `${failures} PAGES FAILED` : 'all pages redirect to login on expired session');
  await browser.close();
  process.exit(failures ? 1 : 0);
})();
