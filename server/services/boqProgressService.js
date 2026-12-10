'use strict';
/**
 * نسبة الإنجاز وحالة العمل لكل بند من بنود جدول الكميات (BOQ)
 *
 * - نسبة البند = الكمية المنفذة المعتمدة ÷ الكمية التعاقدية
 * - الحالة تُشتق من النسبة والتواريخ؛ "متوقف" فقط يضعها المهندس مع سبب
 * - نسبة المشروع = قيمة الأعمال المنفذة ÷ قيمة البنود (موزونة بقيمة كل بند)
 * - الكمية تدخل كحركة "بانتظار الاعتماد" ولا تغيّر أي نسبة قبل اعتماد مدير المشروع
 */
const db = require('../database/db');

const STATUS = {
  NOT_STARTED: 'لم يبدأ',
  IN_PROGRESS: 'جاري التنفيذ',
  AWAITING_HANDOVER: 'بانتظار الاستلام',
  COMPLETED: 'مكتمل',
  DELAYED: 'متأخر',
  ON_HOLD: 'متوقف'
};

const num = v => Number(v) || 0;
const round2 = v => Math.round(num(v) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);
const httpError = (status, message) => Object.assign(new Error(message), { statusCode: status });

function itemValue(item) {
  return num(item.total_amount) || num(item.contract_qty) * num(item.unit_rate);
}

/** نسبة إنجاز البند الحقيقية (قد تتجاوز 100 عند تجاوز الكمية) */
function itemRawPct(item) {
  const c = num(item.contract_qty);
  const e = num(item.executed_qty);
  if (c > 0) return (e / c) * 100;
  return e > 0 ? 100 : 0;
}

/** النسبة كما تُعرض: رقم صحيح بين 0 و100 */
function itemPct(item) {
  return Math.max(0, Math.min(100, Math.round(itemRawPct(item))));
}

function itemStatus(item, on = today()) {
  if (item.hold_reason && String(item.hold_reason).trim()) return STATUS.ON_HOLD;
  const raw = itemRawPct(item);
  if (raw >= 100) return item.completion_confirmed_at ? STATUS.COMPLETED : STATUS.AWAITING_HANDOVER;
  if (item.planned_finish && String(item.planned_finish).slice(0, 10) < on) return STATUS.DELAYED;
  return raw > 0 ? STATUS.IN_PROGRESS : STATUS.NOT_STARTED;
}

function decorate(item, pending = []) {
  const pendingQty = pending.filter(p => p.boq_item_id === item.id).reduce((s, p) => s + num(p.quantity), 0);
  return {
    ...item,
    progress_pct: itemPct(item),
    work_status: itemStatus(item),
    contract_value: round2(itemValue(item)),
    executed_value: round2(num(item.executed_qty) * num(item.unit_rate)),
    over_quantity: num(item.contract_qty) > 0 && num(item.executed_qty) > num(item.contract_qty)
      ? round2(num(item.executed_qty) - num(item.contract_qty)) : 0,
    pending_qty: round2(pendingQty)
  };
}

/** يجمع البنود حسب الفئة ويحسب نسبة كل فئة والمشروع موزونة بالقيمة */
function summarize(items) {
  const totalValue = items.reduce((s, i) => s + itemValue(i), 0);
  // نسبة البند محدودة بـ100 حتى لا يرفع تجاوز الكمية نسبة المشروع فوق الحقيقة
  const doneValue = items.reduce((s, i) => s + itemValue(i) * Math.min(100, itemRawPct(i)) / 100, 0);
  const byCategory = new Map();
  for (const i of items) {
    const key = i.category || 'أعمال عامة';
    if (!byCategory.has(key)) byCategory.set(key, []);
    byCategory.get(key).push(i);
  }
  const pctOf = list => {
    const v = list.reduce((s, i) => s + itemValue(i), 0);
    if (v > 0) return Math.round(list.reduce((s, i) => s + itemValue(i) * Math.min(100, itemRawPct(i)) / 100, 0) / v * 100);
    return list.length ? Math.round(list.reduce((s, i) => s + Math.min(100, itemRawPct(i)), 0) / list.length) : 0;
  };
  const statusCounts = {};
  for (const i of items) { const s = itemStatus(i); statusCounts[s] = (statusCounts[s] || 0) + 1; }
  return {
    items_count: items.length,
    total_value: round2(totalValue),
    executed_value: round2(doneValue),
    progress_pct: items.length ? pctOf(items) : null,
    status_counts: statusCounts,
    categories: [...byCategory.entries()].map(([name, list]) => ({
      name, items_count: list.length, total_value: round2(list.reduce((s, i) => s + itemValue(i), 0)), progress_pct: pctOf(list)
    }))
  };
}

