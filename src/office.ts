import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import PptxGenJS from 'pptxgenjs';
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';

export interface OfficeSection {
  heading?: string;
  body?: string;
  bullets?: string[];
  table?: {
    headers?: string[];
    rows: Array<Array<string | number | boolean | null>>;
  };
}

function toWinAnsiSafe(input: string): string {
  return String(input || '')
    .replace(/\u2019|\u2018/g, "'")
    .replace(/\u201c|\u201d/g, '"')
    .replace(/\u2013|\u2014/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u0153/g, 'oe')
    .replace(/\u0152/g, 'OE')
    .replace(/\u20ac/g, 'EUR')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/g, ' ');
}

function extractPptxTextFromBuffer(buf: Buffer): string {
  // Minimal PKZIP local-header scanner to read ppt/slides/slide*.xml safely without external deps
  const slides: Array<{ num: number; text: string }> = [];
  let offset = 0;
  while (offset + 30 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;
    const flags = buf.readUInt16LE(offset + 6);
    const method = buf.readUInt16LE(offset + 8);
    let compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart > buf.length) break;
    const entryName = buf.subarray(nameStart, nameStart + nameLen).toString('utf-8');

    // If data descriptor bit is set and compSize is 0, find next signature
    if ((flags & 0x08) !== 0 && compSize === 0) {
      let scan = dataStart;
      while (scan + 4 <= buf.length) {
        const sig = buf.readUInt32LE(scan);
        if (sig === 0x04034b50 || sig === 0x02014b50 || sig === 0x06054b50) break;
        scan += 1;
      }
      compSize = Math.max(0, scan - dataStart);
    }

    const dataEnd = Math.min(buf.length, dataStart + compSize);
    const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(entryName);
    if (m) {
      try {
        const raw = buf.subarray(dataStart, dataEnd);
        const xmlBuf = method === 8 ? zlib.inflateRawSync(raw) : method === 0 ? raw : null;
        if (xmlBuf) {
          const xml = xmlBuf.toString('utf-8');
          const runs = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((r) =>
            r[1]
              .replace(/&amp;/g, '&')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .replace(/&quot;/g, '"')
              .replace(/&#39;/g, "'")
          );
          const text = runs.join(' ').replace(/\s+/g, ' ').trim();
          if (text) slides.push({ num: Number(m[1]), text });
        }
      } catch {
        // skip unreadable slide
      }
    }
    offset = dataEnd;
    if ((flags & 0x08) !== 0 && offset + 16 <= buf.length && buf.readUInt32LE(offset) === 0x08074b50) {
      offset += 16;
    }
  }
  slides.sort((a, b) => a.num - b.num);
  return slides.map((s) => `--- Slide ${s.num} ---\n${s.text}`).join('\n\n');
}

export async function readOfficeDocument(
  filePath: string,
  opts: { maxPages?: number; sheet?: string; maxChars?: number } = {}
): Promise<string> {
  const ext = path.extname(filePath).toLowerCase();
  const maxChars = opts.maxChars ?? 6000;

  if (ext === '.pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(fs.readFileSync(filePath));
    const doc = await pdfjs.getDocument({ data, useWorkerFetch: false }).promise;
    const total = doc.numPages;
    const limit = Math.min(total, Math.max(1, opts.maxPages ?? 25));
    const parts: string[] = [`PDF (${total} page(s))`];
    for (let i = 1; i <= limit; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const lines = (tc.items as any[])
        .map((it) => (typeof it?.str === 'string' ? it.str : ''))
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      parts.push(`--- Page ${i}/${total} ---\n${lines || '(empty)'}`);
      if (parts.join('\n\n').length >= maxChars) break;
    }
    if (total > limit) parts.push(`... (${total - limit} more page(s) omitted; pass max_pages to read further)`);
    return parts.join('\n\n').slice(0, maxChars);
  }

  if (ext === '.docx') {
    const res = await mammoth.extractRawText({ path: filePath });
    const txt = (res.value || '').trim();
    return (txt || '(empty docx)').slice(0, maxChars);
  }

  if (ext === '.xlsx' || ext === '.xlsm' || ext === '.csv') {
    const wb = new ExcelJS.Workbook();
    if (ext === '.csv') {
      await wb.csv.readFile(filePath);
    } else {
      await wb.xlsx.readFile(filePath);
    }
    const sheets = opts.sheet
      ? wb.worksheets.filter((s) => s.name.toLowerCase() === opts.sheet!.toLowerCase())
      : wb.worksheets;
    if (!sheets.length) return `Sheet not found: ${opts.sheet || '(none)'}`;
    const out: string[] = [];
    for (const ws of sheets.slice(0, 6)) {
      out.push(`### Sheet: ${ws.name} (${ws.rowCount} rows x ${ws.columnCount} cols)`);
      const maxRows = Math.min(ws.rowCount, 120);
      for (let r = 1; r <= maxRows; r++) {
        const row = ws.getRow(r);
        const vals: string[] = [];
        for (let c = 1; c <= Math.min(ws.columnCount, 24); c++) {
          const v = row.getCell(c).value;
          if (v === null || v === undefined) vals.push('');
          else if (typeof v === 'object' && 'result' in v) vals.push(String((v as any).result ?? ''));
          else if (typeof v === 'object' && 'text' in v) vals.push(String((v as any).text ?? ''));
          else vals.push(String(v));
        }
        if (vals.some((x) => x !== '')) {
          out.push(`| ${vals.map((x) => x.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`);
          if (r === 1) out.push(`| ${vals.map(() => '---').join(' | ')} |`);
        }
      }
      if (ws.rowCount > maxRows) out.push(`... (${ws.rowCount - maxRows} more rows)`);
    }
    return out.join('\n').slice(0, maxChars) || '(empty spreadsheet)';
  }

  if (ext === '.pptx') {
    const txt = extractPptxTextFromBuffer(fs.readFileSync(filePath));
    return (txt || '(no extractable slide text found)').slice(0, maxChars);
  }

  return fs.readFileSync(filePath, 'utf-8').slice(0, maxChars);
}

