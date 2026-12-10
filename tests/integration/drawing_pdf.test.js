/**
 * استيراد ملف المخطط الهندسي PDF: حفظه مع المخطط، عرضه، استبداله، إزالته، وتنزيله من تطبيق العميل
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const app = require('../../server/server');
const db = require('../../server/database/db');
const seedClientPortal = require('../../scripts/seed_client_portal');
const { JWT_SECRET } = require('../../server/middleware/security');

let server, base, projectId, staffToken, clientToken, drawingId;
const pdfA = Buffer.from('%PDF-1.4\n% STR-01 Rev 0\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const pdfB = Buffer.from('%PDF-1.4\n% STR-01 Rev 1\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

const staff = async (route, method = 'GET', body) => {
  const r = await fetch(base + route, { method, headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, headers: r.headers, buf: Buffer.from(await r.arrayBuffer()) };
};
const json = r => JSON.parse(r.buf.toString());
const client = route => fetch(base + route, { headers: { Authorization: `Bearer ${clientToken}` } });
const docCount = id => db.get("SELECT COUNT(*) n FROM supporting_documents WHERE entity_type = 'drawing' AND entity_id = ?", [id]).then(r => Number(r.n));

test.before(async () => {
  await seedClientPortal();
  projectId = (await db.get("SELECT id FROM projects WHERE code = 'PRJ-MNR-01'")).id;
  const u = await db.run(`INSERT INTO users (username, password_hash, full_name, role, permissions, allowed_projects, status)
    VALUES ('dwg-engineer', 'unused', 'مهندس المكتب الفني', 'engineer', ?, '["*"]', 'active')`,
  [JSON.stringify(['projects:view', 'projects:edit', 'projects:create', 'projects:approve', 'projects:cancel'])]);
  staffToken = jwt.sign({ id: Number(u.lastInsertRowid) }, JWT_SECRET);
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  base = `http://localhost:${server.address().port}`;
  const login = await fetch(`${base}/api/client-portal/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'client@manara.com', password: 'Client@123456' }) }).then(r => r.json());
  clientToken = (await fetch(`${base}/api/client-portal/auth/verify-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tempToken: login.tempToken, otp: '123456', email: 'client@manara.com' }) }).then(r => r.json())).token;
});
test.after(async () => { if (server) await new Promise(r => server.close(r)); });

test('a drawing is added with its PDF and the file name is filled from the PDF', async () => {
  const r = await staff(`/api/project-hub/${projectId}/drawings`, 'POST', {
    drawing_no: 'STR-PDF-01', title: 'مخطط القواعد والميد الأرضية', category: 'إنشائي', status: 'معتمد',
    pdf: { name: 'مخطط-القواعد.pdf', content_base64: pdfA.toString('base64') }
  });
  assert.equal(r.status, 200, r.buf.toString());
  const d = json(r).data;
  drawingId = d.id;
  assert.ok(d.pdf_doc_id);
  assert.equal(d.file_name, 'مخطط-القواعد.pdf');
  assert.equal(await docCount(drawingId), 1);
});

test('only real PDFs are accepted and nothing is saved on refusal', async () => {
  const before = (await db.get('SELECT COUNT(*) n FROM project_drawings')).n;
  for (const pdf of [{ name: 'plan.xlsx', content_base64: Buffer.from('PK').toString('base64') }, { name: 'fake.pdf', content_base64: Buffer.from('not a pdf').toString('base64') }, { name: 'photo.png', content_base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]).toString('base64') }]) {
    const r = await staff(`/api/project-hub/${projectId}/drawings`, 'POST', { drawing_no: 'BAD', title: 'x', pdf });
    assert.equal(r.status, 400, pdf.name);
  }
  assert.equal((await db.get('SELECT COUNT(*) n FROM project_drawings')).n, before);
});

test('staff open the PDF inline, see it in the list, and a new revision replaces the old file', async () => {
  const view = await staff(`/api/project-hub/${projectId}/drawings/${drawingId}/file`);
  assert.equal(view.status, 200);
  assert.equal(view.headers.get('content-type'), 'application/pdf');
  assert.match(view.headers.get('content-disposition'), /^inline/);
  assert.ok(view.buf.equals(pdfA));
  const dl = await staff(`/api/project-hub/${projectId}/drawings/${drawingId}/file?download=1`);
  assert.match(dl.headers.get('content-disposition'), /^attachment/);

  const list = json(await staff(`/api/project-hub/${projectId}/overview`)).data.drawings;
  assert.ok(list.find(d => d.id === drawingId).pdf_doc_id);

  const up = await staff(`/api/project-hub/${projectId}/drawings/${drawingId}`, 'PUT', { revision: 'Rev 1', pdf: { name: 'مخطط-القواعد-Rev1.pdf', content_base64: pdfB.toString('base64') } });
  assert.equal(up.status, 200, up.buf.toString());
  assert.equal(await docCount(drawingId), 1);
  assert.ok((await staff(`/api/project-hub/${projectId}/drawings/${drawingId}/file`)).buf.equals(pdfB));
  // التعديل بدون ملف لا يمس الملف الحالي
  await staff(`/api/project-hub/${projectId}/drawings/${drawingId}`, 'PUT', { notes: 'مطابق للمواصفات' });
  assert.equal(await docCount(drawingId), 1);
});

test('the client downloads the PDF of an approved drawing in their project only', async () => {
  const ws = await client(`/api/client-portal/projects/${projectId}/workspace`).then(r => r.json());
  const d = ws.documents.drawings.find(x => x.id === drawingId);
  assert.ok(d && d.pdf_doc_id);
  const r = await client(`/api/client-portal/drawings/${drawingId}/file`);
  assert.equal(r.status, 200);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(pdfB));
  // مخطط قيد المراجعة لا يُنزَّل للعميل
  await staff(`/api/project-hub/${projectId}/drawings/${drawingId}`, 'PUT', { status: 'قيد المراجعة' });
  assert.equal((await client(`/api/client-portal/drawings/${drawingId}/file`)).status, 404);
  await staff(`/api/project-hub/${projectId}/drawings/${drawingId}`, 'PUT', { status: 'معتمد' });
  // مخطط لمشروع عميل آخر
  const c2 = await db.run("INSERT INTO clients (name) VALUES ('عميل آخر')");
  const p2 = await db.run("INSERT INTO projects (code, name, client_id) VALUES ('PRJ-OTHER-DWG', 'مشروع آخر', ?)", [Number(c2.lastInsertRowid)]);
  const other = json(await staff(`/api/project-hub/${Number(p2.lastInsertRowid)}/drawings`, 'POST', { drawing_no: 'X-1', title: 'مخطط آخر', status: 'معتمد', pdf: { name: 'x.pdf', content_base64: pdfA.toString('base64') } })).data;
  assert.equal((await client(`/api/client-portal/drawings/${other.id}/file`)).status, 404);
});

test('the PDF can be removed, and deleting the drawing removes its file', async () => {
  await staff(`/api/project-hub/${projectId}/drawings/${drawingId}`, 'PUT', { remove_pdf: true });
  assert.equal(await docCount(drawingId), 0);
  assert.equal((await staff(`/api/project-hub/${projectId}/drawings/${drawingId}/file`)).status, 404);
  await staff(`/api/project-hub/${projectId}/drawings/${drawingId}`, 'PUT', { pdf: { name: 'a.pdf', content_base64: pdfA.toString('base64') } });
  const del = await staff(`/api/project-hub/${projectId}/drawings/${drawingId}`, 'DELETE');
  assert.equal(del.status, 200);
  assert.equal(await docCount(drawingId), 0);
});
