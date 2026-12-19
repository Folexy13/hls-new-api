const fs = require('node:fs');
const path = require('node:path');
const { marked } = require('marked');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function main() {
  const source = path.resolve(__dirname, '../docs/researcher-ai-requirements.md');
  const output = source.replace(/\.md$/, '.pdf');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.abort());
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8">
      <title>HLS Researcher AI Assistant - Integration Requirements</title>
      <style>
        * { box-sizing: border-box; letter-spacing: 0; }
        body { margin: 0; font-family: Arial, sans-serif; font-size: 9.5pt; line-height: 1.32; color: #25342e; }
        h1 { font-size: 25pt; line-height: 1.15; color: #087b43; margin: 0 0 10pt; }
        h2 { font-size: 17pt; color: #087b43; margin: 0 0 14pt; break-after: avoid; }
        h3 { font-size: 11pt; margin: 10pt 0 5pt; break-after: avoid; }
        p { margin: 6pt 0; orphans: 3; widows: 3; }
        ul { padding-left: 16pt; margin: 6pt 0; }
        li { margin-bottom: 4pt; orphans: 3; widows: 3; }
        a { color: #087b43; text-decoration: none; overflow-wrap: anywhere; }
        code { font-family: Consolas, monospace; font-size: 8pt; overflow-wrap: anywhere; }
        table { width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 8.4pt; margin: 9pt 0; }
        th, td { border: 1px solid #d5dfd9; padding: 5pt; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
        th { background: #edf5ef; }
        tr { break-inside: avoid; }
        thead { display: table-header-group; }
        .page-break { break-before: page; }
      </style></head><body>${marked.parse(fs.readFileSync(source, 'utf8'))}</body></html>`);
    await page.pdf({ path: output, format: 'A4', printBackground: true, displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font-family:Arial;font-size:8px;color:#68736b;width:100%;padding:0 16mm;display:flex;justify-content:space-between"><span>HLS | Researcher AI Integration Requirements | Proposed</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
      margin: { top: '15mm', right: '16mm', bottom: '19mm', left: '16mm' },
    });
    process.stdout.write(`Created ${output}\n`);
  } finally { await browser.close(); }
}

main().catch(error => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