function wrapWords(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const safe = toWinAnsiSafe(text);
  const out: string[] = [];
  for (const para of safe.split(/\r?\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      out.push('');
      continue;
    }
    let line = '';
    for (const w of words) {
      const cand = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(cand, size) <= maxWidth) {
        line = cand;
      } else {
        if (line) out.push(line);
        line = w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

export async function createPdfDocument(
  outputPath: string,
  spec: {
    title?: string;
    subtitle?: string;
    sections?: OfficeSection[];
    footer?: string;
  }
): Promise<{ bytes: number; pages: number }> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const pageWidth = 595.28; // A4
  const pageHeight = 841.89;
  const margin = 52;
  const contentWidth = pageWidth - margin * 2;
  const pages: PDFPage[] = [];

  let page = doc.addPage([pageWidth, pageHeight]);
  pages.push(page);
  let y = pageHeight - margin;

  const ensureSpace = (needed: number) => {
    if (y - needed < margin + 24) {
      page = doc.addPage([pageWidth, pageHeight]);
      pages.push(page);
      y = pageHeight - margin;
    }
  };

  if (spec.title) {
    const lines = wrapWords(spec.title, bold, 20, contentWidth);
    for (const ln of lines) {
      ensureSpace(26);
      page.drawText(ln, { x: margin, y, size: 20, font: bold, color: rgb(0.11, 0.14, 0.22) });
      y -= 26;
    }
    y -= 4;
  }
  if (spec.subtitle) {
    const lines = wrapWords(spec.subtitle, font, 12, contentWidth);
    for (const ln of lines) {
      ensureSpace(17);
      page.drawText(ln, { x: margin, y, size: 12, font, color: rgb(0.35, 0.4, 0.5) });
      y -= 17;
    }
    y -= 6;
  }
  if (spec.title || spec.subtitle) {
    page.drawLine({
      start: { x: margin, y: y + 2 },
      end: { x: pageWidth - margin, y: y + 2 },
      thickness: 0.75,
      color: rgb(0.82, 0.85, 0.9),
    });
    y -= 14;
  }

  for (const sec of spec.sections || []) {
    if (sec.heading) {
      ensureSpace(24);
      y -= 4;
      for (const ln of wrapWords(sec.heading, bold, 14, contentWidth)) {
        ensureSpace(20);
        page.drawText(ln, { x: margin, y, size: 14, font: bold, color: rgb(0.15, 0.2, 0.35) });
        y -= 20;
      }
      y -= 2;
    }
    if (sec.body) {
      for (const ln of wrapWords(sec.body, font, 10.5, contentWidth)) {
        ensureSpace(15);
        if (ln) page.drawText(ln, { x: margin, y, size: 10.5, font, color: rgb(0.18, 0.2, 0.25) });
        y -= 15;
      }
      y -= 5;
    }
    if (Array.isArray(sec.bullets)) {
      for (const b of sec.bullets) {
        const lines = wrapWords(String(b || ''), font, 10.5, contentWidth - 16);
        lines.forEach((ln, idx) => {
          ensureSpace(15);
          if (idx === 0) {
            page.drawText('•', { x: margin + 4, y, size: 10.5, font: bold, color: rgb(0.25, 0.35, 0.75) });
          }
          if (ln) page.drawText(ln, { x: margin + 16, y, size: 10.5, font, color: rgb(0.18, 0.2, 0.25) });
          y -= 15;
        });
      }
      y -= 5;
    }
    if (sec.table && Array.isArray(sec.table.rows)) {
      const allRows: Array<{ isHeader: boolean; cells: string[] }> = [];
      if (sec.table.headers?.length) {
        allRows.push({ isHeader: true, cells: sec.table.headers.map((x) => toWinAnsiSafe(String(x ?? ''))) });
      }
      for (const r of sec.table.rows) {
        allRows.push({ isHeader: false, cells: r.map((x) => toWinAnsiSafe(String(x ?? ''))) });
      }
      const cols = Math.max(1, ...allRows.map((r) => r.cells.length));
      const colW = contentWidth / cols;
      for (const r of allRows) {
        ensureSpace(20);
        if (r.isHeader) {
          page.drawRectangle({ x: margin, y: y - 4, width: contentWidth, height: 18, color: rgb(0.92, 0.94, 0.98) });
        }
        for (let c = 0; c < cols; c++) {
          const val = (r.cells[c] || '').slice(0, 38);
          page.drawText(val, {
            x: margin + c * colW + 4,
            y: y + 1,
            size: 9.5,
            font: r.isHeader ? bold : font,
            color: rgb(0.15, 0.18, 0.25),
          });
        }
        page.drawLine({
          start: { x: margin, y: y - 4 },
          end: { x: pageWidth - margin, y: y - 4 },
          thickness: 0.4,
          color: rgb(0.84, 0.87, 0.91),
        });
        y -= 18;
      }
      y -= 8;
    }
  }

  const footerBase = spec.footer ? toWinAnsiSafe(spec.footer) : '';
  pages.forEach((p, idx) => {
    const label = footerBase ? `${footerBase}  ·  Page ${idx + 1}/${pages.length}` : `Page ${idx + 1}/${pages.length}`;
    p.drawText(label, { x: margin, y: 26, size: 8.5, font, color: rgb(0.5, 0.54, 0.62) });
  });

  const bytes = await doc.save();
  fs.writeFileSync(outputPath, bytes);
  return { bytes: bytes.length, pages: pages.length };
}

export async function createDocxDocument(
  outputPath: string,
  spec: {
    title?: string;
    subtitle?: string;
    sections?: OfficeSection[];
  }
): Promise<{ bytes: number }> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const children: Array<Paragraph | Table> = [];

  if (spec.title) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.TITLE,
        children: [new TextRun({ text: spec.title, bold: true })],
      })
    );
  }
  if (spec.subtitle) {
    children.push(
      new Paragraph({
        children: [new TextRun({ text: spec.subtitle, italics: true, color: '555555' })],
        spacing: { after: 200 },
      })
    );
  }

  for (const sec of spec.sections || []) {
    if (sec.heading) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          children: [new TextRun({ text: sec.heading, bold: true })],
          spacing: { before: 200, after: 80 },
        })
      );
    }
    if (sec.body) {
      for (const para of sec.body.split(/\r?\n\r?\n/)) {
        if (para.trim()) {
          children.push(new Paragraph({ children: [new TextRun(para.trim())], spacing: { after: 120 } }));
        }
      }
    }
    if (Array.isArray(sec.bullets)) {
      for (const b of sec.bullets) {
        children.push(
          new Paragraph({
            bullet: { level: 0 },
            children: [new TextRun(String(b || ''))],
          })
        );
      }
    }
    if (sec.table && Array.isArray(sec.table.rows)) {
      const rows: TableRow[] = [];
      if (sec.table.headers?.length) {
        rows.push(
          new TableRow({
            tableHeader: true,
            children: sec.table.headers.map(
              (h) =>
                new TableCell({
                  children: [new Paragraph({ children: [new TextRun({ text: String(h ?? ''), bold: true })] })],
                })
            ),
          })
        );
      }
      for (const r of sec.table.rows) {
        rows.push(
          new TableRow({
            children: r.map(
              (cell) =>
                new TableCell({
                  children: [new Paragraph({ children: [new TextRun(String(cell ?? ''))] })],
                })
            ),
          })
        );
      }
      if (rows.length) {
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows,
          })
        );
      }
    }
  }

  const doc = new Document({ sections: [{ children }] });
  const buf = await Packer.toBuffer(doc);
  fs.writeFileSync(outputPath, buf);
  return { bytes: buf.length };
}

