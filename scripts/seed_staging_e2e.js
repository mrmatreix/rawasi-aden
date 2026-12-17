#!/usr/bin/env node
'use strict';
/**
 * حسابات ومشروع اختبار شامل على بيئة staging فقط (End-to-End)
 *
 * يعمل عند الإقلاع فقط إذا كان NODE_ENV=staging وضُبط E2E_SEED_PASSWORD (12 حرفاً على الأقل).
 * ينشئ أو يحدّث (بلا تكرار):
 *   - عميل اختبار + مستخدم بوابة e2e-client@rawasi.test (مالك الحساب، دون OTP)
 *   - مشروع PRJ-E2E-BOQ مربوط بالعميل، نسبته المسجلة 10%
 *   - موظفان: e2e-engineer (عرض وتعديل) و e2e-manager (عرض وتعديل واعتماد)، نطاقهما هذا المشروع فقط
 * كلها بكلمة المرور نفسها من المتغير. لا يمس أي بيانات أخرى. احذف المتغير بعد الاختبار.
 */
const bcrypt = require('bcryptjs');

async function main() {
  if (process.env.NODE_ENV !== 'staging') throw new Error('seed_staging_e2e runs on staging only');
  const password = process.env.E2E_SEED_PASSWORD || '';
  if (password.length < 12) throw new Error('E2E_SEED_PASSWORD must be at least 12 characters');
  const db = require('../server/database/db');
  await db.ready;
  if (db.initializeDatabase) await db.initializeDatabase();
  const hash = bcrypt.hashSync(password, 10);

  let client = await db.get("SELECT id FROM clients WHERE email = 'e2e-client-company@rawasi.test'");
  if (!client) {
    const r = await db.run("INSERT INTO clients (name, company, email, notes) VALUES ('عميل اختبار بنود الأعمال (E2E)', 'اختبار', 'e2e-client-company@rawasi.test', 'حساب اختبار شامل على staging — يمكن حذفه')");
    client = { id: Number(r.lastInsertRowid) };
  }

  let project = await db.get("SELECT id FROM projects WHERE code = 'PRJ-E2E-BOQ'");
  if (!project) {
    const r = await db.run(`INSERT INTO projects (code, name, client_id, contract_value, progress_percentage, status, start_date, end_date, notes)
      VALUES ('PRJ-E2E-BOQ', 'مشروع اختبار بنود الأعمال (E2E)', ?, 0, 10, 'active', '2026-09-01', '2027-06-30', 'مشروع اختبار شامل على staging — يمكن حذفه')`, [client.id]);
    project = { id: Number(r.lastInsertRowid) };
  }

  const clientUser = await db.get("SELECT id FROM client_users WHERE email = 'e2e-client@rawasi.test'");
  if (clientUser) {
    await db.run("UPDATE client_users SET password_hash = ?, status = 'active', two_factor_enabled = 0, client_id = ? WHERE id = ?", [hash, client.id, clientUser.id]);
  } else {
    await db.run(`INSERT INTO client_users (client_id, email, password_hash, full_name, role, status, two_factor_enabled, created_at)
      VALUES (?, 'e2e-client@rawasi.test', ?, 'عميل الاختبار', 'owner', 'active', 0, CURRENT_TIMESTAMP)`, [client.id, hash]);
  }

  const scope = JSON.stringify([String(project.id)]);
  for (const [username, fullName, perms] of [
    ['e2e-engineer', 'مهندس موقع (اختبار)', ['projects:view', 'projects:edit']],
    ['e2e-manager', 'مدير مشروع (اختبار)', ['projects:view', 'projects:edit', 'projects:create', 'projects:approve']]
  ]) {
    const existing = await db.get('SELECT id FROM users WHERE username = ?', [username]);
    if (existing) {
      await db.run("UPDATE users SET password_hash = ?, permissions = ?, allowed_projects = ?, status = 'active', two_factor_enabled = 0 WHERE id = ?",
        [hash, JSON.stringify(perms), scope, existing.id]);
    } else {
      await db.run(`INSERT INTO users (username, password_hash, full_name, role, permissions, allowed_projects, status, two_factor_enabled)
        VALUES (?, ?, ?, 'engineer', ?, ?, 'active', 0)`, [username, hash, fullName, JSON.stringify(perms), scope]);
    }
  }
  console.log(`E2E staging accounts ready (project ${project.id}, client ${client.id})`);
  if (db.closeDatabase) await db.closeDatabase();
}

main().catch(err => { console.error('E2E seed failed:', err.message); process.exit(1); });
