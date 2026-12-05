/**
 * اختبارات الأمان والوظائف لبوابة وتطبيق العملاء (Client Portal Test Suite)
 * لنظام شركة رواسي عدن للهندسة والمقاولات
 * المبدأ الحاكم: Deny by Default وعزل البيانات
 */

const test = require('node:test');
const assert = require('node:assert');
const app = require('../server/server');
const seedClientPortal = require('../scripts/seed_client_portal');

let server;
let baseUrl = 'http://localhost:5050';
let authToken = '';
let seededProjectId = null;

test.before(async () => {
  // 1. تهيئة بيانات الاختبار الأولى
  await seedClientPortal();

  // 2. تشغيل خادم الاختبار على المنفذ 5050
  await new Promise((resolve) => {
    server = app.listen(5050, () => {
      console.log('🚀 Test Server listening on http://localhost:5050');
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('1. Client Auth: Login with valid credentials and receive OTP challenge', async () => {
  const loginRes = await fetch(`${baseUrl}/api/client-portal/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'client@manara.com',
      password: 'Client@123456'
    })
  });

  assert.strictEqual(loginRes.status, 200);
  const data = await loginRes.json();
  assert.strictEqual(data.success, true);
  assert.strictEqual(data.requireOtp, true);
  assert.ok(data.tempToken, 'Should return tempToken for OTP verification');

  // التحقق من الـ OTP
  const verifyRes = await fetch(`${baseUrl}/api/client-portal/auth/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tempToken: data.tempToken,
      otp: '123456',
      email: 'client@manara.com'
    })
  });

  assert.strictEqual(verifyRes.status, 200);
  const verifyData = await verifyRes.json();
  assert.strictEqual(verifyData.success, true);
  assert.ok(verifyData.token, 'Should return 30-day JWT session token');
  assert.strictEqual(verifyData.user.role, 'owner');
  authToken = verifyData.token;
});

test('2. Security (Deny by Default): Verify internal financial metrics are NEVER leaked in Dashboard', async () => {
  const res = await fetch(`${baseUrl}/api/client-portal/dashboard`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  });

  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.success, true);

  // التأكد من عدم وجود أي من حقول التكلفة الفعلية أو أرباح الشركة أو الموردين
  const rawString = JSON.stringify(body);
  assert.strictEqual(rawString.includes('actual_cost'), false, 'actual_cost must NEVER appear in client dashboard');
  assert.strictEqual(rawString.includes('actual_profit'), false, 'actual_profit must NEVER appear in client dashboard');
  assert.strictEqual(rawString.includes('expected_profit'), false, 'expected_profit must NEVER appear in client dashboard');
  assert.strictEqual(rawString.includes('supplier'), false, 'supplier details must NEVER appear in client dashboard');
});

test('3. Security (Deny by Default): Verify Project Details never leaks actual cost or internal profit', async () => {
  const listRes = await fetch(`${baseUrl}/api/client-portal/projects`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  });
  const listData = await listRes.json();
  assert.strictEqual(listData.success, true);
  assert.ok(listData.projects.length > 0, 'Client should have assigned projects');
  
  seededProjectId = listData.projects[0].id;

  const res = await fetch(`${baseUrl}/api/client-portal/projects/${seededProjectId}`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  });

  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.success, true);

  const rawString = JSON.stringify(body.project);
  assert.strictEqual(rawString.includes('actual_cost'), false, 'actual_cost must NOT be exposed in project details');
  assert.strictEqual(rawString.includes('actual_profit'), false, 'actual_profit must NOT be exposed in project details');
  assert.strictEqual(rawString.includes('expected_profit'), false, 'expected_profit must NOT be exposed in project details');
});

test('4. Security (Tenant Isolation): Reject access to non-existent or other clients projects', async () => {
  const res = await fetch(`${baseUrl}/api/client-portal/projects/999999`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  });

  assert.strictEqual(res.status === 403 || res.status === 404, true);
  const body = await res.json();
  assert.strictEqual(body.success, false);
});

