/**
 * التقرير اليومي (التاريخ، الأعمال، نسبة التقدم، العمال، المعدات، المواد، الصور، العوائق، خطة الغد)
 * والتقرير الأسبوعي (ملخص الإنجاز، المخطط مقابل الفعلي، الأعمال المتأخرة، خطة الأسبوع القادم)
 * من إدخال الموظف حتى عرضها في تطبيق العميل.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const app = require('../../server/server');
const db = require('../../server/database/db');
const seedClientPortal = require('../../scripts/seed_client_portal');
const { JWT_SECRET } = require('../../server/middleware/security');

let server, base, projectId, staffToken, clientToken, reportId;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from('fake-image-body')]);
const jpg = Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.from('jpeg-body')]);

const staff = async (route, method = 'GET', body) => {
  const r = await fetch(base + route, { method, headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, headers: r.headers, buf: Buffer.from(await r.arrayBuffer()) };
};
const json = r => JSON.parse(r.buf.toString());
const client = async route => fetch(base + '/api/client-portal' + route, { headers: { Authorization: `Bearer ${clientToken}` } });

test.before(async () => {
  await seedClientPortal();
  projectId = (await db.get("SELECT id FROM projects WHERE code = 'PRJ-MNR-01'")).id;
  const u = await db.run(`INSERT INTO users (username, password_hash, full_name, role, permissions, allowed_projects, status)
    VALUES ('site-reporter', 'unused', 'مهندس الموقع', 'engineer', ?, '["*"]', 'active')`, [JSON.stringify(['projects:view', 'projects:edit', 'projects:create', 'projects:cancel'])]);
  staffToken = jwt.sign({ id: Number(u.lastInsertRowid) }, JWT_SECRET);
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  base = `http://localhost:${server.address().port}`;
  const login = await fetch(`${base}/api/client-portal/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'client@manara.com', password: 'Client@123456' }) }).then(r => r.json());
  clientToken = (await fetch(`${base}/api/client-portal/auth/verify-otp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tempToken: login.tempToken, otp: '123456', email: 'client@manara.com' }) }).then(r => r.json())).token;
});
test.after(async () => { if (server) await new Promise(r => server.close(r)); });

test('a daily report stores all nine parts, including progress, next-day plan and site photos', async () => {
  const r = await staff(`/api/project-hub/${projectId}/daily-reports`, 'POST', {
    date: '2026-12-03', work_performed: 'صب أعمدة الدور الثاني', daily_progress_pct: 0.8, manpower_count: 22,
    equipment_summary: 'مضخة خرسانة + خلاطتان', materials_received: '40 م3 خرسانة جاهزة', delays_obstacles: 'انقطاع الكهرباء ساعتين',
    next_day_plan: 'فك شدات الدور الأول', site_photos: [{ name: 'columns.png', content_base64: png.toString('base64') }, { name: 'pump.jpg', content_base64: jpg.toString('base64') }]
  });
  assert.equal(r.status, 200, r.buf.toString());
  const d = json(r).data;
  reportId = d.id;
  assert.equal(d.daily_progress_pct, 0.8);
  assert.equal(d.next_day_plan, 'فك شدات الدور الأول');
  assert.equal(d.site_photos.length, 2);
});

test('invalid progress and non-image photos are refused before anything is saved', async () => {
  const before = (await db.get('SELECT COUNT(*) n FROM project_daily_reports')).n;
  assert.equal((await staff(`/api/project-hub/${projectId}/daily-reports`, 'POST', { work_performed: 'x', daily_progress_pct: 140 })).status, 400);
  const pdfAsPhoto = await staff(`/api/project-hub/${projectId}/daily-reports`, 'POST', { work_performed: 'x', site_photos: [{ name: 'a.pdf', content_base64: Buffer.from('%PDF-1.4').toString('base64') }] });
  assert.equal(pdfAsPhoto.status, 400);
  assert.equal((await db.get('SELECT COUNT(*) n FROM project_daily_reports')).n, before);
});

test('staff see the photos in the project and open them inline', async () => {
  const ov = json(await staff(`/api/project-hub/${projectId}/overview`)).data;
  const rep = ov.dailyReports.find(x => x.id === reportId);
  assert.equal(rep.site_photos.length, 2);
  const img = await staff(`/api/project-hub/${projectId}/daily-reports/${reportId}/photos/${rep.site_photos[0].id}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('content-disposition'), /^inline/);
  assert.ok(img.buf.equals(png));
});

test('a partial update of a daily report no longer fails on missing fields', async () => {
  const r = await staff(`/api/project-hub/${projectId}/daily-reports/${reportId}`, 'PUT', { weather: 'غائم' });
  assert.equal(r.status, 200, r.buf.toString());
  assert.equal(json(r).data.work_performed, 'صب أعمدة الدور الثاني');
});

test('a weekly report keeps achievements, planned vs actual, delayed works and next week plan', async () => {
  const r = await staff(`/api/project-hub/${projectId}/weekly-reports`, 'POST', {
    week_no: 12, date_from: '2026-11-27', date_to: '2026-12-03', planned_progress_pct: 50, actual_progress_pct: 46,
    achievements_summary: 'صب أعمدة الدور الثاني', delayed_works: 'مباني البلوك: منجز 60% وكان مخططاً انتهاؤه 2026-11-30',
    next_week_plan: 'صب سقف الدور الثاني'
  });
  assert.equal(r.status, 200, r.buf.toString());
  assert.equal(json(r).data.delayed_works, 'مباني البلوك: منجز 60% وكان مخططاً انتهاؤه 2026-11-30');
});

test('the client app gets every part of both reports and the site photos', async () => {
  const ws = await (await client(`/projects/${projectId}/workspace`)).json();
  const d = ws.reports.daily.find(x => x.id === reportId);
  for (const [k, v] of Object.entries({ date: '2026-12-03', work_performed: 'صب أعمدة الدور الثاني', daily_progress_pct: 0.8, manpower_count: 22,
    equipment_summary: 'مضخة خرسانة + خلاطتان', materials_received: '40 م3 خرسانة جاهزة', delays_obstacles: 'انقطاع الكهرباء ساعتين', next_day_plan: 'فك شدات الدور الأول' })) {
    assert.equal(d[k], v, k);
  }
  assert.equal(d.photos.length, 2);
  const photo = await client(`/daily-reports/${reportId}/photos/${d.photos[1].id}`);
  assert.equal(photo.status, 200);
  assert.ok(Buffer.from(await photo.arrayBuffer()).equals(jpg));
  const w = ws.reports.weekly.find(x => x.week_no === 12);
  assert.equal(w.planned_progress_pct, 50);
  assert.equal(w.actual_progress_pct, 46);
  assert.ok(w.delayed_works.includes('مباني البلوك'));
  assert.equal(w.next_week_plan, 'صب سقف الدور الثاني');
});

test('a photo of another report or an unapproved report is not served to the client', async () => {
  const ws = await (await client(`/projects/${projectId}/workspace`)).json();
  const photoId = ws.reports.daily.find(x => x.id === reportId).photos[0].id;
  const draft = await db.run("INSERT INTO project_daily_reports (project_id, report_no, date, work_performed, status) VALUES (?, 'DR-DRAFT', '2026-12-03', 'مسودة', 'مسودة')", [projectId]);
  assert.equal((await client(`/daily-reports/${Number(draft.lastInsertRowid)}/photos/${photoId}`)).status, 404);
  await db.run("UPDATE project_daily_reports SET status = 'مسودة' WHERE id = ?", [reportId]);
  assert.equal((await client(`/daily-reports/${reportId}/photos/${photoId}`)).status, 404);
  await db.run("UPDATE project_daily_reports SET status = 'معتمد' WHERE id = ?", [reportId]);
});

test('deleting a daily report deletes its photos', async () => {
  assert.equal((await staff(`/api/project-hub/${projectId}/daily-reports/${reportId}`, 'DELETE')).status, 200);
  assert.equal((await db.get("SELECT COUNT(*) n FROM supporting_documents WHERE entity_type = 'daily_report' AND entity_id = ?", [reportId])).n, 0);
});
