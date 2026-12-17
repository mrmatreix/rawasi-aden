const fs=require('fs'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const d=new DatabaseSync(':memory:');
for(const sql of [
'project_progress_history(project_id,previous_percentage,new_percentage,notes,recorded_by,date)',
'projects(id INTEGER PRIMARY KEY,contract_value REAL,progress_percentage REAL)',
'project_contracts(id INTEGER PRIMARY KEY,project_id INTEGER,contract_value REAL,status TEXT)',
'project_change_orders(project_id INTEGER,amount REAL,type TEXT,status TEXT)',
'bills(project_id INTEGER,bill_no TEXT,bill_type TEXT,gross_amount REAL,amount REAL,status TEXT)',
'project_invoices(project_id INTEGER,invoice_no TEXT,invoice_type TEXT,current_gross_amount REAL,cumulative_work_done REAL,previous_bills_amount REAL,status TEXT)'
]) d.exec('CREATE TABLE '+sql);
d.exec('INSERT INTO projects VALUES(1,10000,98),(2,0,50)');
require('../server/services/ipcProgress').install(d);
function check(sql,n){
 d.exec(sql);
 const r=d.prepare('SELECT p.progress_percentage,v.* FROM projects p JOIN ipc_progress v ON p.id=v.id WHERE p.id=1').get();
 assert.equal(r.progress_percentage,n);
 assert.equal(d.prepare('select progress_percentage n from projects where id=2').get().n,0);
 console.log(r.gross,r.revised,n);
 return r;
}
const steps=[
check("INSERT INTO project_invoices VALUES(1,'IPC-01','جاري',3000,3000,0,'draft')",0),
check("UPDATE project_invoices SET status='معتمد'",30),
check("INSERT INTO bills VALUES(1,'IPC-01','جاري',3000,2400,'posted')",30),
check("INSERT INTO bills VALUES(1,'IPC-02','جاري',2000,1600,'approved')",50),
check("INSERT INTO project_change_orders VALUES(1,2500,'زيادة','approved')",40),
check("UPDATE bills SET status='cancelled' WHERE bill_no='IPC-02'",24)
];
check("UPDATE projects SET progress_percentage=97 WHERE id=1",24);
check("INSERT INTO bills VALUES(1,'IPC-03','دفعة مقدمة',3000,3000,'معتمد')",24);
check("UPDATE bills SET status='rejected' WHERE bill_no='IPC-01'",0);
check("DELETE FROM project_change_orders; UPDATE bills SET status='approved' WHERE bill_no='IPC-01'",30);
check("UPDATE projects SET contract_value=1000 WHERE id=1",100);
check("UPDATE projects SET contract_value=0 WHERE id=1",0);
check("INSERT INTO project_contracts VALUES(1,1,15000,'active')",20);
check("DELETE FROM project_invoices;DELETE FROM bills",0);
module.exports=steps;
