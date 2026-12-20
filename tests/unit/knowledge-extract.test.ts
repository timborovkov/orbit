import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';

import { extractKnowledgeDocument } from '@/lib/knowledge/extract';

function buildPdf(text: string) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('PDF content hash covers the original bytes and keeps the input buffer', async () => {
  const bytes = buildPdf('Hello knowledge');
  const expected = sha256(bytes);
  const length = bytes.byteLength;
  const document = await extractKnowledgeDocument(bytes, 'pdf');
  expect(document.text).toContain('Hello knowledge');
  expect(document.contentHash).toBe(expected);
  expect(document.contentHash).not.toBe(sha256(new Uint8Array()));
  expect(bytes.byteLength).toBe(length);
});
