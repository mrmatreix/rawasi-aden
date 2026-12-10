/* Canvas shapes the Arabic text using the device fonts. Each page is embedded as a JPEG. */
const ContractPdf = (() => {
  const width = 1240;
  const height = 1754;
  const margin = 86;
  const encoder = new TextEncoder();

  function asPdf(pages) {
    const chunks = [];
    const offsets = [0];
    let size = 0;
    const write = data => {
      const bytes = typeof data === 'string' ? encoder.encode(data) : data;
      chunks.push(bytes);
      size += bytes.length;
    };
    const object = (head, stream) => {
      offsets.push(size);
      write(offsets.length - 1 + ' 0 obj\n' + head);
      if (stream) {
        write('\nstream\n');
        write(stream);
        write('\nendstream');
      }
      write('\nendobj\n');
    };
    write('%PDF-1.4\n');
    object('<< /Type /Catalog /Pages 2 0 R >>');
    object('<< /Type /Pages /Count ' + pages.length + ' /Kids ['
      + pages.map((_, i) => (3 + i * 3) + ' 0 R').join(' ') + '] >>');
    pages.forEach((jpeg, i) => {
      const page = 3 + i * 3;
      object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]'
        + ' /Resources << /XObject << /Photo ' + (page + 1) + ' 0 R >> >> /Contents ' + (page + 2) + ' 0 R >>');
      object('<< /Type /XObject /Subtype /Image /Width ' + width + ' /Height ' + height
        + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>', jpeg);
      const commands = encoder.encode('q 595 0 0 842 0 0 cm /Photo Do Q');
      object('<< /Length ' + commands.length + ' >>', commands);
    });
    const xref = size;
    write('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
    offsets.slice(1).forEach(offset => write(String(offset).padStart(10, '0') + ' 00000 n \n'));
    write('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    return chunks;
  }

  function create({ office = {}, title, reference, fields, table, fileName = 'عقد المشروع.pdf', preview = false }) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    const pages = [];
    const previews = [];
    let y = margin;

    function font(size, weight) {
      ctx.font = weight + ' ' + size + 'px Arial, sans-serif';
    }

    function lines(value, maxWidth = width - margin * 2) {
      return String(value).split(/\r?\n/).flatMap(paragraph => {
        const result = [];
        let line = '';
        for (const word of paragraph.trim().split(/\s+/)) {
          if (ctx.measureText(line + ' ' + word).width > maxWidth && line) {
            result.push(line);
            line = word;
          } else {
            line = line ? line + ' ' + word : word;
          }
          if (ctx.measureText(line).width > maxWidth) {
            let part = '';
            for (const char of line) {
              if (ctx.measureText(part + char).width > maxWidth && part) {
                result.push(part);
                part = '';
              }
              part += char;
            }
            line = part;
          }
        }
        return [...result, line];
      });
    }

    function paint(line, step) {
      ctx.fillText(line, width - margin, y);
      y += step;
    }

    function finishPage() {
      font(24, 'normal');
      ctx.fillStyle = '#64748b';
      ctx.fillText('صفحة ' + (pages.length + 1), width - margin, height - 45);
      const image = canvas.toDataURL('image/jpeg', 0.88);
      if (preview) previews.push(image);
      pages.push(Uint8Array.from(atob(image.split(',')[1]), char => char.charCodeAt(0)));
    }

    function startPage() {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.direction = 'rtl';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      y = margin;
      ctx.fillStyle = '#17263e';
      font(38, 'bold');
      lines(office.company_name || 'شركة رواسي عدن للهندسة والمقاولات').forEach(line => paint(line, 52));
      font(25, 'normal');
      const phones = [...new Set([office.phone1, office.phone2].filter(Boolean))].join(' / ');
      [office.address, phones && ('هاتف: ' + phones), office.email].filter(Boolean)
        .forEach(value => lines(value).forEach(line => paint(line, 35)));
      y += 12;
      ctx.fillStyle = '#a87922';
      ctx.fillRect(margin, y, width - margin * 2, 4);
      y += 30;
    }

    function drawTable({ heading, columns, rows }) {
      const available = width - margin * 2;
      const weights = columns.reduce((sum, column) => sum + column.width, 0);
      const widths = columns.map(column => available * column.width / weights);
      const rowStep = 27;
      const bottom = height - margin;

      function drawRow(cells, height, background, color) {
        let right = width - margin;
        cells.forEach((cell, index) => {
          const cellWidth = widths[index];
          ctx.fillStyle = background;
          ctx.fillRect(right - cellWidth, y, cellWidth, height);
          ctx.strokeStyle = '#b9c6d5';
          ctx.strokeRect(right - cellWidth, y, cellWidth, height);
          ctx.fillStyle = color;
          const description = columns[index].description;
          ctx.textAlign = description ? 'right' : 'center';
          cell.forEach((line, i) => ctx.fillText(line, right - (description ? 8 : cellWidth / 2), y + 10 + i * rowStep, cellWidth - 12));
          right -= cellWidth;
        });
        ctx.textAlign = 'right';
        y += height;
      }

      function nextPage() {
        finishPage();
        startPage();
        ctx.fillStyle = '#17263e';
        font(34, 'bold');
        lines(heading).forEach(line => paint(line, 45));
        font(23, 'normal');
        if (reference) lines(reference).forEach(line => paint(line, 34));
        font(22, 'bold');
        const labels = columns.map((column, i) => lines(column.label, widths[i] - 12));
        drawRow(labels, 20 + rowStep * Math.max(...labels.map(label => label.length)), '#17263e', '#ffffff');
      }

      nextPage();
      for (const [index, row] of rows.entries()) {
        font(22, 'normal');
        const cells = row.map((value, i) => columns[i].description ? lines(value, widths[i] - 15) : [value]);
        const length = Math.max(...cells.map(cell => cell.length));
        const rowHeight = length * rowStep + 20;
        if (y + rowHeight > bottom && rowHeight <= 1000) nextPage();
        for (let offset = 0; offset < length;) {
          if (y + rowStep + 20 > bottom) nextPage();
          font(22, 'normal');
          const count = Math.min(length - offset, Math.floor((bottom - y - 20) / rowStep));
          drawRow(cells.map(cell => cell.slice(offset, offset + count)), count * rowStep + 20,
            index % 2 ? '#f1f5f9' : '#ffffff', '#17263e');
          offset += count;
        }
      }
    }

    startPage();
    ctx.fillStyle = '#17263e';
    font(38, 'bold');
    lines(title).forEach(line => paint(line, 52));
    font(27, 'normal');
    if (reference) lines(reference).forEach(line => paint(line, 40));
    y += 16;
    for (const { label, value, wide } of fields) {
      if (value == null || value === '') continue;
      if (table && !wide && !String(value).includes('\n')) {
        const fieldWidth = width - margin * 2;
        const labelWidth = 340;
        font(27, 'normal');
        const fieldLines = lines(value, fieldWidth - labelWidth - 30);
        const fieldHeight = Math.max(51, fieldLines.length * 34 + 18);
        if (fieldHeight <= 650) {
          if (y + fieldHeight > height - margin) { finishPage(); startPage(); }
          ctx.fillStyle = '#f1f5f9';
          ctx.fillRect(margin, y, fieldWidth, fieldHeight - 3);
          ctx.fillStyle = '#665016';
          font(25, 'bold');
          ctx.fillText(label, width - margin - 12, y + 10, labelWidth - 24);
          ctx.fillStyle = '#17263e';
          font(27, 'normal');
          fieldLines.forEach((line, i) => ctx.fillText(line, width - margin - labelWidth, y + 10 + i * 34));
          y += fieldHeight;
          continue;
        }
      }
      if (y + 100 > height - margin) { finishPage(); startPage(); }
      font(27, 'bold');
      ctx.fillStyle = '#665016';
      paint(label, 41);
      font(29, 'normal');
      for (const line of lines(value)) {
        if (y + 45 > height - margin) { finishPage(); startPage(); font(29, 'normal'); }
        ctx.fillStyle = '#17263e';
        paint(line, 45);
      }
      y += 20;
    }
    if (table?.rows.length) drawTable(table);
    finishPage();
    const file = new File(asPdf(pages), fileName, { type: 'application/pdf' });
    return preview ? { file, previews } : file;
  }

  return { create };
})();