test('4b. Project workspace: all sections in one response, no internal costs, owner-only letters', async () => {
  const db = require('../server/database/db');
  await db.run(`INSERT INTO project_wbs_activities (project_id, wbs_code, name, weight, planned_start, planned_finish, percent_complete)
                VALUES (?, '1', 'الأعمال التمهيدية', 1, '2026-01-01', '2026-02-01', 100)`, [seededProjectId]);
  await db.run(`INSERT INTO project_weekly_reports (project_id, report_no, week_no, date_from, date_to, planned_progress_pct, actual_progress_pct, achievements_summary)
                VALUES (?, 'WR-TEST-1', 1, '2026-11-01', '2026-11-07', 25, 23, 'صب أعمدة الدور الأول')`, [seededProjectId]);
  await db.run(`INSERT INTO project_correspondence (project_id, ref_no, direction, subject, date, summary_body)
                VALUES (?, 'OUT-OWNER-1', 'صادر إلى المالك', 'طلب اعتماد مستخلص', '2026-11-20', 'نص الخطاب')`, [seededProjectId]);
  await db.run(`INSERT INTO project_correspondence (project_id, ref_no, direction, subject, date, summary_body)
                VALUES (?, 'OUT-CONSULT-1', 'صادر إلى الاستشاري', 'خطاب داخلي للاستشاري', '2026-11-21', 'لا يظهر للعميل')`, [seededProjectId]);
  await db.run(`INSERT INTO project_change_orders (project_id, change_no, title, request_date, amount, status)
                VALUES (?, 'CO-DRAFT-1', 'أمر تغيير مسودة', '2026-11-01', 5000, 'مسودة')`, [seededProjectId]);

  const res = await fetch(`${baseUrl}/api/client-portal/projects/${seededProjectId}/workspace`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  });
  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.success, true);

  for (const key of ['project', 'permissions', 'finance', 'documents', 'reports', 'correspondence', 'updates']) {
    assert.ok(key in body, `workspace must include ${key}`);
  }
  assert.ok(body.phases.some(p => p.name === 'الأعمال التمهيدية' && p.actual_pct === 100 && p.planned_pct === 100));
  assert.strictEqual(body.progress.planned_pct, 25, 'planned progress comes from the latest weekly report');
  assert.ok(body.reports.weekly.some(r => r.report_no === 'WR-TEST-1'));
  assert.ok(body.correspondence.letters.some(l => l.ref_no === 'OUT-OWNER-1'));
  assert.ok(!body.correspondence.letters.some(l => l.ref_no === 'OUT-CONSULT-1'), 'consultant letters stay internal');
  assert.ok(!body.change_orders.some(c => c.change_no === 'CO-DRAFT-1'), 'only approved change orders are shown');
  assert.ok(typeof body.finance.contract_value === 'number');

  const raw = JSON.stringify(body);
  for (const field of ['actual_cost', 'estimated_cost', 'actual_profit', 'expected_profit', 'planned_cost', 'supplier']) {
    assert.strictEqual(raw.includes(field), false, `${field} must never appear in the client workspace`);
  }

  const other = await fetch(`${baseUrl}/api/client-portal/projects/999999/workspace`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  });
  assert.ok(other.status === 403 || other.status === 404);
});

test('5. Invoices: Fetch and approve an invoice with notes', async () => {
  const listRes = await fetch(`${baseUrl}/api/client-portal/invoices`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  });

  assert.strictEqual(listRes.status, 200);
  const listData = await listRes.json();
  assert.strictEqual(listData.success, true);
  assert.ok(listData.invoices.length > 0, 'Should have at least 1 invoice');

  const pendingInv = listData.invoices.find(i => i.client_approval_status === 'pending') || listData.invoices[0];

  const approveRes = await fetch(`${baseUrl}/api/client-portal/invoices/${pendingInv.id}/approve`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authToken}`
    },
    body: JSON.stringify({
      decision: 'approved',
      notes: 'تمت المراجعة الهندسية واعتماد المستخلص'
    })
  });

  assert.strictEqual(approveRes.status, 200);
  const approveData = await approveRes.json();
  assert.strictEqual(approveData.success, true);
  assert.strictEqual(approveData.decision, 'approved');
});

test('6. Messages: Send a new message to management', async () => {
  const res = await fetch(`${baseUrl}/api/client-portal/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authToken}`
    },
    body: JSON.stringify({
      project_id: seededProjectId || 1,
      subject: 'استفسار فني للاختبار',
      priority: 'high',
      body: 'هذه رسالة اختبارية للتحقق من تكامل واجهة مراسلات العميل'
    })
  });

  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.success, true);
  assert.ok(body.message_id);
});

test('7. Notifications: Fetch notifications and mark as read', async () => {
  const res = await fetch(`${baseUrl}/api/client-portal/notifications`, {
    headers: { 'Authorization': `Bearer ${authToken}` }
  });

  assert.strictEqual(res.status, 200);
  const body = await res.json();
  assert.strictEqual(body.success, true);
  assert.ok(Array.isArray(body.notifications));

  if (body.notifications.length > 0) {
    const firstNotif = body.notifications[0];
    const readRes = await fetch(`${baseUrl}/api/client-portal/notifications/${firstNotif.id}/read`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${authToken}` }
    });
    assert.strictEqual(readRes.status, 200);
  }
});
