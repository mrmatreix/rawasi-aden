/**
 * إرفاق ملف المستخلص (PDF / Excel) عند إصداره، وتنزيله من النظام ومن تطبيق العميل
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const XLSX = require('xlsx');
const app = require('../../server/server');
const db = require('../../server/database/db');
const seedClientPortal = require('../../scripts/seed_client_portal');
const { JWT_SECRET } = require('../../server/middleware/security');

let server, base, projectId, staffToken, clientToken;
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['البند', 'الكمية'], ['صب الأعمدة', 35]]), 'IPC');
const xlsx = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

const staff = async (route, method = 'GET', body) => {
  const r = await fetch(base + route, { method, headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, headers: r.headers, buf: Buffer.from(await r.arrayBuffer()) };
};
const json = r => JSON.parse(r.buf.toString());

test.before(async () => {
  await seedClientPortal();
  projectId = (await db.get("SELECT id FROM projects WHERE code = 'PRJ-MNR-01'")).id;
  const u = await db.run(`INSERT INTO users (username, password_hash, full_name, role, permissions, allowed_projects, status)
    VALUES ('ipc-accountant', 'unused', 'محاسب المشاريع', 'accountant', ?, '["*"]', 'active')`, [JSON.stringify(['projects:view', 'projects:edit', 'projects:create', 'projects:cancel'])]);
  staffToken = jwt.sign({ id: Number(u.lastInsertRowid) }, JWT_SECRET);
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  base = `http://localhost:${server.address().port}`;
  const login = await fetch(`${base}/api/client-portal/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'client@manara.com', password: 'Client@123456' }) }).then(r => r.json());
  clientToken = (await fetch(`${base}/api/client-portal/auth/verify-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tempToken: login.tempToken, otp: '123456', email: 'client@manara.com' }) }).then(r => r.json())).token;
});
test.after(async () => { if (server) await new Promise(r => server.close(r)); });

let invoiceId, billId;

test('an IPC is issued with a PDF and an Excel file attached', async () => {
  const r = await staff(`/api/project-hub/${projectId}/invoices`, 'POST', {
    invoice_no: 'IPC-ATT-01', current_gross_amount: 3885000, net_amount: 3108000, date: '2026-12-03',
    period_from: '2026-12-01', period_to: '2026-12-03',
    items: [
      { item_no: 'FIN-01', description: 'لياسة الجدران', unit: 'م2', contract_qty: 100, previous_qty: 10,
        current_qty: 20, cumulative_qty: 30, unit_rate: 20000, current_amount: 400000,
        cumulative_amount: 600000, completion_pct: 30, internal_cost: 123 },
      { item_no: 'FIN-02', description: 'دهان الأسقف', unit: 'م2', contract_qty: 100, previous_qty: 10,
        current_qty: 50, cumulative_qty: 63, unit_rate: 69000, current_amount: 3485000,
        cumulative_amount: 4347000, completion_pct: 63 }
    ],
    attachments: [{ name: 'مستخلص-1-موقع.pdf', content_base64: pdf.toString('base64') }, { name: 'كشف-الحصر.xlsx', content_base64: xlsx.toString('base64') }]
  });
  assert.equal(r.status, 200, r.buf.toString());
  const body = json(r);
  invoiceId = body.data.id;
  assert.deepEqual(body.data.attachments.map(a => a.mime_type), ['application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
  billId = (await db.get("SELECT id FROM bills WHERE bill_no = 'IPC-ATT-01' AND project_id = ?", [projectId])).id;
});

test('unsupported or disguised files are refused and no invoice is created', async () => {
  const before = (await db.get('SELECT COUNT(*) n FROM project_invoices')).n;
  for (const file of [{ name: 'virus.exe', content_base64: Buffer.from('MZ').toString('base64') }, { name: 'fake.pdf', content_base64: Buffer.from('not a pdf').toString('base64') }]) {
    const r = await staff(`/api/project-hub/${projectId}/invoices`, 'POST', { invoice_no: 'IPC-BAD', current_gross_amount: 10, net_amount: 10, attachments: [file] });
    assert.equal(r.status, 400, file.name);
  }
  assert.equal((await db.get('SELECT COUNT(*) n FROM project_invoices')).n, before);
});

test('staff see the files in the IPC details, download them, and can attach more later', async () => {
  const details = json(await staff(`/api/project-hub/${projectId}/invoices/${invoiceId}`));
  assert.equal(details.data.attachments.length, 2);
  const dl = await staff(`/api/project-hub/${projectId}/invoices/${invoiceId}/attachments/${details.data.attachments[0].id}`);
  assert.equal(dl.status, 200);
  assert.ok(dl.buf.equals(pdf));
  assert.match(dl.headers.get('content-disposition'), /attachment/);
  const more = await staff(`/api/project-hub/${projectId}/invoices/${invoiceId}/attachments`, 'POST', { attachments: [{ name: 'نسخة-موقعة.pdf', content_base64: pdf.toString('base64') }] });
  assert.equal(more.status, 200, more.buf.toString());
  assert.equal(json(more).data.length, 3);
});

test('the client sees and downloads the files of their invoice only', async () => {
  const ws = await fetch(`${base}/api/client-portal/projects/${projectId}/workspace`, { headers: { Authorization: `Bearer ${clientToken}` } }).then(r => r.json());
  const inv = ws.invoices.find(i => i.bill_no === 'IPC-ATT-01');
  assert.equal(inv.attachments.length, 3);
  assert.ok(!('content_base64' in inv.attachments[0]));
  const r = await fetch(`${base}/api/client-portal/invoices/${billId}/attachments/${inv.attachments[1].id}`, { headers: { Authorization: `Bearer ${clientToken}` } });
  assert.equal(r.status, 200);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(xlsx));
  // ملف مستخلص آخر لا يُفتح عبر رقم مستخلص لا يخصه
  const other = await db.run("INSERT INTO bills (bill_no, project_id, client_id, amount, net_amount, date) VALUES ('IPC-OTHER', ?, ?, 1, 1, '2026-12-01')", [projectId, inv.client_id || (await db.get('SELECT client_id FROM bills WHERE id = ?', [billId])).client_id]);
  const wrong = await fetch(`${base}/api/client-portal/invoices/${Number(other.lastInsertRowid)}/attachments/${inv.attachments[1].id}`, { headers: { Authorization: `Bearer ${clientToken}` } });
  assert.equal(wrong.status, 404);
});

test('client PDF data uses the issued work lines and flags discrepancies without exposing internal fields', async () => {
  const headers = { Authorization: `Bearer ${clientToken}` };
  const endpoint = `${base}/api/client-portal/invoices/${billId}/work-items`;
  const r = await fetch(endpoint, { headers });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const detail = await r.json();
  assert.equal(detail.period_from, '2026-12-01');
  assert.equal(detail.items_total, 3885000);
  assert.equal(detail.total_matches, true);
  assert.deepEqual(detail.items.map(item => item.item_no), ['FIN-01', 'FIN-02']);
  assert.deepEqual(detail.items[0].checks, []);
  assert.equal(Object.hasOwn(detail.items[0], 'internal_cost'), false);
  assert.equal(detail.items[1].checks.length, 2);
  assert.equal((await fetch(endpoint)).status, 401);
  const otherClient = await db.run("INSERT INTO clients (name) VALUES ('عميل خارج نطاق الاختبار')");
  const otherProject = await db.run("INSERT INTO projects (code, name, client_id) VALUES ('PRJ-IPC-OUT', 'مشروع مستقل', ?)", [otherClient.lastInsertRowid]);
  const otherBill = await db.run("INSERT INTO bills (bill_no, project_id, client_id, amount, net_amount, date) VALUES ('IPC-OUT-01', ?, ?, 10, 10, '2026-12-03')",
    [otherProject.lastInsertRowid, otherClient.lastInsertRowid]);
  assert.equal((await fetch(`${base}/api/client-portal/invoices/${otherBill.lastInsertRowid}/work-items`, { headers })).status, 404);
});

test('deleting the IPC removes its files', async () => {
  const r = await fetch(`${base}/api/project-hub/${projectId}/invoices/${invoiceId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${staffToken}` } });
  assert.equal(r.status, 200);
  assert.equal((await db.get("SELECT COUNT(*) n FROM supporting_documents WHERE entity_type = 'project_invoice' AND entity_id = ?", [invoiceId])).n, 0);
});
