/**
 * نسبة الإنجاز وحالة العمل لكل بند من بنود الأعمال
 * المهندس يسجّل الكمية ← تبقى بانتظار الاعتماد ولا تغيّر شيئاً ← مدير المشروع يعتمد
 * ← تتحدث نسبة البند وحالته ونسبة المشروع (موزونة بالقيمة) ← يراها العميل في التطبيق.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const app = require('../../server/server');
const db = require('../../server/database/db');
const seedClientPortal = require('../../scripts/seed_client_portal');
const { JWT_SECRET } = require('../../server/middleware/security');

let server, base, projectId, engineerToken, managerToken, clientToken;
const ids = {};

async function staffUser(username, role, permissions) {
  const res = await db.run(`INSERT INTO users (username, password_hash, full_name, role, permissions, allowed_projects, status)
    VALUES (?, 'unused', ?, ?, ?, '["*"]', 'active')`, [username, username, role, JSON.stringify(permissions)]);
  return jwt.sign({ id: Number(res.lastInsertRowid) }, JWT_SECRET);
}

const call = async (token, route, method = 'GET', body) => {
  const res = await fetch(base + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() };
};
const hub = route => `/api/project-hub/${projectId}${route}`;

test.before(async () => {
  await seedClientPortal();
  projectId = (await db.get("SELECT id FROM projects WHERE code = 'PRJ-MNR-01'")).id;
  engineerToken = await staffUser('site-engineer-boq', 'engineer', ['projects:view', 'projects:edit']);
  managerToken = await staffUser('project-manager-boq', 'project_manager', ['projects:view', 'projects:edit', 'projects:approve']);
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://localhost:${server.address().port}`;

  // بندان: خرسانة قيمتها 100,000 ومباني قيمتها 30,000
  for (const [key, item] of [['concrete', { item_no: 'T-1', description: 'خرسانة الأعمدة', category: 'خرسانات', unit: 'م3', contract_qty: 100, unit_rate: 1000, planned_start: '2026-01-01', planned_finish: '2099-12-31' }],
                             ['blocks', { item_no: 'T-2', description: 'مباني البلوك', category: 'مباني', unit: 'م2', contract_qty: 50, unit_rate: 600, planned_finish: '2020-01-31' }]]) {
    const r = await call(managerToken, hub('/boq'), 'POST', item);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    ids[key] = r.body.data.id;
  }

  const login = await fetch(`${base}/api/client-portal/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'client@manara.com', password: 'Client@123456' }) }).then(r => r.json());
  const verify = await fetch(`${base}/api/client-portal/auth/verify-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tempToken: login.tempToken, otp: '123456', email: 'client@manara.com' }) }).then(r => r.json());
  clientToken = verify.token;
});

test.after(async () => { if (server) await new Promise(r => server.close(r)); });

const progress = async () => (await call(managerToken, hub('/boq/progress'))).body;
const item = (p, key) => p.items.find(i => i.id === ids[key]);

test('a new item with no executed quantity is "not started", and one past its planned finish is "delayed"', async () => {
  const p = await progress();
  assert.equal(item(p, 'concrete').work_status, 'لم يبدأ');
  assert.equal(item(p, 'blocks').work_status, 'متأخر');
  assert.equal(item(p, 'concrete').progress_pct, 0);
  // مشروع جارٍ (نسبته المسجلة 42.5%) لا تهبط نسبته إلى 0% بمجرد إضافة بنود لم يُعتمد فيها شيء بعد
  assert.equal((await db.get('SELECT progress_percentage FROM projects WHERE id = ?', [projectId])).progress_percentage, 42.5);
});

test('a site quantity waits for approval and changes nothing until then', async () => {
  const before = (await db.get('SELECT progress_percentage FROM projects WHERE id = ?', [projectId])).progress_percentage;
  const r = await call(engineerToken, hub(`/boq/${ids.concrete}/progress`), 'POST', { cumulative_qty: 60, notes: 'أعمدة الدور الأرضي' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.status, 'pending');
  assert.equal(r.body.data.quantity, 60);
  const p = await progress();
  assert.equal(item(p, 'concrete').executed_qty, 0, 'executed quantity unchanged before approval');
  assert.equal(item(p, 'concrete').pending_qty, 60);
  assert.equal(p.pending.length, 1);
  assert.equal((await db.get('SELECT progress_percentage FROM projects WHERE id = ?', [projectId])).progress_percentage, before);

  const ws = (await call(clientToken, `/api/client-portal/projects/${projectId}/workspace`)).body;
  const wi = ws.work_items.items.find(i => i.item_no === 'T-1');
  assert.equal(wi.executed_qty, 0, 'the client never sees unapproved quantities');
  assert.ok(!JSON.stringify(ws.work_items).includes('pending'));
});

test('only a user with the approve permission approves, and not their own entry', async () => {
  const entry = (await progress()).pending[0];
  const byEngineer = await call(engineerToken, hub(`/boq/progress/${entry.id}/approve`), 'POST', { decision: 'approved' });
  assert.equal(byEngineer.status, 403, 'edit permission alone cannot approve');

  const own = await call(managerToken, hub(`/boq/${ids.blocks}/progress`), 'POST', { quantity: 10 });
  const ownReview = await call(managerToken, hub(`/boq/progress/${own.body.data.id}/approve`), 'POST', { decision: 'approved' });
  assert.equal(ownReview.status, 403, 'maker cannot be the checker');
  const reject = await call(managerToken, hub(`/boq/progress/${own.body.data.id}/approve`), 'POST', { decision: 'rejected' });
  assert.equal(reject.status, 403);
});

test('approval updates the item, its status, and the project progress weighted by value', async () => {
  const entry = (await progress()).pending.find(e => e.boq_item_id === ids.concrete);
  const r = await call(managerToken, hub(`/boq/progress/${entry.id}/approve`), 'POST', { decision: 'approved' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = await progress();
  assert.equal(item(p, 'concrete').executed_qty, 60);
  assert.equal(item(p, 'concrete').progress_pct, 60);
  assert.equal(item(p, 'concrete').work_status, 'جاري التنفيذ');
  // (60% × 100,000 + 0 × 30,000) ÷ 130,000 = 46%
  assert.equal(p.summary.progress_pct, 46);
  const project = await db.get('SELECT progress_percentage FROM projects WHERE id = ?', [projectId]);
  assert.equal(project.progress_percentage, 46);
  const history = await db.get('SELECT new_percentage FROM project_progress_history WHERE project_id = ? ORDER BY id DESC LIMIT 1', [projectId]);
  assert.equal(history.new_percentage, 46);
});

test('a rejection needs a reason and leaves the quantity untouched', async () => {
  const sub = await call(engineerToken, hub(`/boq/${ids.blocks}/progress`), 'POST', { cumulative_qty: 20 });
  // يوجد 10 بانتظار الاعتماد من الاختبار السابق، فالفرق 10
  assert.equal(sub.body.data.quantity, 10);
  assert.equal((await call(managerToken, hub(`/boq/progress/${sub.body.data.id}/approve`), 'POST', { decision: 'rejected' })).status, 400);
  const r = await call(managerToken, hub(`/boq/progress/${sub.body.data.id}/approve`), 'POST', { decision: 'rejected', notes: 'القياس لا يطابق الموقع' });
  assert.equal(r.status, 200);
  assert.equal(item(await progress(), 'blocks').executed_qty, 0);
});

test('full quantity is "awaiting handover" until completion is confirmed, then "completed"', async () => {
  const sub = await call(engineerToken, hub(`/boq/${ids.concrete}/progress`), 'POST', { cumulative_qty: 100 });
  await call(managerToken, hub(`/boq/progress/${sub.body.data.id}/approve`), 'POST', { decision: 'approved' });
  assert.equal(item(await progress(), 'concrete').work_status, 'بانتظار الاستلام');
  assert.equal((await call(engineerToken, hub(`/boq/${ids.concrete}/approve-completion`), 'POST', {})).status, 403);
  assert.equal((await call(managerToken, hub(`/boq/${ids.blocks}/approve-completion`), 'POST', {})).status, 400, 'an unfinished item cannot be confirmed');
  const ok = await call(managerToken, hub(`/boq/${ids.concrete}/approve-completion`), 'POST', {});
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(item(await progress(), 'concrete').work_status, 'مكتمل');
});

test('an item on hold shows its reason to the client, and resumes when the reason is cleared', async () => {
  const held = await call(engineerToken, hub(`/boq/${ids.blocks}/hold`), 'POST', { reason: 'بانتظار اعتماد المالك لنوع البلوك' });
  assert.equal(held.status, 200);
  let ws = (await call(clientToken, `/api/client-portal/projects/${projectId}/workspace`)).body;
  let wi = ws.work_items.items.find(i => i.item_no === 'T-2');
  assert.equal(wi.status, 'متوقف');
  assert.equal(wi.hold_reason, 'بانتظار اعتماد المالك لنوع البلوك');
  const t1 = ws.work_items.items.find(i => i.item_no === 'T-1');
  assert.equal(t1.status, 'مكتمل');
  assert.equal(t1.progress_pct, 100);

  await call(engineerToken, hub(`/boq/${ids.blocks}/hold`), 'POST', { reason: '' });
  ws = (await call(clientToken, `/api/client-portal/projects/${projectId}/workspace`)).body;
  wi = ws.work_items.items.find(i => i.item_no === 'T-2');
  assert.equal(wi.status, 'متأخر');
  assert.equal(wi.hold_reason, null);
});

test('a reduction needs a reason; the item edit form cannot change executed quantity; history keeps every step', async () => {
  assert.equal((await call(engineerToken, hub(`/boq/${ids.concrete}/progress`), 'POST', { cumulative_qty: 95 })).status, 400);
  const edit = await call(managerToken, hub(`/boq/${ids.concrete}`), 'PUT', { executed_qty: 5, contract_qty: 100 });
  assert.equal(edit.status, 200);
  assert.equal(item(await progress(), 'concrete').executed_qty, 100, 'PUT ignores executed_qty');
  const history = (await call(managerToken, hub(`/boq/${ids.concrete}/progress-history`))).body.data;
  assert.equal(history.filter(h => h.status === 'approved').length, 2);
  assert.ok(history.every(h => h.entered_by_name));
});

test('a weekly report no longer overwrites the progress of a project that has a valued BOQ', async () => {
  const before = (await db.get('SELECT progress_percentage FROM projects WHERE id = ?', [projectId])).progress_percentage;
  const r = await call(managerToken, hub('/weekly-reports'), 'POST', { week_no: 9, date_from: '2026-11-01', date_to: '2026-11-07', planned_progress_pct: 50, actual_progress_pct: 12, achievements_summary: 'اختبار' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await db.get('SELECT progress_percentage FROM projects WHERE id = ?', [projectId])).progress_percentage, before);
});
