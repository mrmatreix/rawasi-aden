'use strict';

// The ledger copy takes precedence over its project-hub mirror, including reversals.
function install(db) {
  const statuses = require('./invoiceContractLimit').approvedStatuses.map(s => "'"+s+"'").join(',');
  const value = '(SELECT pct FROM ipc_progress WHERE id=projects.id)';
  function sync(where, record = false) {
    const history = record ? `INSERT INTO project_progress_history
      (project_id,previous_percentage,new_percentage,notes,recorded_by,date)
      SELECT id,COALESCE(progress_percentage,0),${value},'إعادة حساب الإنجاز من المستخلصات المعتمدة والعقد المعدل','النظام',CURRENT_DATE
      FROM projects WHERE (${where}) AND progress_percentage IS NOT ${value};` : '';
    return `${history} UPDATE projects SET progress_percentage=${value}
      WHERE (${where}) AND progress_percentage IS NOT ${value};`;
  }
  db.exec('SAVEPOINT install_ipc');
  try {
    db.exec(`DROP VIEW IF EXISTS ipc_progress;
      DROP VIEW IF EXISTS ipc_approved_work;
      CREATE VIEW ipc_approved_work AS
        SELECT project_id, bill_no AS ref, COALESCE(NULLIF(gross_amount,0),amount,0) AS gross
        FROM bills WHERE status IN (${statuses}) AND COALESCE(bill_type,'') NOT LIKE '%دفعة مقدمة%'
        UNION ALL
        SELECT i.project_id, i.invoice_no,
          COALESCE(NULLIF(i.current_gross_amount,0),i.cumulative_work_done-i.previous_bills_amount,0)
        FROM project_invoices i WHERE i.status IN (${statuses})
          AND COALESCE(i.invoice_type,'') NOT LIKE '%دفعة مقدمة%'
          AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.project_id=i.project_id AND b.bill_no=i.invoice_no);
      CREATE VIEW ipc_progress AS
      WITH amounts AS (
        SELECT p.id,
          COALESCE(NULLIF(p.contract_value,0),(SELECT contract_value FROM project_contracts
            WHERE project_id=p.id AND COALESCE(status,'')!='ملغي' ORDER BY id DESC LIMIT 1),0)
          + COALESCE((SELECT SUM(CASE WHEN type='تمديد زمني فقط' THEN 0
              WHEN type IN ('إلغاء أو تخفيض بند','حذف واستبعاد') THEN -ABS(amount) ELSE amount END)
            FROM project_change_orders WHERE project_id=p.id AND status IN ('معتمد','approved')),0) AS revised,
          COALESCE((SELECT SUM(gross) FROM ipc_approved_work WHERE project_id=p.id),0) AS gross
        FROM projects p)
      SELECT *, CASE WHEN revised>0 THEN MAX(0,MIN(100,ROUND(100.0*gross/revised,2))) ELSE 0 END pct FROM amounts;`);
    for (const table of ['bills','project_invoices','project_contracts','project_change_orders','projects']) {
      for (const event of ['INSERT','UPDATE','DELETE']) {
        const project = table==='projects';
        if(project && event==='DELETE') continue;
        const ids = (event==='INSERT'?['NEW']:event==='DELETE'?['OLD']:['OLD','NEW'])
          .map(r=>r+(project?'.id':'.project_id')).join(',');
        const trigger = 'ipc_'+table+'_'+event;
        const op = project && event==='UPDATE' ? 'UPDATE OF contract_value,progress_percentage' : event;
        db.exec(`DROP TRIGGER IF EXISTS ${trigger};
          CREATE TRIGGER ${trigger} AFTER ${op} ON ${table} BEGIN ${sync('id IN ('+ids+')', !project)} END;`);
      }
    }
    db.exec(sync('1')+' RELEASE install_ipc');
  } catch(e) {
    db.exec('ROLLBACK TO install_ipc; RELEASE install_ipc');
    throw e;
  }
}
module.exports = { install };