async function loadItems(conn, projectId) {
  return conn.query('SELECT * FROM project_boq WHERE project_id = ? ORDER BY id ASC', [projectId]);
}

async function loadPending(conn, projectId) {
  return conn.query(`SELECT e.*, b.item_no, b.description, b.unit, b.contract_qty, b.executed_qty
    FROM boq_progress_entries e JOIN project_boq b ON b.id = e.boq_item_id
    WHERE e.project_id = ? AND e.status = 'pending' ORDER BY e.entry_date ASC, e.id ASC`, [projectId]);
}

/** كل البنود مع نسبها وحالاتها + الملخص + الحركات بانتظار الاعتماد */
async function projectProgress(projectId, conn = db) {
  const [items, pending] = await Promise.all([loadItems(conn, projectId), loadPending(conn, projectId)]);
  return { items: items.map(i => decorate(i, pending)), summary: summarize(items), pending };
}

/**
 * يعيد حساب حالات البنود ونسبة المشروع بعد أي اعتماد.
 * نسبة المشروع تُحدَّث فقط إذا كان للمشروع بنود لها قيمة، ويُسجَّل التغيير في سجل الإنجاز.
 */
async function recalcProject(tx, projectId, actorName, note) {
  const items = await loadItems(tx, projectId);
  for (const i of items) {
    const s = itemStatus(i);
    if (s !== i.status) await tx.run('UPDATE project_boq SET status = ? WHERE id = ?', [s, i.id]);
  }
  const summary = summarize(items);
  // قبل اعتماد أي كمية تبقى نسبة المشروع كما سُجلت (مشروع جارٍ أُضيف له جدول كميات لا يهبط إلى 0%)
  if (summary.total_value <= 0 || summary.executed_value <= 0) return summary;
  const project = await tx.get('SELECT progress_percentage FROM projects WHERE id = ?', [projectId]);
  const oldPct = num(project?.progress_percentage);
  const newPct = summary.progress_pct;
  if (project && Math.round(oldPct) !== newPct) {
    await tx.run('UPDATE projects SET progress_percentage = ? WHERE id = ?', [newPct, projectId]);
    await tx.run(`INSERT INTO project_progress_history (project_id, previous_percentage, new_percentage, notes, recorded_by, date)
      VALUES (?, ?, ?, ?, ?, ?)`, [projectId, oldPct, newPct, note || 'تحديث تلقائي من اعتماد كميات بنود الأعمال', actorName || 'النظام', today()]);
  }
  return summary;
}

/**
 * هل نسبة المشروع محسوبة من بنود الأعمال؟ (عندها لا تُكتب يدوياً)
 * نعم إذا كان للمشروع بنود لها قيمة واعتُمدت فيها كمية منفذة واحدة على الأقل.
 */
async function isBoqDriven(projectId, conn = db) {
  const row = await conn.get(`SELECT SUM(COALESCE(NULLIF(total_amount, 0), contract_qty * unit_rate)) AS v,
      SUM(COALESCE(executed_qty, 0) * COALESCE(unit_rate, 0)) AS done
    FROM project_boq WHERE project_id = ?`, [projectId]);
  return num(row?.v) > 0 && num(row?.done) > 0;
}

const actor = user => ({ id: user?.id || null, name: user?.full_name || user?.name || user?.username || 'مستخدم' });

/**
 * يسجّل كمية منفذة بانتظار الاعتماد. يُرسل إما quantity (كمية هذا التحديث)
 * أو cumulative_qty (إجمالي المنفذ حتى اليوم كما قاسه المهندس) فيُحسب الفرق.
 */
