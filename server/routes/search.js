/**
 * البحث الشامل (Ctrl+K): يبحث في كل بيانات النظام بالكلمة، وكل نوع يخضع لصلاحية شاشته ونطاق المشاريع:
 *  - المشاريع والعقود وجداول الكميات والمستخلصات والتقارير والمراسلات والمخططات وأوامر التغيير ومحاضر الاستلام
 *    (عرض المشاريع + المشاريع المسموح بها للمستخدم)
 *  - العملاء، الموردون، طلبات الخدمات (كما كانت)
 *  - سندات القبض (revenues:view)، سندات الصرف (expenses:view)، القيود (accounting:view)، دليل الحسابات،
 *    مستخلصات العملاء (billing:view)، الموظفون (hr:view)، الأصناف (inventory:view)
 * المطابقة: كل كلمة مكتوبة يجب أن تظهر في أحد حقول السجل (الاسم، الرقم، الوصف، الملاحظات، النص...)
 * بعد توحيد الكتابة العربية (أ/إ/آ→ا، ة→ه، ى→ي، إزالة التشكيل، الأرقام العربية).
 * السجل المرتبط بمشروع لا يظهر إلا لمن يملك هذا المشروع في نطاقه؛ وغير المرتبط بمشروع لا يظهر لمستخدم نطاقه مشاريع محددة.
 */
const express = require('express');
const router = express.Router();
const { query } = require('../database/db');
const { hasUserPermission, parseScopeArray, isScopedRequestSupervisor } = require('../middleware/security');

const PER_TYPE = 6;
const MAX_RESULTS = 60;
const SCAN_LIMIT = 5000;
const PROJECT_PERMS = 'projects:view,projects,accounting:view,accounting,expenses:view,expenses:create,revenues:view,revenues:create,billing:view,cash:view';

function normalizeArabic(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')          // التشكيل والتطويل
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * صيغ الكلمة المقبولة: الكلمة نفسها، ومن دون أداة التعريف وما يسبقها (ال، وال، بال، فال، كال، لل)،
 * فكلمة "الكبريتات" تطابق "للكبريتات" و"بالكبريتات"، و"البلوك" تطابق "بلوك".
 */
function variants(term) {
  const stem = term.replace(/^(?:وال|بال|فال|كال|لل|ال)/, '');
  return stem !== term && stem.length >= 3 ? [term, stem] : [term];
}

/** كل كلمات البحث يجب أن تظهر في أحد الحقول؛ الأولوية لمن يبدأ عنوانه بالكلمة ثم لمن يحتوي العبارة كاملة */
function rank(fields, terms) {
  const hay = normalizeArabic(fields.filter(v => v !== null && v !== undefined && v !== '').join(' | '));
  if (!terms.every(t => variants(t).some(v => hay.includes(v)))) return -1;
  const first = normalizeArabic(fields[0] || '');
  return (first.startsWith(terms[0]) ? 0 : 2) + (first.includes(terms.join(' ')) ? 0 : 1);
}

/** مقطع قصير من النص حول أول كلمة مطابقة، ليعرف المستخدم لماذا ظهر السجل */
function snippet(text, terms, size = 70) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const norm = normalizeArabic(raw);
  const at = Math.max(0, norm.indexOf(terms[0]));
  const start = Math.max(0, at - 20);
  return (start > 0 ? '…' : '') + raw.slice(start, start + size) + (start + size < raw.length ? '…' : '');
}

async function safeQuery(sql, params = []) {
  try { return await query(sql, params); } catch (err) { console.error('search query failed:', err.message); return []; }
}

