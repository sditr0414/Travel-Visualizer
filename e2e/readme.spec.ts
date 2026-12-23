import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const label = '웹에서 바로 시작하기';
const app = 'https://sditr0414.github.io/Travel-Visualizer/';
const svg = readFileSync('docs/start.svg', 'utf8');
const readme = readFileSync('README.md', 'utf8');

test('README play icon and Korean label have visible space between them', async ({ page }) => {
  const link = readme.match(/<a href="[^"]+"><img src="docs\/start\.svg"[^>]*><\/a>/)?.[0];
  expect(link).toBeTruthy();
  await page.setContent(link!.replace('docs/start.svg', 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')));
  await expect(page.getByRole('link', { name: label })).toHaveAttribute('href', app);
  const gaps = await page.locator('img').evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const icon: number[] = [], letters: number[] = [];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 200) (data[i + 1] < 180 ? icon : letters).push((i / 4) % canvas.width);
    }
    return [Math.min(...icon), Math.min(...letters) - Math.max(...icon) - 1, canvas.width - Math.max(...letters) - 1];
  });
  console.log('README margins', gaps);
  if (process.env.GITHUB_ACTIONS) console.log('Button-png=' + (await page.locator('img').screenshot({ scale: 'css' })).toString('base64'));
  for (const gap of gaps) {
    expect(Number.isFinite(gap)).toBe(true);
    expect(gap).toBeGreaterThanOrEqual(10);
  }
});

// Keep the normal suite independent of GitHub availability. On main also
// capture the public page, where GitHub rewrites images and sanitizes HTML.
test('preview the published README on GitHub', async ({ page }, info) => {
  test.skip(process.env.GITHUB_REF !== 'refs/heads/main' || process.env.GITHUB_REPOSITORY !== 'sditr0414/Travel-Visualizer');
  test.setTimeout(55_000);
  await page.emulateMedia({ colorScheme: info.project.name === 'mobile' ? 'light' : 'dark' });
  const repo = 'https://github.com/sditr0414/Travel-Visualizer';
  for (const url of [repo, repo + '/blob/' + process.env.GITHUB_SHA + '/README.md']) {
    try {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 7000 });
      if (!response?.ok()) {
        console.warn('README HTTP', response?.status());
        continue;
      }
      const button = page.locator('img[alt="' + label + '"][src*="start.svg"]').first();
      await button.scrollIntoViewIfNeeded({ timeout: 4000 });
      await button.evaluate((img: HTMLImageElement) => img.decode(), undefined, { timeout: 3500 });
      const bounds = await button.boundingBox();
      const href = await button.evaluate(img => img.closest('a')?.href);
      const previews = await page.locator('img[src*="-preview.gif"]').evaluateAll(images =>
        images.map(img => [img.getBoundingClientRect().x, img.getBoundingClientRect().width, (img as HTMLImageElement).naturalWidth]));
      console.log('README layout', href, JSON.stringify(previews));
      const preview = await button.screenshot({ scale: 'css', timeout: 3000 });
      await info.attach('README', { body: await page.screenshot({ scale: 'css', timeout: 3000 }), contentType: 'image/png' });
      console.log('README preview', info.project.name, url, JSON.stringify(bounds));
      await info.attach('Start button', { body: preview, contentType: 'image/png' });
      console.log('README-png=' + preview.toString('base64'));
      return;
    } catch (error) {
      console.warn('README preview unavailable', String(error).split('\n')[0]);
    }
  }
  test.skip(true, 'Public README unavailable or still cached');
});
