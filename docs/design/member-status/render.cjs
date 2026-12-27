// Renders mockup.html and words.html to PNG next to them (Chrome via playwright-core).
const { chromium } = require("playwright-core");
const path = require("path");
(async () => {
  const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
  const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 1200, height: 800 } });
  for (const name of ["mockup", "words"]) {
    await page.goto("file://" + path.join(__dirname, `${name}.html`));
    await page.evaluate(() => document.fonts.ready);
    await page.locator("body").screenshot({ path: path.join(__dirname, `${name}.png`) });
  }
  await browser.close();
})();