const money = v => (Number(v) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
const join = (...parts) => parts.filter(p => p !== null && p !== undefined && String(p).trim() !== '').join(' · ');

/**
 * مصادر البحث. لكل مصدر: الصلاحية، استعلام القراءة، الحقول التي يُبحث فيها (الأول = العنوان)،
 * وطريقة عرض النتيجة وفتحها (open: { kind, ... } يفسّرها شريط البحث في الواجهة).
 * project: true → السجل مرتبط بمشروع ويُفلتر بنطاق المستخدم.
 */
const SOURCES = [
  {
    type: 'contract', perm: 'projects:view', project: true,
    sql: `SELECT c.id, c.project_id, c.contract_no, c.title, c.first_party, c.scope_of_work, c.payment_terms, c.notes, p.name AS project_name
          FROM project_contracts c JOIN projects p ON p.id = c.project_id`,
    fields: r => [r.title || r.contract_no, r.contract_no, r.first_party, r.project_name, r.scope_of_work, r.payment_terms, r.notes],
    map: (r, t) => ({ title: r.title || `عقد ${r.contract_no || ''}`, subtitle: join(r.contract_no, r.project_name, snippet(r.scope_of_work || r.notes, t)), open: { kind: 'projectHub', project_id: r.project_id, tab: 'contract' } })
  },
  {
    type: 'boq', perm: 'projects:view', project: true,
    sql: `SELECT b.id, b.project_id, b.item_no, b.description, b.category, b.unit, b.status, b.notes, b.hold_reason, p.name AS project_name
          FROM project_boq b JOIN projects p ON p.id = b.project_id`,
    fields: r => [r.description, r.item_no, r.category, r.project_name, r.status, r.notes, r.hold_reason],
    map: r => ({ title: `${r.item_no} — ${r.description}`, subtitle: join(r.category, r.status, r.project_name), open: { kind: 'projectHub', project_id: r.project_id, tab: 'boq' } })
  },
  {
    type: 'ipc', perm: 'projects:view', project: true,
    sql: `SELECT i.id, i.project_id, i.invoice_no, i.invoice_type, i.date, i.net_amount, i.status, i.notes, p.name AS project_name
          FROM project_invoices i JOIN projects p ON p.id = i.project_id`,
    fields: r => [r.invoice_no, r.invoice_type, r.project_name, r.status, r.notes, r.date],
    map: r => ({ title: `${r.invoice_no} — ${r.invoice_type || 'مستخلص'}`, subtitle: join(r.project_name, r.date, `${money(r.net_amount)} ر.ي`), open: { kind: 'ipc', project_id: r.project_id, id: r.id } })
  },
  {
    type: 'bill', perm: 'billing:view', project: true,
    sql: `SELECT b.id, b.project_id, b.bill_no, b.bill_type, b.date, b.net_amount, b.status, b.notes, p.name AS project_name, c.name AS client_name
          FROM bills b LEFT JOIN projects p ON p.id = b.project_id LEFT JOIN clients c ON c.id = b.client_id`,
    fields: r => [r.bill_no, r.bill_type, r.client_name, r.project_name, r.status, r.notes, r.date],
    map: r => ({ title: `${r.bill_no} — ${r.bill_type || 'مستخلص'}`, subtitle: join(r.client_name, r.project_name, r.date, `${money(r.net_amount)} ر.ي`), open: r.project_id ? { kind: 'projectHub', project_id: r.project_id, tab: 'invoices' } : { kind: 'nav', view: 'clients' } })
  },
  {
    type: 'daily', perm: 'projects:view', project: true,
    sql: `SELECT r.id, r.project_id, r.report_no, r.date, r.work_performed, r.equipment_summary, r.materials_received, r.delays_obstacles, r.safety_notes, r.site_engineer, r.notes, p.name AS project_name
          FROM project_daily_reports r JOIN projects p ON p.id = r.project_id`,
    fields: r => [`التقرير اليومي ${r.report_no}`, r.report_no, r.date, r.project_name, r.work_performed, r.equipment_summary, r.materials_received, r.delays_obstacles, r.safety_notes, r.site_engineer, r.notes],
    map: (r, t) => ({ title: `التقرير اليومي ${r.report_no}`, subtitle: join(r.date, r.project_name, snippet([r.work_performed, r.delays_obstacles, r.materials_received, r.equipment_summary, r.notes].filter(Boolean).join(' — '), t)), open: { kind: 'projectHub', project_id: r.project_id, tab: 'daily-reports' } })
  },
  {
    type: 'weekly', perm: 'projects:view', project: true,
    sql: `SELECT r.id, r.project_id, r.report_no, r.week_no, r.date_from, r.date_to, r.achievements_summary, r.next_week_plan, r.critical_issues, r.notes, p.name AS project_name
          FROM project_weekly_reports r JOIN projects p ON p.id = r.project_id`,
    fields: r => [`التقرير الأسبوعي ${r.report_no}`, r.report_no, r.project_name, r.achievements_summary, r.next_week_plan, r.critical_issues, r.notes],
    map: (r, t) => ({ title: `التقرير الأسبوعي ${r.report_no} (الأسبوع ${r.week_no || '-'})`, subtitle: join(r.date_to, r.project_name, snippet([r.achievements_summary, r.critical_issues, r.next_week_plan].filter(Boolean).join(' — '), t)), open: { kind: 'projectHub', project_id: r.project_id, tab: 'weekly-reports' } })
  },
  {
    type: 'letter', perm: 'projects:view', project: true,
    sql: `SELECT l.id, l.project_id, l.ref_no, l.subject, l.direction, l.date, l.summary_body, l.sender, l.recipient, l.notes, p.name AS project_name
          FROM project_correspondence l JOIN projects p ON p.id = l.project_id`,
    fields: r => [r.subject, r.ref_no, r.direction, r.project_name, r.sender, r.recipient, r.summary_body, r.notes],
    map: (r, t) => ({ title: r.subject, subtitle: join(r.ref_no, r.direction, r.project_name, snippet(r.summary_body, t)), open: { kind: 'projectHub', project_id: r.project_id, tab: 'correspondence' } })
  },
  {
    type: 'drawing', perm: 'projects:view', project: true,
    sql: `SELECT d.id, d.project_id, d.drawing_no, d.title, d.category, d.revision, d.status, d.notes, p.name AS project_name
          FROM project_drawings d JOIN projects p ON p.id = d.project_id`,
    fields: r => [r.title, r.drawing_no, r.category, r.project_name, r.revision, r.status, r.notes],
    map: r => ({ title: `${r.drawing_no} — ${r.title}`, subtitle: join(r.category, r.revision, r.project_name), open: { kind: 'projectHub', project_id: r.project_id, tab: 'drawings' } })
  },
  {
    type: 'change', perm: 'projects:view', project: true,
    sql: `SELECT c.id, c.project_id, c.change_no, c.title, c.type, c.reason, c.status, c.amount, c.notes, p.name AS project_name
          FROM project_change_orders c JOIN projects p ON p.id = c.project_id`,
    fields: r => [r.title, r.change_no, r.type, r.reason, r.project_name, r.status, r.notes],
    map: r => ({ title: `${r.change_no} — ${r.title}`, subtitle: join(r.status, r.project_name, `${money(r.amount)} ر.ي`), open: { kind: 'projectHub', project_id: r.project_id, tab: 'change-orders' } })
  },
  {
    type: 'handover', perm: 'projects:view', project: true,
    sql: `SELECT h.id, h.project_id, h.minute_no, h.type, h.location_axis, h.inspection_date, h.status, h.punch_list, h.recommendations, h.notes, p.name AS project_name
          FROM project_handover_minutes h JOIN projects p ON p.id = h.project_id`,
    fields: r => [r.type, r.minute_no, r.location_axis, r.project_name, r.status, r.punch_list, r.recommendations, r.notes],
    map: r => ({ title: `${r.minute_no} — ${r.type}`, subtitle: join(r.inspection_date, r.status, r.project_name), open: { kind: 'projectHub', project_id: r.project_id, tab: 'handovers' } })
  },
  {
    type: 'receipt', perm: 'revenues:view', project: true,
    sql: `SELECT y.id, y.project_id, y.receipt_no, y.date, y.amount, y.currency, y.payment_method, y.check_no, y.bank_name, y.notes, y.status,
                 COALESCE(c.name, y.client_name) AS party, p.name AS project_name
          FROM payments y LEFT JOIN clients c ON c.id = y.client_id LEFT JOIN projects p ON p.id = y.project_id
          WHERE y.type = 'قبض'`,
    fields: r => [`سند قبض ${r.receipt_no}`, r.receipt_no, r.party, r.project_name, r.notes, r.check_no, r.bank_name, r.payment_method, r.date, String(r.amount)],
    map: (r, t) => ({ title: `سند قبض ${r.receipt_no || ''}`, subtitle: join(r.party, r.date, `${money(r.amount)} ${r.currency || 'ر.ي'}`, snippet(r.notes, t)), open: { kind: 'nav', view: 'revenues' } })
  },
  {
    type: 'expense', perm: 'expenses:view', project: true,
    sql: `SELECT e.id, e.project_id, e.receipt_no, e.date, e.amount, e.currency, e.expense_type, e.recipient, e.reference_no, e.check_no, e.notes, e.status,
                 COALESCE(s.name, e.supplier_name) AS party, p.name AS project_name
          FROM expenses e LEFT JOIN suppliers s ON s.id = e.supplier_id LEFT JOIN projects p ON p.id = e.project_id`,
    fields: r => [`سند صرف ${r.receipt_no}`, r.receipt_no, r.recipient, r.party, r.expense_type, r.project_name, r.reference_no, r.check_no, r.notes, r.date, String(r.amount)],
    map: (r, t) => ({ title: `سند صرف ${r.receipt_no || ''}`, subtitle: join(r.recipient || r.party, r.expense_type, r.date, `${money(r.amount)} ${r.currency || 'ر.ي'}`, snippet(r.notes, t)), open: { kind: 'nav', view: 'expenses' } })
  },
  {
    type: 'journal', perm: 'accounting:view', project: false,
    sql: `SELECT id, entry_no, date, description, reference_no, total_debit, status FROM journal_entries`,
    fields: r => [`قيد ${r.entry_no}`, r.entry_no, r.description, r.reference_no, r.date, r.status],
    map: (r, t) => ({ title: `قيد يومية ${r.entry_no}`, subtitle: join(r.date, `${money(r.total_debit)} ر.ي`, snippet(r.description, t)), open: { kind: 'journal', id: r.id } }),
    unscopedOnly: true
  },
  {
    type: 'account', perm: 'accounting:view', project: false,
    sql: `SELECT id, code, name, type FROM accounts`,
    fields: r => [r.name, r.code, r.type],
    map: r => ({ title: `${r.code} — ${r.name}`, subtitle: r.type || '', open: { kind: 'nav', view: 'chartOfAccounts' } }),
    unscopedOnly: true
  },
  {
    type: 'employee', perm: 'hr:view', project: false,
    sql: `SELECT id, employee_no, full_name, job_title, department, phone, national_id, status, notes FROM employees`,
    fields: r => [r.full_name, r.employee_no, r.job_title, r.department, r.phone, r.national_id, r.notes],
    map: r => ({ title: r.full_name, subtitle: join(r.employee_no, r.job_title, r.department, r.phone), open: { kind: 'nav', view: 'hr' } })
  },
  {
    type: 'item', perm: 'inventory:view', project: false,
    sql: `SELECT id, code, name, category, unit, current_quantity, notes FROM items`,
    fields: r => [r.name, r.code, r.category, r.notes],
    map: r => ({ title: `${r.code ? r.code + ' — ' : ''}${r.name}`, subtitle: join(r.category, `الرصيد ${money(r.current_quantity)} ${r.unit || ''}`), open: { kind: 'nav', view: 'inventory' } })
  }
];

/** نطاق المشاريع للمستخدم: null = كل المشاريع، وإلا مجموعة أرقام المشاريع المسموحة */
function projectScope(user) {
  if (user.role === 'admin') return null;
  const allowed = parseScopeArray(user.scope?.allowed_projects || user.allowed_projects);
  if (allowed.includes('*') || allowed.includes('all')) return null;
  return new Set(allowed.map(Number).filter(Number.isSafeInteger));
}

function pick(rows, terms, fieldsOf, map) {
  return rows
    .map(row => ({ row, score: rank(fieldsOf(row), terms) }))
    .filter(x => x.score >= 0)
    .sort((a, b) => a.score - b.score)
    .slice(0, PER_TYPE)
    .map(x => map(x.row));
}

router.get('/', async (req, res) => {
  const raw = String(req.query.q || '').slice(0, 80);
  const terms = normalizeArabic(raw).split(' ').filter(Boolean);
  if (!terms.length || terms.join('').length < 2) return res.json({ success: true, results: [] });

  const user = req.user;
  const scope = projectScope(user);
  const inScope = projectId => scope === null || (projectId !== null && projectId !== undefined && scope.has(Number(projectId)));
  const results = [];

  if (hasUserPermission(user, PROJECT_PERMS)) {
    const rows = (await safeQuery(`SELECT p.id, p.name, p.code, p.status, p.location, p.description, p.notes, c.name AS client_name
      FROM projects p LEFT JOIN clients c ON p.client_id = c.id ORDER BY p.id DESC LIMIT ${SCAN_LIMIT}`)).filter(r => inScope(r.id));
    results.push(...pick(rows, terms, r => [r.name, r.code, r.client_name, r.location, r.description, r.notes], r => ({
      type: 'project', id: r.id, title: r.name, subtitle: [r.code, r.client_name].filter(Boolean).join(' · ')
    })));
  }

  if (hasUserPermission(user, 'clients:view')) {
    const rows = await safeQuery(`SELECT id, name, company, phone, email, party_no, address, notes FROM clients ORDER BY id DESC LIMIT ${SCAN_LIMIT}`);
    results.push(...pick(rows, terms, r => [r.name, r.company, r.party_no, r.phone, r.email, r.address, r.notes], r => ({
      type: 'client', id: r.id, title: r.name, subtitle: [r.company, r.phone || r.email].filter(Boolean).join(' · ')
    })));
  }

  if (hasUserPermission(user, 'suppliers:view')) {
    const rows = await safeQuery(`SELECT id, name, phone, party_no FROM suppliers ORDER BY id DESC LIMIT ${SCAN_LIMIT}`);
    results.push(...pick(rows, terms, r => [r.name, r.party_no, r.phone], r => ({
      type: 'supplier', id: r.id, title: r.name, subtitle: r.phone || ''
    })));
  }

  if (hasUserPermission(user, 'client_app:requests_view')) {
    let sql = `SELECT id, request_no, client_name, phone, project_name, status FROM service_requests`;
    const params = [];
    if (isScopedRequestSupervisor(user)) { sql += ' WHERE assigned_to = ?'; params.push(user.id); }
    const rows = await safeQuery(sql + ` ORDER BY id DESC LIMIT ${SCAN_LIMIT}`, params);
    results.push(...pick(rows, terms, r => [r.request_no, r.client_name, r.project_name, r.phone], r => ({
      type: 'request', id: r.id, title: r.request_no + (r.client_name ? ' — ' + r.client_name : ''), subtitle: r.project_name || ''
    })));
  }

  for (const src of SOURCES) {
    if (results.length >= MAX_RESULTS) break;
    if (!hasUserPermission(user, src.perm)) continue;
    // قيود اليومية ودليل الحسابات عامة للشركة: لا تظهر لمستخدم مقيّد بمشاريع محددة
    if (src.unscopedOnly && scope !== null) continue;
    let rows = await safeQuery(`${src.sql} ORDER BY 1 DESC LIMIT ${SCAN_LIMIT}`);
    if (src.project) rows = rows.filter(r => inScope(r.project_id));
    results.push(...pick(rows, terms, src.fields, r => ({ type: src.type, id: r.id, ...src.map(r, terms) })));
  }

  res.json({ success: true, results: results.slice(0, MAX_RESULTS) });
});

module.exports = router;
module.exports.normalizeArabic = normalizeArabic;
