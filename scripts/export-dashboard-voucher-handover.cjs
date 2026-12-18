// Operator utility: requires marked and Playwright/Chrome in the development environment.
const fs = require('node:fs');
const path = require('node:path');
const { marked } = require('marked');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function main() {
  const source = path.resolve(__dirname, '../docs/dashboard-voucher-handover.md');
  const output = source.replace(/\.md$/, '.pdf');
  const markdown = fs.readFileSync(source, 'utf8');
  const links = [...markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map(match => match[1]);
  for (const link of links) {
    if (!/^https?:/.test(link) && !fs.existsSync(path.resolve(path.dirname(source), link)))
      throw new Error(`Missing source reference: ${link}`);
  }
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8">
      <title>HLS Dashboard and Voucher System</title>
      <style>
        * { box-sizing: border-box; letter-spacing: 0; }
        body { font-family: Arial, sans-serif; font-size: 10pt; line-height: 1.5; color: #213129; margin: 0; }
        h1 { font-size: 25pt; color: #087b43; margin: 0 0 12pt; line-height: 1.15; }
        h2 { font-size: 15pt; color: #087b43; margin: 23pt 0 10pt; break-after: avoid; }
        h3 { font-size: 11pt; margin: 18pt 0 8pt; break-after: avoid; }
        p, li { orphans: 3; widows: 3; }
        li { margin: 5pt 0; }
        a { color: #087b43; text-decoration: none; overflow-wrap: anywhere; }
        code { font-family: Consolas, monospace; font-size: 8.5pt; overflow-wrap: anywhere; }
        pre { background: #f1f5f2; border: 1px solid #dbe5de; padding: 10pt; white-space: pre-wrap; overflow-wrap: anywhere; }
        table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 8.5pt; margin: 12pt 0; }
        th, td { border: 1px solid #d8e1da; padding: 7pt; vertical-align: top; text-align: left; overflow-wrap: anywhere; }
        th { background: #eaf3ed; }
        tr { break-inside: avoid; }
        thead { display: table-header-group; }
        blockquote { border-left: 3pt solid #087b43; padding-left: 12pt; margin-left: 0; }
      </style></head><body>${marked.parse(markdown)}</body></html>`, { waitUntil: 'load' });
    await page.pdf({ path: output, format: 'A4', printBackground: true, displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font-family:Arial;font-size:8px;color:#68736b;width:100%;padding:0 16mm;display:flex;justify-content:space-between"><span>HLS | Dashboard and Voucher System</span><span>Page <span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
      margin: { top: '16mm', right: '16mm', bottom: '20mm', left: '16mm' },
    });
    process.stdout.write(`Created ${path.basename(output)}; checked ${links.length} source links.\n`);
  } finally { await browser.close(); }
}

main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
