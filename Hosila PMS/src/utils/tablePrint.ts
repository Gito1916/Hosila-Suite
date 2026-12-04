/**
 * Renders and prints a clean, structured HTML table matching the exact columns,
 * sort order, and rows currently displayed on screen (never a UI screenshot).
 */

export interface PrintStructuredTableOptions {
  hotelName: string;
  hotelLogoUrl?: string;
  title: string;
  subtitle?: string;
  headers: string[];
  rows: Array<Array<string | number>>;
  alignments?: Array<'left' | 'right' | 'center'>;
  footerRow?: Array<string | number>;
}

function escapeHtml(value: string | number): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function printStructuredTable({
  hotelName,
  hotelLogoUrl,
  title,
  subtitle,
  headers,
  rows,
  alignments = [],
  footerRow,
}: PrintStructuredTableOptions): void {
  const alignClass = (idx: number) => {
    const align = alignments[idx] ?? 'left';
    return align === 'right' ? 'right' : align === 'center' ? 'center' : 'left';
  };

  const theadHtml = headers
    .map((h, i) => `<th class="${alignClass(i)}">${escapeHtml(h)}</th>`)
    .join('');

  const tbodyHtml =
    rows.length === 0
      ? `<tr><td colspan="${Math.max(1, headers.length)}" class="empty">No rows in this view.</td></tr>`
      : rows
          .map(
            (row) =>
              `<tr>${row
                .map((cell, i) => `<td class="${alignClass(i)}">${escapeHtml(cell)}</td>`)
                .join('')}</tr>`
          )
          .join('');

  const tfootHtml = footerRow
    ? `<tfoot><tr>${footerRow
        .map((cell, i) => `<td class="${alignClass(i)}">${escapeHtml(cell)}</td>`)
        .join('')}</tr></tfoot>`
    : '';

  const printedAt = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const safeLogo =
    hotelLogoUrl && /^(https?:\/\/|data:image\/(png|jpeg|jpg|webp);base64,)/i.test(hotelLogoUrl)
      ? `<img src="${escapeHtml(hotelLogoUrl)}" alt="${escapeHtml(hotelName)}" class="logo" />`
      : '';

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(title)} — ${escapeHtml(hotelName)}</title>
    <style>
      @page {
        margin: 14mm;
      }
      * {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif;
        color: #111214;
        background: #ffffff;
        font-size: 11px;
        line-height: 1.4;
      }
      .header {
        display: flex;
        justify-content: space-between;
        align-items: flex-end;
        border-bottom: 1.5px solid #111214;
        padding-bottom: 10px;
        margin-bottom: 14px;
      }
      .logo {
        display: block;
        max-height: 36px;
        max-width: 140px;
        object-fit: contain;
        margin-bottom: 6px;
      }
      .hotel {
        font-size: 16px;
        font-weight: 700;
        color: #111214;
      }
      .title {
        font-size: 13px;
        font-weight: 600;
        margin-top: 2px;
      }
      .subtitle {
        font-size: 11px;
        color: #3f4247;
        margin-top: 2px;
      }
      .meta {
        text-align: right;
        font-family: Consolas, ui-monospace, monospace;
        font-size: 10px;
        color: #3f4247;
      }
      table {
        width: 100%;
        border-collapse: collapse;
      }
      thead {
        display: table-header-group;
      }
      tr {
        page-break-inside: avoid;
      }
      th,
      td {
        border: 1px solid #d4d7dd;
        padding: 6px 8px;
        vertical-align: top;
      }
      th {
        background: #f3f5f7;
        font-size: 10.5px;
        font-weight: 700;
        color: #111214;
      }
      tfoot td {
        background: #f3f5f7;
        font-weight: 700;
        border-top: 1.5px solid #111214;
      }
      .left {
        text-align: left;
      }
      .right {
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .center {
        text-align: center;
      }
      .empty {
        text-align: center;
        padding: 20px;
        color: #55585f;
      }
      .footer {
        margin-top: 14px;
        padding-top: 8px;
        border-top: 1px solid #d4d7dd;
        display: flex;
        justify-content: space-between;
        font-size: 10px;
        color: #4b4e54;
      }
    </style>
  </head>
  <body>
    <div class="header">
      <div>
        ${safeLogo}
        <div class="hotel">${escapeHtml(hotelName)}</div>
        <div class="title">${escapeHtml(title)}</div>
        ${subtitle ? `<div class="subtitle">${escapeHtml(subtitle)}</div>` : ''}
      </div>
      <div class="meta">
        <div>Printed: ${escapeHtml(printedAt)}</div>
        <div>Rows: ${rows.length}</div>
      </div>
    </div>

    <table>
      <thead><tr>${theadHtml}</tr></thead>
      <tbody>${tbodyHtml}</tbody>
      ${tfootHtml}
    </table>

    <div class="footer">
      <span>${escapeHtml(hotelName)}</span>
      <span>Powered by Hosila</span>
    </div>
  </body>
</html>`;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const cleanup = () => {
    window.setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1000);
  };

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    cleanup();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const win = iframe.contentWindow;
  const triggerPrint = () => {
    try {
      win.focus();
      win.onafterprint = cleanup;
      win.print();
    } finally {
      window.setTimeout(cleanup, 2500);
    }
  };

  if (doc.readyState === 'complete') {
    window.setTimeout(triggerPrint, 60);
  } else {
    iframe.onload = () => window.setTimeout(triggerPrint, 60);
  }
}
