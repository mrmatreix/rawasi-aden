'use strict';

const { hasUserPermission, canAssignServiceRequests } = require('../middleware/security');
const changes = new (require('node:events').EventEmitter)();
changes.setMaxListeners(0);
const MAX_MINOR = 100_000_000_000_000;
const MAX_QUANTITY = 1_000_000;
const error = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const quantity = value => {
  const clean = String(value ?? '').replace(/[٠-٩۰-۹]/g, n => '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(n) % 10).replace('٫', '.').trim();
  if (!/^\d+(\.\d{1,3})?$/.test(clean) || !(Number(clean) > 0 && Number(clean) <= MAX_QUANTITY)) {
    throw error(400, 'أدخل كمية صحيحة وموجبة لكل بند (حتى ثلاث خانات عشرية)');
  }
  return Number(clean);
};

function minor(value) {
  const clean = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) throw error(400, 'السعر والسقف يجب أن يكونا مبلغين صالحين بخانتين عشريتين كحد أقصى');
  const amount = Math.round(Number(clean) * 100);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_MINOR) throw error(400, 'سعر الوحدة أو سقفها خارج النطاق');
  return amount;
}

async function saveRate(tx, body, userId) {
  const serviceId = Number(body.service_id);
  const title = String(body.title || '').trim(), unit = String(body.unit || '').trim();
  const currency = String(body.currency || 'YER').trim().toUpperCase();
  if (!Number.isSafeInteger(serviceId) || serviceId <= 0 || !title || title.length > 200 || !unit || unit.length > 40 || !/^[A-Z]{3}$/.test(currency))
    throw error(400, 'حدد الخدمة الرئيسية واسم الخدمة الفرعية والوحدة والعملة');
  if (!(await tx.get('SELECT id FROM engineering_services WHERE id=? AND is_active=1', [serviceId])))
    throw error(400, 'الخدمة الرئيسية غير نشطة أو غير موجودة');
  const price = minor(body.unit_price), ceiling = minor(body.ceiling);
  if (price > ceiling) throw error(400, 'سعر الوحدة يتجاوز السقف المعتمد');
  const existing = await tx.get('SELECT id FROM services_catalog WHERE service_id=? AND title=? AND currency=? AND active=1', [serviceId,title,currency]);
  if (existing) await tx.run('UPDATE services_catalog SET active=0 WHERE id=?', [existing.id]);
  const result = await tx.run(`INSERT INTO services_catalog
    (service_id,title,unit,currency,unit_price_minor,ceiling_minor,approved_by) VALUES (?,?,?,?,?,?,?)`,
  [serviceId,title,unit,currency,price,ceiling,userId]);
  return Number(result.lastInsertRowid);
}

function rates(tx, currency) {
  return tx.query(`SELECT c.id,c.service_id,e.title AS service_title,c.title,c.unit,c.currency,
    c.unit_price_minor,c.ceiling_minor FROM services_catalog c
    JOIN engineering_services e ON e.id=c.service_id AND e.is_active=1
    WHERE c.active=1 AND (? IS NULL OR c.currency=?) ORDER BY e.title,c.title`, [currency,currency]);
}

function lineTotalMinor(unitPrice, amount) {
  return (BigInt(unitPrice) * BigInt(Math.round(amount * 1000)) + 500n) / 1000n;
}

async function estimateRequest(db, items, currency) {
  const ids = [...new Set(items.flatMap(item => item.serviceId ? [item.serviceId] : []))];
  const rows = ids.length ? await db.query(`
    SELECT e.id, e.title, c.unit_price_minor, c.unit
    FROM engineering_services e
    LEFT JOIN services_catalog c ON c.service_id=e.id AND c.active=1 AND c.currency=?
    WHERE e.is_active=1 AND e.id IN (${ids.map(() => '?').join(',')})`, [currency, ...ids]) : [];
  const options = new Map();
  for (const rate of rows) {
    const group = options.get(rate.id) || [];
    group.push(rate);
    options.set(rate.id, group);
  }
  let totalMinor = 0n;
  const lines = items.map(item => {
    const available = options.get(item.serviceId);
    if (item.serviceId && !available) throw error(400, 'الخدمة المختارة غير متاحة');
    const rate = available?.length === 1 ? available[0] : null;
    const title = available?.[0].title || item.custom || 'خدمة غير مدرجة';
    if (!item.quantity || !rate?.unit_price_minor) return {title, quantity:item.quantity, total:null};
    const amount = lineTotalMinor(rate.unit_price_minor,item.quantity);
    totalMinor += amount;
    if (totalMinor > BigInt(MAX_MINOR)) throw error(400, 'التقدير يتجاوز الحد المسموح');
    return {title,quantity:item.quantity,unit:rate.unit,unit_price:rate.unit_price_minor/100,total:Number(amount)/100};
  });
  return {currency,lines,amount:lines.some(line=>line.total!==null)?Number(totalMinor)/100:null,
    pending:lines.filter(line=>line.total===null).length};
}

function proposedBudget(value) {
  const clean = String(value ?? '').trim().replace(/[٠-٩۰-۹]/g, n => '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(n) % 10).replace('٫','.');
  if (!clean) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(clean) || Number(clean) > MAX_MINOR/100)
    throw error(400,'أدخل ميزانية صحيحة بخانتين عشريتين على الأكثر');
  return Number(clean);
}