async function submitEntry({ projectId, itemId, quantity, cumulative_qty, entry_date, daily_report_id, notes, user }) {
  return db.transaction(async tx => {
    const item = await tx.get('SELECT * FROM project_boq WHERE id = ? AND project_id = ?', [itemId, projectId]);
    if (!item) throw httpError(404, 'البند غير موجود في هذا المشروع');
    const pending = await tx.get(`SELECT COALESCE(SUM(quantity), 0) AS q FROM boq_progress_entries WHERE boq_item_id = ? AND status = 'pending'`, [itemId]);
    const base = num(item.executed_qty) + num(pending?.q);
    let qty;
    if (cumulative_qty !== undefined && cumulative_qty !== null && cumulative_qty !== '') {
      const target = Number(cumulative_qty);
      if (!Number.isFinite(target) || target < 0) throw httpError(400, 'إجمالي الكمية المنفذة غير صالح');
      qty = round2(target - base);
    } else {
      qty = round2(quantity);
    }
    if (!Number.isFinite(qty) || qty === 0) throw httpError(400, 'لا يوجد تغيير في الكمية المنفذة');
    if (base + qty < 0) throw httpError(400, 'لا يمكن أن تصبح الكمية المنفذة أقل من صفر');
    if (qty < 0 && !(notes && String(notes).trim())) throw httpError(400, 'تخفيض الكمية المنفذة يحتاج سبباً في الملاحظات');
    const date = entry_date && /^\d{4}-\d{2}-\d{2}$/.test(String(entry_date)) ? String(entry_date) : today();
    if (date > today()) throw httpError(400, 'لا يمكن تسجيل كمية بتاريخ مستقبلي');
    let reportId = null;
    if (daily_report_id) {
      const report = await tx.get('SELECT id FROM project_daily_reports WHERE id = ? AND project_id = ?', [daily_report_id, projectId]);
      if (!report) throw httpError(400, 'التقرير اليومي المختار لا يتبع هذا المشروع');
      reportId = report.id;
    }
    const who = actor(user);
    const res = await tx.run(`INSERT INTO boq_progress_entries (project_id, boq_item_id, quantity, entry_date, daily_report_id, source, notes, status, entered_by, entered_by_name)
      VALUES (?, ?, ?, ?, ?, 'site', ?, 'pending', ?, ?)`, [projectId, itemId, qty, date, reportId, notes ? String(notes).trim() : null, who.id, who.name]);
    const id = Number(res.lastInsertRowid || res.lastID);
    return tx.get('SELECT * FROM boq_progress_entries WHERE id = ?', [id]);
  });
}

/** اعتماد أو رفض حركة كمية. من أدخل الكمية لا يعتمدها بنفسه (إلا مدير النظام). */
async function reviewEntry({ projectId, entryId, decision, notes, user }) {
  if (!['approved', 'rejected'].includes(decision)) throw httpError(400, 'القرار يجب أن يكون اعتماد أو رفض');
  return db.transaction(async tx => {
    const entry = await tx.get('SELECT * FROM boq_progress_entries WHERE id = ? AND project_id = ?', [entryId, projectId]);
    if (!entry) throw httpError(404, 'الحركة غير موجودة في هذا المشروع');
    if (entry.status !== 'pending') throw httpError(409, 'تمت مراجعة هذه الحركة مسبقاً');
    const who = actor(user);
    if (entry.entered_by && who.id && Number(entry.entered_by) === Number(who.id) && user?.role !== 'admin') {
      throw httpError(403, 'لا يعتمد المستخدم كمية أدخلها بنفسه؛ يعتمدها مدير المشروع');
    }
    if (decision === 'rejected' && !(notes && String(notes).trim())) throw httpError(400, 'اكتب سبب الرفض ليعرفه المهندس');
    let summary = null;
    if (decision === 'approved') {
      const item = await tx.get('SELECT * FROM project_boq WHERE id = ?', [entry.boq_item_id]);
      const after = round2(num(item.executed_qty) + num(entry.quantity));
      if (after < 0) throw httpError(400, 'الاعتماد يجعل الكمية المنفذة أقل من صفر');
      await tx.run('UPDATE project_boq SET executed_qty = ?, last_progress_at = CURRENT_TIMESTAMP WHERE id = ?', [after, item.id]);
      // تخفيض الكمية تحت 100% يلغي تأكيد الاستلام السابق
      if (after < num(item.contract_qty)) await tx.run('UPDATE project_boq SET completion_confirmed_at = NULL, completion_confirmed_by = NULL WHERE id = ?', [item.id]);
      await tx.run(`UPDATE boq_progress_entries SET status = 'approved', cumulative_after = ?, reviewed_by = ?, reviewed_by_name = ?, reviewed_at = CURRENT_TIMESTAMP, review_notes = ? WHERE id = ?`,
        [after, who.id, who.name, notes ? String(notes).trim() : null, entry.id]);
      summary = await recalcProject(tx, projectId, who.name, `اعتماد كمية البند ${item.item_no}`);
    } else {
      await tx.run(`UPDATE boq_progress_entries SET status = 'rejected', reviewed_by = ?, reviewed_by_name = ?, reviewed_at = CURRENT_TIMESTAMP, review_notes = ? WHERE id = ?`,
        [who.id, who.name, String(notes).trim(), entry.id]);
    }
    return { entry: await tx.get('SELECT * FROM boq_progress_entries WHERE id = ?', [entry.id]), summary };
  });
}

