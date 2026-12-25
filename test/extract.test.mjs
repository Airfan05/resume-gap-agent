import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { extractResume, htmlToText, ExtractError } from '../src/extract.mjs';

let dir;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'extract-test-'));
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

const RESUME_TEXT = `Jordan Ellis
Senior data analyst, six years in retail and logistics.
Built the weekly demand dashboard and cut reporting time from two days to one hour.
Tools: SQL, Python, dbt, Looker.`;

function buildDocx(paragraphs) {
  const body = paragraphs
    .map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`)
    .join('');

  return zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    ),
    'word/document.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
    ),
  });
}

function buildPdf(line) {
  const stream = `BT /F1 12 Tf 72 700 Td (${line}) Tj ET`;
  const objects = [
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>endobj',
    `4 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream endobj`,
    '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const object of objects) {
    offsets.push(pdf.length);
    pdf += `${object}\n`;
  }
  const startxref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer<</Size/${objects.length + 1}/Root 1 0 R>>\nstartxref\n${startxref}\n%%EOF`;

  return new TextEncoder().encode(pdf);
}

async function writeTemp(filename, bytes) {
  const path = join(dir, filename);
  await writeFile(path, bytes);
  return readFile(path);
}

test('txt round trips', async () => {
  const buffer = await writeTemp('resume.txt', RESUME_TEXT);
  const result = await extractResume(buffer, 'resume.txt');

  assert.equal(result.name, 'resume.txt');
  assert.ok(result.text.includes('Senior data analyst, six years in retail and logistics.'));
  assert.equal(result.text, RESUME_TEXT);
});

test('md is treated as text', async () => {
  const buffer = await writeTemp('resume.md', `# Jordan Ellis\n\n${RESUME_TEXT}`);
  const { text } = await extractResume(buffer, 'resume.md');
  assert.ok(text.includes('Senior data analyst'));
});

test('docx paragraphs land on separate lines', async () => {
  const first = 'Senior Data Analyst\t2019-2022';
  const second = 'Built SQL pipelines and dashboards for R&amp;D and finance teams across three countries.';
  const buffer = await writeTemp('resume.docx', buildDocx([first, second, 'Contact: jordan@example.com']));

  const { text } = await extractResume(buffer, 'resume.docx');
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);

  assert.ok(lines.includes('Senior Data Analyst\t2019-2022'), `tab-separated line missing: ${JSON.stringify(lines)}`);
  assert.ok(
    lines.includes('Built SQL pipelines and dashboards for R&D and finance teams across three countries.'),
    `decoded paragraph missing: ${JSON.stringify(lines)}`
  );
  assert.ok(lines.includes('Contact: jordan@example.com'));
});

test('pdf text is extracted', async () => {
  const sentence =
    'Jordan Ellis senior data analyst SQL Python dbt Looker demand forecasting retail logistics across three countries.';
  const buffer = await writeTemp('resume.pdf', buildPdf(sentence));

  const { text, name } = await extractResume(buffer, 'resume.pdf');
  assert.equal(name, 'resume.pdf');
  assert.ok(text.includes('senior data analyst'), `pdf text was: ${JSON.stringify(text)}`);
});

test('html drops script bodies, decodes entities and keeps bullets', () => {
  const html = `
    <html><head><title>secret title</title><style>.secret { color: red }</style></head>
    <body>
      <h1>Jordan Ellis</h1>
      <p>Data analyst &amp; forecasting lead &mdash; 6 years</p>
      <script>const secret = "script secret";</script>
      <noscript>secret noscript</noscript>
      <svg><text>secret svg</text></svg>
      <ul>
        <li>SQL &amp; Python</li>
        <li>dbt&nbsp;and Looker</li>
      </ul>
      <div>5&#39;11&quot; tall &lt;remote&gt;</div>
    </body></html>`;

  const text = htmlToText(html);

  assert.ok(!/secret/i.test(text), `secret leaked: ${JSON.stringify(text)}`);
  assert.ok(
    text.includes('Data analyst & forecasting lead \u2014 6 years'),
    `entity decode wrong: ${JSON.stringify(text)}`
  );
  assert.ok(text.includes('- SQL & Python\n- dbt and Looker'), `bullets wrong: ${JSON.stringify(text)}`);
  assert.ok(text.includes('5\'11" tall <remote>'));
  assert.ok(text.startsWith('Jordan Ellis'));
  assert.ok(!/\n{3,}/.test(text), 'blank-line runs were not collapsed');
  assert.equal(text, text.trim());
});

test('unsupported extension throws ExtractError naming the extension', async () => {
  const buffer = await writeTemp('resume.rtf', RESUME_TEXT);
  await assert.rejects(extractResume(buffer, 'resume.rtf'), (err) => {
    assert.ok(err instanceof ExtractError);
    assert.match(err.message, /rtf/);
    assert.match(err.message, /PDF, DOCX, TXT or MD/);
    return true;
  });
});

test('whitespace-only text throws the empty-text error', async () => {
  const buffer = await writeTemp('blank.txt', '   \n\t\n   \n');
  await assert.rejects(extractResume(buffer, 'blank.txt'), (err) => {
    assert.ok(err instanceof ExtractError);
    assert.match(err.message, /Could not read any text from blank\.txt/);
    assert.match(err.message, /paste the text instead/);
    return true;
  });
});

test('missing extension throws', async () => {
  const buffer = await writeTemp('resume', RESUME_TEXT);
  await assert.rejects(extractResume(buffer, 'resume'), (err) => {
    assert.ok(err instanceof ExtractError);
    assert.match(err.message, /Could not tell the file type/);
    return true;
  });
});