export async function createXlsxWorkbook(
  outputPath: string,
  spec: {
    sheets: Array<{
      name: string;
      headers?: string[];
      rows: Array<Array<string | number | boolean | null>>;
    }>;
  }
): Promise<{ bytes: number; sheets: number }> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();

  for (const s of spec.sheets || []) {
    const safeName = String(s.name || 'Sheet').replace(/[*?:\\/\[\]]/g, '').slice(0, 31) || 'Sheet';
    const ws = wb.addWorksheet(safeName);
    if (s.headers?.length) {
      const hdr = ws.addRow(s.headers);
      hdr.font = { bold: true };
      hdr.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF0FB' } };
      });
    }
    for (const r of s.rows || []) {
      const normalized = r.map((v) =>
        typeof v === 'string' && v.startsWith('=') && v.length > 1 ? { formula: v.slice(1) } : v
      );
      ws.addRow(normalized);
    }
    ws.columns.forEach((col) => {
      let max = 12;
      col.eachCell?.({ includeEmpty: false }, (cell) => {
        const len = String(cell.value ?? '').length;
        if (len + 3 > max) max = Math.min(48, len + 3);
      });
      col.width = max;
    });
  }

  await wb.xlsx.writeFile(outputPath);
  const st = fs.statSync(outputPath);
  return { bytes: st.size, sheets: wb.worksheets.length };
}

