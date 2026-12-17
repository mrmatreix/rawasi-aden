'use strict';

const Money = require('./ledger/money');
const approvedStatuses = ['approved', 'posted', 'معتمد', 'معتمد للصرف', 'محصل جزئي', 'محصل كامل', 'closed', 'مدفوع', 'مدفوع جزئياً'];
const approvedBill = `(${approvedStatuses.map(status => `'${status}'`).join(',')})`;
const isApproved = status => approvedStatuses.includes(status);

async function inspect(h, projectId, gross, { billId = null, billNo = null } = {}) {
  const project = await h.get(`SELECT p.contract_value, c.contract_value AS linked_value
    FROM projects p LEFT JOIN project_contracts c ON c.id=(
      SELECT id FROM project_contracts WHERE project_id=p.id
        AND (status != 'ملغي' OR status IS NULL) ORDER BY id DESC LIMIT 1
    ) WHERE p.id=?`, [projectId]);
  const original = Number(project?.contract_value) || Number(project?.linked_value) || 0;
  if (original <= 0) return null;
  const orders = await h.query(`SELECT amount,type FROM project_change_orders
    WHERE project_id=? AND status IN ('معتمد','approved')`, [projectId]);
  const changes = orders.reduce((sum, order) => {
    const value = Money.toFils(Number(order.amount) || 0);
    if (order.type === 'تمديد زمني فقط') return sum;
    return sum + (['إلغاء أو تخفيض بند', 'حذف واستبعاد'].includes(order.type) ? -Math.abs(value) : value);
  }, 0);
  const billed = await h.query(`
    SELECT COALESCE(NULLIF(gross_amount,0),amount,0) AS gross
    FROM bills WHERE project_id=? AND status IN ${approvedBill} AND (? IS NULL OR id<>?)
    UNION ALL
    SELECT COALESCE(NULLIF(pi.current_gross_amount,0),pi.cumulative_work_done-pi.previous_bills_amount,0)
    FROM project_invoices pi WHERE pi.project_id=? AND pi.status IN ${approvedBill}
      AND (? IS NULL OR pi.invoice_no<>?)
      AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.project_id=pi.project_id AND b.bill_no=pi.invoice_no)
  `, [projectId,billId,billId,projectId,billNo,billNo]);
  const previous = billed.reduce((sum,row)=>sum+Money.toFils(Number(row.gross)||0),0);
  const limit = Money.toFils(original)+changes;
  const current = Money.toFils(Number(gross)||0);
  const excess = Math.max(0,previous+current-limit);
  const figures = { contract_value:original, revised_contract_value:Money.fromFils(limit),
    approved_before:Money.fromFils(previous), remaining_before:Money.fromFils(limit-previous),
    current_gross:Money.fromFils(current), excess:Money.fromFils(excess) };
  if (excess) {
    const fmt = value => value.toLocaleString('ar-YE',{maximumFractionDigits:2});
    figures.warning = `يتجاوز إجمالي المستخلصات قيمة العقد المعدّلة بمبلغ ${fmt(figures.excess)}. قيمة العقد المعدّلة ${fmt(figures.revised_contract_value)}، والمعتمد سابقًا ${fmt(figures.approved_before)}، والمتبقي قبل هذا المستخلص ${fmt(figures.remaining_before)}. راجع المبلغ أو اعتمد أمر تغيير يغطي الفرق.`;
  }
  return figures;
}

function assertWithinLimit(figures) {
  if (figures?.excess) throw Object.assign(new Error(figures.warning), { statusCode:409, contractLimit:figures });
}

module.exports = { approvedStatuses, inspect, assertWithinLimit, isApproved };
