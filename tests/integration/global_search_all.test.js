/**
 * البحث الشامل في كل بيانات النظام بالكلمة، مقيّداً بصلاحيات المستخدم ونطاق مشاريعه
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const app = require('../../server/server');
const db = require('../../server/database/db');
const { JWT_SECRET } = require('../../server/middleware/security');

let server, base, admin, p1, p2;
const users = {};

async function staff(name, permissions, allowed = '["*"]') {
  const r = await db.run(`INSERT INTO users (username, password_hash, full_name, role, permissions, allowed_projects, status)
    VALUES (?, 'unused', ?, 'custom', ?, ?, 'active')`, [name, name, JSON.stringify(permissions), allowed]);
  return Number(r.lastInsertRowid);
}
async function search(userId, q) {
  const r = await fetch(`${base}/api/search?q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${jwt.sign({ id: userId }, JWT_SECRET)}` } });
  assert.equal(r.status, 200);
  return (await r.json()).results;
}
const has = (results, type, re) => results.some(r => r.type === type && re.test(r.title + ' ' + (r.subtitle || '')));

test.before(async () => {
  await db.ready;
  if (db.initializeDatabase) await db.initializeDatabase();
  admin = (await db.get("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1"))?.id
    || Number((await db.run("INSERT INTO users (username, password_hash, full_name, role, permissions, allowed_projects, status) VALUES ('srch-admin', 'unused', 'مدير', 'admin', '[\"*\"]', '[\"*\"]', 'active')")).lastInsertRowid);
  p1 = Number((await db.run("INSERT INTO projects (code, name, status) VALUES ('SRCH-A', 'مشروع برج الزهراء', 'active')")).lastInsertRowid);
  p2 = Number((await db.run("INSERT INTO projects (code, name, status) VALUES ('SRCH-B', 'مشروع مدرسة النور', 'active')")).lastInsertRowid);
  await db.run("INSERT INTO project_boq (project_id, item_no, description, unit, contract_qty, unit_rate, total_amount) VALUES (?, 'S-1', 'لياسة جبسية للأسقف المعلقة', 'م2', 10, 5, 50)", [p1]);
  await db.run("INSERT INTO project_daily_reports (project_id, report_no, date, work_performed, delays_obstacles) VALUES (?, 'DR-SRCH-1', '2026-12-01', 'صب قواعد الخزان الأرضي', 'تأخر وصول الخلاطة')", [p1]);
  await db.run("INSERT INTO project_daily_reports (project_id, report_no, date, work_performed) VALUES (?, 'DR-SRCH-2', '2026-12-01', 'صب قواعد السور الخارجي')", [p2]);
  await db.run("INSERT INTO project_weekly_reports (project_id, report_no, week_no, date_from, date_to, achievements_summary, critical_issues) VALUES (?, 'WR-SRCH-1', 3, '2026-11-24', '2026-11-30', 'إنجاز عزل الأسطح', 'نقص عمال البلاط')", [p1]);
  await db.run("INSERT INTO project_invoices (project_id, invoice_no, net_amount, date) VALUES (?, 'IPC-SRCH-77', 1000, '2026-12-01')", [p1]);
  await db.run("INSERT INTO project_correspondence (project_id, ref_no, direction, subject, date, summary_body) VALUES (?, 'OUT-SRCH-5', 'صادر إلى المالك', 'طلب تمديد مدة التنفيذ', '2026-12-01', 'بسبب الأمطار الغزيرة')", [p1]);
  await db.run("INSERT INTO project_drawings (project_id, drawing_no, title) VALUES (?, 'ARC-SRCH-9', 'واجهة المدخل الرئيسي')", [p1]);
  await db.run("INSERT INTO payments (receipt_no, type, project_id, amount, date, notes, status) VALUES ('RV-SRCH-1', 'قبض', ?, 500, '2026-12-01', 'دفعة مقدمة عن أعمال الزهراء', 'posted')", [p1]);
  await db.run("INSERT INTO payments (receipt_no, type, project_id, amount, date, notes, status) VALUES ('RV-SRCH-2', 'قبض', ?, 700, '2026-12-01', 'دفعة مقدمة عن أعمال النور', 'posted')", [p2]);
  await db.run("INSERT INTO payments (receipt_no, type, amount, date, notes, status) VALUES ('RV-SRCH-3', 'قبض', 900, '2026-12-01', 'دفعة مقدمة عامة بلا مشروع', 'posted')");
  await db.run("INSERT INTO expenses (receipt_no, expense_type, project_id, amount, date, recipient, notes, status) VALUES ('PV-SRCH-1', 'مصروفات مشاريع', ?, 300, '2026-12-01', 'ورشة الحداد سالم', 'تركيب درابزين', 'posted')", [p1]);
  await db.run("INSERT INTO journal_entries (entry_no, date, description, status, total_debit, total_credit) VALUES ('JE-SRCH-1', '2026-12-01', 'إثبات استهلاك سقالات معدنية', 'draft', 10, 10)");
  await db.run("INSERT INTO employees (employee_no, full_name, job_title) VALUES ('EMP-SRCH', 'عبدالرحمن الحضرمي', 'مساح')");
  await db.run("INSERT INTO items (code, name, unit) VALUES ('ITM-SRCH', 'أسمنت مقاوم للكبريتات', 'كيس')");

  users.scopedProjects = await staff('srch-scoped', ['projects:view'], JSON.stringify([p1]));
  users.scopedCashier = await staff('srch-cashier', ['revenues:view'], JSON.stringify([p1]));
  users.hrOnly = await staff('srch-hr', ['hr:view']);
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  base = `http://localhost:${server.address().port}`;
});
test.after(async () => { if (server) await new Promise(r => server.close(r)); });

test('admin finds any record by a word from its text, not only names', async () => {
  assert.ok(has(await search(admin, 'لياسة جبسية'), 'boq', /S-1/));
  assert.ok(has(await search(admin, 'الخلاطة'), 'daily', /DR-SRCH-1/), 'word inside obstacles');
  assert.ok(has(await search(admin, 'البلاط'), 'weekly', /WR-SRCH-1/));
  assert.ok(has(await search(admin, 'IPC-SRCH-77'), 'ipc', /IPC-SRCH-77/));
  assert.ok(has(await search(admin, 'الامطار'), 'letter', /تمديد/), 'hamza-insensitive word in body');
  assert.ok(has(await search(admin, 'المدخل'), 'drawing', /ARC-SRCH-9/));
  assert.ok(has(await search(admin, 'الزهراء'), 'receipt', /RV-SRCH-1/));
  assert.ok(has(await search(admin, 'الحداد'), 'expense', /PV-SRCH-1/));
  assert.ok(has(await search(admin, 'سقالات'), 'journal', /JE-SRCH-1/));
  assert.ok(has(await search(admin, 'الحضرمي'), 'employee', /عبدالرحمن/));
  assert.ok(has(await search(admin, 'الكبريتات'), 'item', /ITM-SRCH/));
  const r = (await search(admin, 'الخلاطة')).find(x => x.type === 'daily');
  assert.deepEqual(r.open, { kind: 'projectHub', project_id: p1, tab: 'daily-reports' });
});

test('a user limited to one project finds that project\'s records only, and nothing outside their permissions', async () => {
  const res = await search(users.scopedProjects, 'صب قواعد');
  assert.ok(has(res, 'daily', /DR-SRCH-1/));
  assert.ok(!has(res, 'daily', /DR-SRCH-2/), 'other project report must stay hidden');
  assert.equal((await search(users.scopedProjects, 'الزهراء')).filter(r => r.type === 'receipt').length, 0, 'no revenues permission');
  assert.equal((await search(users.scopedProjects, 'سقالات')).length, 0, 'no accounting permission');
});

test('a cashier limited to one project sees that project\'s receipts but not others or unassigned ones', async () => {
  const res = await search(users.scopedCashier, 'دفعة مقدمة');
  const nos = res.filter(r => r.type === 'receipt').map(r => r.title);
  assert.ok(nos.some(t => t.includes('RV-SRCH-1')));
  assert.ok(!nos.some(t => t.includes('RV-SRCH-2')));
  assert.ok(!nos.some(t => t.includes('RV-SRCH-3')));
  assert.ok(!res.some(r => r.type === 'daily'), 'no projects permission');
});

test('HR-only users find employees and nothing else', async () => {
  assert.ok(has(await search(users.hrOnly, 'مساح'), 'employee', /الحضرمي/));
  assert.equal((await search(users.hrOnly, 'الزهراء')).length, 0);
});