async function priceRequest(tx, request, selection) {
  const items = await tx.query('SELECT id,service_id,service_title,quantity,custom_description FROM service_request_items WHERE request_id=? ORDER BY id', [request.id]);
  if (!items.length || !Array.isArray(selection) || selection.length !== items.length)
    throw error(400, 'اختر تعرفة معتمدة لكل بند في الطلب');
  const byItem = new Map(selection.map(line => [Number(line?.item_id),Number(line?.catalog_id)]));
  if (byItem.size !== items.length) throw error(400, 'يتكرر بند في قائمة التسعير');
  const available = new Map((await rates(tx, request.currency || 'YER')).map(row => [row.id,row]));
  const customApprovals=items.some(item=>item.custom_description) ? await tx.query(`
    SELECT a.item_id,c.service_id,c.title FROM request_approvals a JOIN services_catalog c ON c.id=a.catalog_id
    WHERE a.request_id=? AND a.action='rate_approved' ORDER BY a.id`,[request.id]) : [];
  const approvedByItem=new Map(customApprovals.map(row=>[row.item_id,row]));
  const lines = items.map(item => {
    const rate = available.get(byItem.get(item.id));
    if (!item.quantity) throw error(409, 'الطلب لا يحتوي كمية أكدها العميل. اطلب توضيح الكميات أولاً');
    if (!rate || (item.service_id && !item.custom_description && rate.service_id !== item.service_id))
      throw error(409, 'اختر تعرفة نشطة من نوع الخدمة الرئيسي وبعملة الطلب');
    const approved=approvedByItem.get(item.id);
    if(item.custom_description && (!approved || approved.service_id!==rate.service_id || approved.title!==rate.title))
      throw error(409,'يجب اعتماد تعرفة الخدمة غير المدرجة من الإدارة أولاً');
    const exactTotal = lineTotalMinor(rate.unit_price_minor,item.quantity);
    if (exactTotal > BigInt(MAX_MINOR)) throw error(400, 'إجمالي البند يتجاوز الحد المسموح');
    return { item_id:item.id,catalog_id:rate.id,service_title:rate.service_title,title:rate.title,unit:rate.unit,
      quantity:item.quantity,unit_price:rate.unit_price_minor/100,ceiling:rate.ceiling_minor/100,total:Number(exactTotal)/100 };
  });
  const total = lines.reduce((sum,line) => sum + Math.round(line.total * 100), 0);
  if (total <= 0 || total > MAX_MINOR) throw error(400, 'إجمالي العرض غير صالح');
  return { lines,amount:total/100 };
}

async function notifyStaff(tx, requestId, ids, eventType, message) {
  for (const id of new Set(ids.filter(Boolean))) await tx.run(
    'INSERT INTO notifications(request_id,user_id,event_type,message) VALUES (?,?,?,?)',
    [requestId,id,eventType,message]);
}

async function managers(tx) {
  return (await tx.query("SELECT id FROM users WHERE role='admin' AND (status='active' OR status IS NULL)")).map(u=>u.id);
}

async function support(tx) {
  const rows = await tx.query(`SELECT u.id,u.role,u.permissions,(SELECT permissions FROM roles WHERE name=u.role) AS role_permissions
    FROM users u WHERE u.status='active' OR u.status IS NULL`);
  return rows.filter(u=>{
    let permissions=[];
    try { permissions=JSON.parse(u.permissions||u.role_permissions||'[]'); } catch {}
    const user={...u,permissions};
    return canAssignServiceRequests(user) && hasUserPermission(user,'client_app:requests_view') && hasUserPermission(user,'client_app:requests_edit');
  }).map(u=>u.id);
}

async function notifyClient(tx, request, title, message) {
  if (!request.client_user_id) return;
  await tx.run(`INSERT INTO client_notifications
    (client_user_id,type,title,body,reference_type,reference_id,is_read,sent_via_push,sent_at)
    VALUES (?,'alert',?,?,'service_request',?,0,0,CURRENT_TIMESTAMP)`,[request.client_user_id,title,message,request.id]);
}

function event(tx, id, actor, actorId, type, message) {
  return tx.run('INSERT INTO service_request_events (request_id,actor_type,actor_id,event_type,message) VALUES (?,?,?,?,?)',
    [id,actor,actorId,type,message]);
}

function approval(tx, id, actorId, action, {quoteId=null,itemId=null,catalogId=null,note=null}={}) {
  return tx.run('INSERT INTO request_approvals(request_id,quote_id,item_id,catalog_id,action,actor_id,note) VALUES (?,?,?,?,?,?,?)',
    [id,quoteId,itemId,catalogId,action,actorId,note]);
}

async function customerMessage(tx, request, actor, actorId, message, quantities) {
  if (quantities !== undefined) {
    const items = await tx.query('SELECT id FROM service_request_items WHERE request_id=?',[request.id]);
    if (request.status !== 'clarification' || !Array.isArray(quantities) || quantities.length !== items.length)
      throw error(409,'تأكيد الكميات متاح لجميع البنود أثناء الاستفسار فقط');
    const checked=new Map(quantities.map(item=>[Number(item?.item_id),quantity(item?.quantity)]));
    if (checked.size !== items.length || items.some(item=>!checked.has(item.id))) throw error(400,'بنود تأكيد الكميات غير مطابقة للطلب');
    for (const item of items) await tx.run('UPDATE service_request_items SET quantity=? WHERE id=? AND request_id=?',[checked.get(item.id),item.id,request.id]);
  }
  await event(tx,request.id,actor,actorId,'message_from_client',message);
  if (request.status === 'clarification') {
    await notifyStaff(tx,request.id,await support(tx),'clarification_reply',`ورد رد العميل على استفسار الطلب ${request.request_no}`);
  }
}

module.exports={error,quantity,estimateRequest,proposedBudget,saveRate,rates,priceRequest,notifyStaff,notifyClient,managers,support,event,approval,customerMessage,
  broadcast:()=>changes.emit('changed'), subscribe(listener){changes.on('changed',listener);return ()=>changes.off('changed',listener);}};