/** إيقاف البند مع سبب، أو استئنافه بإرسال سبب فارغ */
async function setHold({ projectId, itemId, reason, user }) {
  return db.transaction(async tx => {
    const item = await tx.get('SELECT id FROM project_boq WHERE id = ? AND project_id = ?', [itemId, projectId]);
    if (!item) throw httpError(404, 'البند غير موجود في هذا المشروع');
    const clean = reason ? String(reason).trim().slice(0, 300) : null;
    await tx.run('UPDATE project_boq SET hold_reason = ? WHERE id = ?', [clean || null, itemId]);
    await recalcProject(tx, projectId, actor(user).name);
    return tx.get('SELECT * FROM project_boq WHERE id = ?', [itemId]);
  });
}

/** تأكيد استلام بند منفذ بالكامل (يحوّله من "بانتظار الاستلام" إلى "مكتمل") */
async function confirmCompletion({ projectId, itemId, handover_minute_id, user, acceptedByClient = false }) {
  return db.transaction(async tx => {
    if (acceptedByClient) {
      const project = await tx.get('SELECT id FROM projects WHERE id = ? AND client_id = ?', [projectId, user.client_id]);
      if (!project) throw httpError(404, 'المشروع غير موجود أو لا يتبع حسابك');
    }
    const item = await tx.get('SELECT * FROM project_boq WHERE id = ? AND project_id = ?', [itemId, projectId]);
    if (!item) throw httpError(404, 'البند غير موجود في هذا المشروع');
    if (acceptedByClient) {
      const status = itemStatus(item);
      if (status === STATUS.COMPLETED) return item;
      if (status !== STATUS.AWAITING_HANDOVER) throw httpError(409, 'لا يمكن قبول الاستلام إلا لبند بانتظار الاستلام بعد اكتمال كميته المعتمدة');
    }
    if (itemRawPct(item) < 100) throw httpError(400, 'لا يُؤكد استلام بند لم تكتمل كميته المعتمدة');
    let minuteId = null;
    if (handover_minute_id) {
      const minute = await tx.get('SELECT id FROM project_handover_minutes WHERE id = ? AND project_id = ?', [handover_minute_id, projectId]);
      if (!minute) throw httpError(400, 'محضر الاستلام لا يتبع هذا المشروع');
      minuteId = minute.id;
    }
    const who = actor(user);
    const confirmedBy = acceptedByClient ? `العميل: ${who.name}` : who.name;
    await tx.run('UPDATE project_boq SET completion_confirmed_at = CURRENT_TIMESTAMP, completion_confirmed_by = ?, handover_minute_id = ? WHERE id = ?', [confirmedBy, minuteId, itemId]);
    await recalcProject(tx, projectId, who.name);
    return tx.get('SELECT * FROM project_boq WHERE id = ?', [itemId]);
  });
}

async function itemHistory(projectId, itemId) {
  return db.query(`SELECT id, quantity, cumulative_after, entry_date, daily_report_id, source, notes, status,
      entered_by_name, reviewed_by_name, reviewed_at, review_notes, created_at
    FROM boq_progress_entries WHERE project_id = ? AND boq_item_id = ? ORDER BY id DESC`, [projectId, itemId]);
}

module.exports = {
  STATUS, itemPct, itemStatus, itemValue, decorate, summarize, projectProgress, recalcProject, isBoqDriven,
  submitEntry, reviewEntry, setHold, confirmCompletion, itemHistory
};