export async function createPptxPresentation(
  outputPath: string,
  spec: {
    title: string;
    subtitle?: string;
    accentColor?: string;
    slides: Array<{
      title: string;
      bullets?: string[];
      body?: string;
      table?: { headers?: string[]; rows: Array<Array<string | number | boolean | null>> };
      notes?: string;
    }>;
  }
): Promise<{ bytes: number; slides: number }> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const PptxCtor: any = (PptxGenJS as any).default || PptxGenJS;
  const pptx = new PptxCtor();
  pptx.layout = 'LAYOUT_16x9';
  const accent = (spec.accentColor || '3B5BDB').replace(/^#/, '').slice(0, 6) || '3B5BDB';

  const cover = pptx.addSlide();
  cover.background = { color: 'F6F8FC' };
  cover.addShape('rect', { x: 0, y: 0, w: 0.25, h: 5.625, fill: { color: accent } });
  cover.addText(spec.title || 'Présentation', {
    x: 0.8,
    y: 1.8,
    w: 8.5,
    h: 1.2,
    fontSize: 32,
    bold: true,
    color: '1D2330',
  });
  if (spec.subtitle) {
    cover.addText(spec.subtitle, {
      x: 0.8,
      y: 3.1,
      w: 8.5,
      h: 0.8,
      fontSize: 16,
      color: '525B70',
    });
  }

  for (const s of spec.slides || []) {
    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    slide.addShape('rect', { x: 0, y: 0, w: 10, h: 0.12, fill: { color: accent } });
    slide.addText(s.title || '', {
      x: 0.6,
      y: 0.35,
      w: 8.8,
      h: 0.65,
      fontSize: 22,
      bold: true,
      color: '1D2330',
    });

    let curY = 1.2;
    if (s.body) {
      slide.addText(s.body, {
        x: 0.6,
        y: curY,
        w: 8.8,
        h: 1.4,
        fontSize: 14,
        color: '2E3440',
        valign: 'top',
      });
      curY += 1.5;
    }
    if (Array.isArray(s.bullets) && s.bullets.length) {
      slide.addText(
        s.bullets.map((b) => ({ text: String(b || ''), options: { bullet: true, breakLine: true } })),
        {
          x: 0.6,
          y: curY,
          w: 8.8,
          h: Math.max(1.5, 5.1 - curY),
          fontSize: 14,
          color: '2E3440',
          valign: 'top',
        }
      );
    }
    if (s.table && Array.isArray(s.table.rows)) {
      const tRows: any[] = [];
      if (s.table.headers?.length) {
        tRows.push(
          s.table.headers.map((h) => ({
            text: String(h ?? ''),
            options: { bold: true, fill: { color: 'EAF0FB' }, color: '1D2330' },
          }))
        );
      }
      for (const r of s.table.rows) {
        tRows.push(r.map((cell) => ({ text: String(cell ?? ''), options: { color: '2E3440' } })));
      }
      if (tRows.length) {
        slide.addTable(tRows, {
          x: 0.6,
          y: curY,
          w: 8.8,
          fontSize: 11,
          border: { type: 'solid', color: 'D8DEE9', pt: 0.5 },
        });
      }
    }
    if (s.notes) slide.addNotes(s.notes);
  }

  await pptx.writeFile({ fileName: outputPath });
  const st = fs.statSync(outputPath);
  return { bytes: st.size, slides: 1 + (spec.slides?.length || 0) };
}
