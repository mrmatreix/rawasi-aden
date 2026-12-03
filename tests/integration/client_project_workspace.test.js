/**
 * تطبيق العملاء: عميل لديه عدة مشاريع يصل إلى كل بيانات كل مشروع على حدة
 * (العقد، المستخلصات، الدفعات، التقارير اليومية والأسبوعية، نسبة الإنجاز، المراحل، المستندات، المراسلات)
 * ولا تختلط بيانات مشروع بآخر ولا تظهر مشاريع عميل آخر.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const app = require('../../server/server');
const db = require('../../server/database/db');
const seedClientPortal = require('../../scripts/seed_client_portal');

let server;
let base;
const ids = {};

async function login(email, password) {
  const res = await fetch(`${base}/api/client-portal/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password })
  });
  const data = await res.json();
  assert.equal(data.success, true, data.message);
  if (!data.requireOtp) return data.token;
  const v = await fetch(`${base}/api/client-portal/auth/verify-otp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tempToken: data.tempToken, otp: '123456', email })
  });
  const vd = await v.json();
  assert.equal(vd.success, true, vd.message);
  return vd.token;
}

const get = async (token, path) => {
  const res = await fetch(`${base}/api/client-portal${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json() };
};

async function seedProjectData(projectId, clientId, tag, progress) {
  await db.run(`INSERT INTO project_contracts (project_id, client_id, contract_no, title, contract_date, start_date, end_date, duration_days, contract_value, retention_pct)
                VALUES (?, ?, ?, ?, '2026-01-01', '2026-01-10', '2026-12-31', 355, 1000000, 5)`, [projectId, clientId, `CON-${tag}`, `عقد ${tag}`]);
  await db.run(`INSERT INTO bills (bill_no, bill_type, project_id, client_id, amount, gross_amount, net_amount, paid_amount, remaining_amount, status, client_approval_status, date)
                VALUES (?, 'مستخلص جاري', ?, ?, 230000, 230000, 230000, 100000, 130000, 'معتمد', 'pending', '2026-11-01')`, [`IPC-${tag}`, projectId, clientId]);
  await db.run(`INSERT INTO payments (receipt_no, type, client_id, project_id, amount, currency, payment_method, status, date)
                VALUES (?, 'قبض', ?, ?, 100000, 'ر.ي', 'تحويل بنكي', 'posted', '2026-11-05')`, [`REC-${tag}`, clientId, projectId]);
  await db.run(`INSERT INTO project_daily_reports (project_id, report_no, date, work_performed, status)
                VALUES (?, ?, '2026-11-20', ?, 'معتمد')`, [projectId, `DR-${tag}`, `أعمال يومية ${tag}`]);
  await db.run(`INSERT INTO project_weekly_reports (project_id, report_no, week_no, date_from, date_to, planned_progress_pct, actual_progress_pct, achievements_summary)
                VALUES (?, ?, 1, '2026-11-01', '2026-11-07', 30, ?, ?)`, [projectId, `WR-${tag}`, progress, `إنجازات ${tag}`]);
  await db.run(`INSERT INTO project_wbs_activities (project_id, wbs_code, name, weight, planned_start, planned_finish, percent_complete)
                VALUES (?, '1', ?, 1, '2026-01-10', '2026-06-30', ?)`, [projectId, `مرحلة ${tag}`, progress]);
  await db.run(`INSERT INTO project_drawings (project_id, drawing_no, title, category, status) VALUES (?, ?, ?, 'معماري', 'معتمد')`, [projectId, `DWG-${tag}`, `مخطط ${tag}`]);
  await db.run(`INSERT INTO project_correspondence (project_id, ref_no, direction, subject, date, summary_body)
                VALUES (?, ?, 'وارد من المالك', ?, '2026-11-10', 'نص')`, [projectId, `LTR-${tag}`, `خطاب ${tag}`]);
  await db.run('UPDATE projects SET progress_percentage = ? WHERE id = ?', [progress, projectId]);
}

test.before(async () => {
  await seedClientPortal();
  const client = await db.get("SELECT id FROM clients WHERE email = 'contact@manara.com'");
  ids.client = client.id;
  ids.a = (await db.get("SELECT id FROM projects WHERE code = 'PRJ-MNR-01'")).id;

  const b = await db.run(`INSERT INTO projects (code, name, client_id, contract_value, progress_percentage, status, start_date, end_date)
                          VALUES ('PRJ-WS-B', 'مشروع بنك عدن الإسلامي', ?, 1000000, 0, 'active', '2026-08-01', '2027-03-30')`, [ids.client]);
  ids.b = b.lastID || b.lastInsertRowid;

  const other = await db.run(`INSERT INTO clients (name, email) VALUES ('عميل آخر', 'other-ws@example.com')`);
  const c = await db.run(`INSERT INTO projects (code, name, client_id, contract_value, status) VALUES ('PRJ-WS-C', 'مشروع عميل آخر', ?, 5000, 'active')`, [other.lastID || other.lastInsertRowid]);
  ids.c = c.lastID || c.lastInsertRowid;

  await seedProjectData(ids.a, ids.client, 'A', 43);
  await seedProjectData(ids.b, ids.client, 'B', 23);

  // مستخدم ثانٍ لدى نفس العميل (ليس المالك) له المشروع A فقط ولا يرى الدفعات
  const hash = bcrypt.hashSync('Member@123456', 10);
  const m = await db.run(`INSERT INTO client_users (client_id, email, password_hash, full_name, role, status, two_factor_enabled, two_factor_pin)
                          VALUES (?, 'member-ws@manara.com', ?, 'مهندس المالك', 'viewer', 'active', 1, '123456')`, [ids.client, hash]);
  await db.run(`INSERT INTO client_project_access (client_user_id, project_id, can_view_progress, can_view_invoices, can_view_payments, can_view_reports, can_view_drawings, can_approve_invoices, can_send_messages, granted_by)
                VALUES (?, ?, 1, 1, 0, 1, 1, 0, 0, 1)`, [m.lastID || m.lastInsertRowid, ids.a]);

  await new Promise(resolve => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}`; resolve(); }); });
});

test.after(async () => { if (server) await new Promise(r => server.close(r)); });

test('owner sees all of their projects, each with its own progress, and never another client\'s project', async () => {
  const token = await login('client@manara.com', 'Client@123456');
  const { body } = await get(token, '/projects');
  const codes = body.projects.map(p => p.code);
  assert.ok(codes.includes('PRJ-MNR-01') && codes.includes('PRJ-WS-B'));
  assert.ok(!codes.includes('PRJ-WS-C'));
  // مشروع له أكثر من عقد (عقد + ملحق) يظهر مرة واحدة فقط
  assert.equal(new Set(codes).size, codes.length, `duplicate projects in list: ${codes.join(', ')}`);
  assert.equal(body.projects.find(p => p.code === 'PRJ-MNR-01').progress_percentage, 43);
  assert.equal(body.projects.find(p => p.code === 'PRJ-WS-B').progress_percentage, 23);
});

for (const [key, tag, other, progress] of [['a', 'A', 'B', 43], ['b', 'B', 'A', 23]]) {
  test(`project ${tag}: contract, invoices, payments, daily/weekly reports, progress, phases, drawings and letters belong to ${tag} only`, async () => {
    const token = await login('client@manara.com', 'Client@123456');
    const { status, body: ws } = await get(token, `/projects/${ids[key]}/workspace`);
    assert.equal(status, 200);

    assert.equal(ws.contract.contract_no, `CON-${tag}`, 'contract');
    assert.ok(ws.invoices.some(i => i.bill_no === `IPC-${tag}`), 'invoice');
    assert.ok(ws.payments.some(p => p.receipt_no === `REC-${tag}`), 'payment');
    assert.ok(ws.reports.daily.some(r => r.report_no === `DR-${tag}`), 'daily report');
    assert.ok(ws.reports.weekly.some(r => r.report_no === `WR-${tag}`), 'weekly report');
    assert.equal(ws.progress.actual_pct, progress, 'progress');
    assert.ok(ws.phases.some(p => p.name === `مرحلة ${tag}`), 'phase');
    assert.ok(ws.documents.drawings.some(d => d.drawing_no === `DWG-${tag}`), 'drawing');
    assert.ok(ws.correspondence.letters.some(l => l.ref_no === `LTR-${tag}`), 'letter');
    assert.ok(ws.finance.paid > 0 && ws.finance.invoiced > 0, 'finance totals');

    const raw = JSON.stringify(ws);
    for (const foreign of [`CON-${other}`, `IPC-${other}`, `REC-${other}`, `DR-${other}`, `WR-${other}`, `DWG-${other}`, `LTR-${other}`, 'PRJ-WS-C']) {
      assert.ok(!raw.includes(foreign), `${foreign} leaked into project ${tag}`);
    }
  });
}

test('another client\'s project is refused', async () => {
  const token = await login('client@manara.com', 'Client@123456');
  const { status } = await get(token, `/projects/${ids.c}/workspace`);
  assert.ok(status === 403 || status === 404);
});

test('a non-owner user sees only the projects and sections they were granted', async () => {
  const token = await login('member-ws@manara.com', 'Member@123456');
  const list = await get(token, '/projects');
  assert.deepEqual(list.body.projects.map(p => p.code), ['PRJ-MNR-01']);
  const denied = await get(token, `/projects/${ids.b}/workspace`);
  assert.equal(denied.status, 403);
  const { body: ws } = await get(token, `/projects/${ids.a}/workspace`);
  assert.equal(ws.payments, null, 'payments hidden without can_view_payments');
  assert.equal(ws.finance.paid, null);
  assert.ok(ws.invoices.some(i => i.bill_no === 'IPC-A'));
  assert.ok(ws.reports.weekly.some(r => r.report_no === 'WR-A'));
});
