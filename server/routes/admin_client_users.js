/**
 * مسارات إدارة حسابات بوابة العملاء (Admin Side - Client Users Management)
 * لنظام شركة رواسي عدن للهندسة والمقاولات
 * محمية بصلاحيات الفريق الداخلي (requireAuth)
 */

const express = require('express');
const router = express.Router();
const { isScopedRequestSupervisor, canAssignServiceRequests } = require('../middleware/security');
router.use(async (req,res,next)=>{
  const path=req.path,read=req.method==='GET';let action=read?'view':req.method==='DELETE'?'delete':req.method==='POST'&&path==='/'?'create':'edit';
  if(req.user.role==='service_supervisor') {
    if(!path.startsWith('/service-requests') || /\/(assignee|convert-to-project|manager-decision|message-decision)$/.test(path))return res.status(403).json({success:false,message:'الإجراء غير متاح لحساب المشرف'});
    const match=path.match(/^\/service-requests\/(\d+)(?:\/|$)/);
    if(match){try{const request=await require('../database/db').get('SELECT assigned_to FROM service_requests WHERE id=?',[Number(match[1])]);if(!request||Number(request.assigned_to)!==Number(req.user.id))return res.status(404).json({success:false,message:'الطلب غير موجود أو غير مسند إليك'});}catch{return res.status(500).json({success:false,message:'تعذر التحقق من نطاق الطلب'});}}
  } else if (isScopedRequestSupervisor(req.user)) {
    // خيار "مشرف": بقية صلاحيات الموظف كما هي، لكن طلبات الزوار وردودهم مقصورة على ما أُسند إليه،
    // ولا يستطيع إسناد الطلبات (ولا لنفسه) ولا تغيير مشرف الاستقبال الافتراضي.
    if (/^\/service-requests\/\d+\/assignee$/.test(path) || (path === '/service-request-supervisor' && !read))
      return res.status(403).json({success:false,message:'إسناد الطلبات يتم من خدمة العملاء أو المدير العام'});
    const match=path.match(/^\/service-requests\/(\d+)(?:\/|$)/);
    if(match){try{const request=await require('../database/db').get('SELECT assigned_to FROM service_requests WHERE id=?',[Number(match[1])]);if(!request||Number(request.assigned_to)!==Number(req.user.id))return res.status(404).json({success:false,message:'الطلب غير موجود أو غير مسند إليك'});}catch{return res.status(500).json({success:false,message:'تعذر التحقق من نطاق الطلب'});}}
  }
  if(path==='/service-request-supervisor')action='requests_assign_supervisor';
  else if(path.startsWith('/services-catalog'))action=read?'view':'services';
  else if(path.startsWith('/messages'))action='messages';
  else if(path.startsWith('/service-requests'))action=read||path.endsWith('/read-messages')?'requests_view':path.endsWith('/convert-to-project')?'requests_convert':'requests_edit';
  else if(path.endsWith('/reset-password'))action='reset_password';
  else if(path.endsWith('/revoke-sessions'))action='sessions';
  else if(/\/(invite-preview|send-invite)$/.test(path))action='invite';
  else if(path.endsWith('/projects')&&!read)action='permissions';
  require('../middleware/security').requirePermission('client_app:'+action)(req,res,next);
});
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../database/db');
const { isWeakClientPin, BUMP_SESSION_SQL, CLEAR_OTP_LOCK_SQL } = require('../middleware/client_auth');
const { logAudit } = require('../services/auditService');
const toEnglishDigits = (value) => String(value ?? '').replace(/[٠-٩]/g, digit => '0123456789'['٠١٢٣٤٥٦٧٨٩'.indexOf(digit)]);
const parseDisplayOrder = (value) => Number(toEnglishDigits(value)) || 0;
const retention = require('../services/serviceRequestRetentionService');
const workflow = require('../services/serviceRequestWorkflow');
const { hasUserPermission } = require('../middleware/security');
const pricingStates = ['pricing','client_changes','manager_changes'];
const reviewStates = ['new','under_review',...pricingStates];
const workflowFailure = (res, err) => {
  if (!err.statusCode) console.error('Service request workflow:',err);
  return res.status(err.statusCode || 500).json({success:false,message:err.statusCode ? err.message : 'تعذر إتمام إجراء الطلب'});
};
const isReviewer = (user, request) => Number(request.assigned_to) === Number(user.id)
  && hasUserPermission(user,'client_app:requests_review');
function isRequestSupervisor(user) {
  if(!user)return false;
  let permissions=[];try{permissions=JSON.parse(user.permissions||user.role_permissions||'[]');}catch{}
  return ['client_app:requests_view','client_app:requests_edit','client_app:requests_review'].every(permission=>require('../middleware/security').hasUserPermission({...user,permissions},permission));
}
/**
 * من يُسند طلبات الزوار للمشرفين: المدير العام، أو حساب خدمة العملاء (مشرف الاستقبال المحدد
 * في الإعدادات service_request_supervisor_id)، أو من يملك صلاحية تحديد/إسناد المشرفين.
 * المشرف المقيّد (خيار "مشرف") لا يُسند أبداً، ولا لنفسه.
 */
async function canAssignRequests(user) {
  if (!user || isScopedRequestSupervisor(user)) return false;
  if (canAssignServiceRequests(user)) return true;
  try {
    const row = await db.get("SELECT value FROM settings WHERE `key`='service_request_supervisor_id'");
    return Number(row?.value) > 0 && Number(row.value) === Number(user.id);
  } catch { return false; }
}
async function findRequestSupervisor(id) {
  return db.get("SELECT u.id,u.role,u.permissions,(SELECT permissions FROM roles WHERE name=u.role LIMIT 1) AS role_permissions FROM users u WHERE u.id=? AND (u.status='active' OR u.status IS NULL)",[id]);
}

router.get('/guest-access-settings', async (req,res) => {
  if(req.user.role!=='admin') return res.status(403).json({success:false,message:'الإعداد متاح للمدير العام'});
  try {const row=await db.get("SELECT value FROM settings WHERE `key`='guest_request_access_days'");const days=Number(row?.value);res.json({success:true,days:Number.isInteger(days)&&days>=1&&days<=365?days:90});} catch {res.status(500).json({success:false,message:'تعذر قراءة الإعداد'});}
});
router.get('/service-request-retention', async (req,res) => {
  if(req.user.role!=='admin')return res.status(403).json({success:false,message:'الإعداد متاح للمدير العام'});
  try{res.json({success:true,days:await retention.getDays(),scheduler_enabled:process.env.ENABLE_SERVICE_REQUEST_RETENTION!=='false'});}catch{res.status(500).json({success:false,message:'تعذر قراءة مدة الاحتفاظ'});}
});
router.put('/service-request-retention', async (req,res) => {
  if(req.user.role!=='admin')return res.status(403).json({success:false,message:'الإعداد متاح للمدير العام'});
  const days=req.body.days===null?null:Number(req.body.days);if(days!==null&&(!Number.isInteger(days)||days<1||days>3650))return res.status(400).json({success:false,message:'حدد مدة من يوم إلى 3650 يوماً أو عطل الحذف التلقائي'});
  try{if(days===null)await db.run('DELETE FROM settings WHERE `key`=?',[retention.DAYS_KEY]);else await db.run('INSERT OR REPLACE INTO settings (`key`,value) VALUES (?,?)',[retention.DAYS_KEY,String(days)]);await logAudit(req,{action:'SERVICE_REQUEST_RETENTION_SET',entity_type:'settings',details:days?`حذف الطلبات غير المؤرشفة بعد ${days} يوم من إنشائها`:'تعطيل الحذف التلقائي'});res.json({success:true,days});}catch{res.status(500).json({success:false,message:'تعذر حفظ مدة الاحتفاظ'});}
});
router.put('/guest-access-settings', async (req,res) => {
  if(req.user.role!=='admin') return res.status(403).json({success:false,message:'الإعداد متاح للمدير العام'});
  const days=Number(req.body.days);if(!Number.isInteger(days)||days<1||days>365)return res.status(400).json({success:false,message:'اختر مدة من يوم إلى 365 يوماً'});
  try {const row=await db.get("SELECT `key` FROM settings WHERE `key`='guest_request_access_days'");if(row)await db.run("UPDATE settings SET `value`=? WHERE `key`='guest_request_access_days'",[String(days)]);else await db.run("INSERT INTO settings (`key`,`value`) VALUES ('guest_request_access_days',?)",[String(days)]);await logAudit(req,{action:'GUEST_ACCESS_DAYS_SET',entity_type:'settings',details:`مدة متابعة الزائر ${days} يوم`});res.json({success:true,days});}catch{res.status(500).json({success:false,message:'تعذر حفظ الإعداد'});}
});

router.get('/service-request-supervisor', async (req,res) => {
  try {const row=await db.get("SELECT value FROM settings WHERE `key`='service_request_supervisor_id'");res.json({success:true,supervisor_id:Number(row?.value)||null});}
  catch(err){res.status(500).json({success:false,message:'تعذر قراءة إعداد المشرف'});}
});
router.put('/service-request-supervisor', async (req,res) => {
  try {
    const id=Number(req.body.supervisor_id);
    const user=await db.get("SELECT u.id,u.role,u.permissions,(SELECT permissions FROM roles WHERE name=u.role LIMIT 1) AS role_permissions FROM users u WHERE u.id=? AND (u.status='active' OR u.status IS NULL)",[id]);
    if(!user) return res.status(400).json({success:false,message:'اختر مستخدماً نشطاً'});
    let permissions=[];try{permissions=JSON.parse(user.permissions||user.role_permissions||'[]');}catch{}
    if(!['client_app:requests_view','client_app:requests_edit','client_app:requests_review'].every(permission=>require('../middleware/security').hasUserPermission({...user,permissions},permission)))return res.status(400).json({success:false,message:'المشرف يحتاج صلاحيات عرض الطلبات وتحديثها واعتماد مراجعتها'});
    const existing=await db.get("SELECT `key` FROM settings WHERE `key`='service_request_supervisor_id'");
    if(existing) await db.run("UPDATE settings SET `value`=? WHERE `key`='service_request_supervisor_id'",[String(id)]);
    else await db.run("INSERT INTO settings (`key`,`value`) VALUES ('service_request_supervisor_id',?)",[String(id)]);
    await logAudit(req,{action:'SERVICE_REQUEST_SUPERVISOR_SET',entity_type:'users',entity_id:id,details:'تعيين مشرف استقبال طلبات الخدمات'});
    res.json({success:true});
  } catch(err){console.error('supervisor setting',err);res.status(500).json({success:false,message:'تعذر حفظ إعداد المشرف'});}
});

/**
 * GET /api/admin/client-users
 * استعراض قائمة حسابات العملاء مع تفاصيل العميل والمشاريع المسموحة
 */
router.get('/', async (req, res) => {
  try {
    const users = await db.query(`
      SELECT 
        cu.id,
        cu.client_id,
        cu.email,
        cu.phone,
        cu.full_name,
        cu.role,
        cu.status,
        cu.two_factor_enabled,
        cu.last_login_at,
        cu.last_login_ip,
        cu.device_platform,
        cu.created_at,
        c.name AS client_name,
        c.company AS client_company,
        (SELECT COUNT(id) FROM client_project_access WHERE client_user_id = cu.id) AS assigned_projects_count
      FROM client_users cu
      LEFT JOIN clients c ON c.id = cu.client_id
      ORDER BY cu.id DESC
    `);

    res.json({
      success: true,
      count: users.length,
      users
    });
  } catch (err) {
    console.error('Admin Client Users List Error:', err);
    res.status(500).json({ success: false, message: 'حدث خطأ في جلب حسابات العملاء' });
  }
});

/**
 * GET /api/admin/client-users/stats
 * إحصائيات لوحة الإدارة (إجمالي العملاء، المستخدمين، المعلقة، والتطبيقات والرسائل)
 */
router.get('/stats', async (req, res) => {
  try {
    const clientsCount = await db.get(`SELECT COUNT(id) AS total FROM clients`);
    const usersCount = await db.get(`SELECT COUNT(id) AS total FROM client_users`);
    const suspendedCount = await db.get(`SELECT COUNT(id) AS total FROM client_users WHERE status != 'active'`);
    const activeAppsCount = await db.get(`SELECT COUNT(id) AS total FROM client_users WHERE status = 'active' AND (device_token IS NOT NULL OR last_login_at IS NOT NULL)`);
    const pendingMessagesCount = await db.get(`SELECT COUNT(id) AS total FROM client_messages WHERE status = 'open'`);
    const pendingServiceReqsCount = await db.get(`SELECT COUNT(id) AS total FROM service_requests WHERE status = 'new'`);

    res.json({
      success: true,
      stats: {
        total_clients: Number(clientsCount?.total || 0),
        total_users: Number(usersCount?.total || 0),
        suspended_users: Number(suspendedCount?.total || 0),
        active_apps: Number(activeAppsCount?.total || 0),
        pending_messages: Number(pendingMessagesCount?.total || 0),
        pending_service_requests: Number(pendingServiceReqsCount?.total || 0)
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'خطأ في جلب إحصائيات الإدارة' });
  }
});

// =========================================================================
// كتالوج الخدمات المعروضة للزوار والعملاء في بوابة العملاء
// =========================================================================
router.get('/services-catalog', async (req, res) => {
  try {
    const services = await db.query(`
      SELECT id, code, title, category, description, icon, is_active, display_order, created_at
      FROM engineering_services
      ORDER BY CASE category
        WHEN 'design' THEN 10 WHEN 'execution' THEN 20 WHEN 'finishing' THEN 30
        WHEN 'systems' THEN 40 WHEN 'infrastructure' THEN 50 WHEN 'consulting' THEN 60
        WHEN 'supply' THEN 70 ELSE 90 END, display_order ASC, id ASC
    `);
    res.json({ success: true, services: services || [] });
  } catch (err) {
    console.error('Fetch services catalog error:', err);
    res.status(500).json({ success: false, message: 'تعذر تحميل كتالوج الخدمات' });
  }
});

router.post('/services-catalog', async (req, res) => {
  try {
    const { code, title, category, description, icon, display_order, is_active } = req.body || {};
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle || cleanTitle.length > 200) return res.status(400).json({ success: false, message: 'اسم الخدمة مطلوب وبحد أقصى 200 حرف' });
    const cleanCode = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 50) || null;
    const duplicate = cleanCode ? await db.get('SELECT id FROM engineering_services WHERE code = ?', [cleanCode]) : null;
    if (duplicate) return res.status(409).json({ success: false, message: 'رمز الخدمة مستخدم مسبقاً' });
    const result = await db.run(`
      INSERT INTO engineering_services (code, title, category, description, icon, is_active, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [cleanCode, cleanTitle, String(category || 'general').trim().slice(0, 100), String(description || '').trim().slice(0, 2000), String(icon || 'fa-solid fa-compass-drafting').trim().slice(0, 100), is_active === false || is_active === 0 ? 0 : 1, parseDisplayOrder(display_order)]);
    const serviceId = result.lastID || result.lastInsertRowid || result.insertId || result.id;
    await logAudit(req, { action: 'ENGINEERING_SERVICE_CREATE', entity_type: 'engineering_services', entity_id: serviceId, details: `إضافة خدمة للبوابة: ${cleanTitle}` });
    res.status(201).json({ success: true, id: serviceId, message: 'تمت إضافة الخدمة وستظهر للزوار عند تفعيلها' });
  } catch (err) {
    console.error('Create service catalog error:', err);
    res.status(500).json({ success: false, message: 'تعذر إضافة الخدمة' });
  }
});

// كتالوج جاهز قابل للإدراج مرة واحدة؛ لا يستبدل الخدمات أو التعديلات الموجودة.
const RECOMMENDED_VISITOR_SERVICES = [
  ['ARCH-DESIGN', 'التصميم المعماري والإنشائي', 'design', 'إعداد المخططات المعمارية والإنشائية المتكاملة وفق احتياج المشروع والمتطلبات الفنية.', 'fa-solid fa-compass-drafting', 10],
  ['ENG-SUPERVISION', 'الإشراف الهندسي وإدارة المشاريع', 'design', 'متابعة التنفيذ وضبط الجودة والبرنامج الزمني والتنسيق بين أطراف المشروع.', 'fa-solid fa-helmet-safety', 20],
  ['GENERAL-CONTRACT', 'المقاولات العامة وتسليم المفتاح', 'execution', 'تنفيذ المشروع كاملاً من التجهيز وحتى التسليم وفق المواصفات والاتفاق المعتمد.', 'fa-solid fa-building', 30],
  ['BUILD-CONSTRUCT', 'تنفيذ المباني السكنية والتجارية', 'execution', 'تنفيذ الفلل والمباني والمنشآت التجارية بأعمال إنشائية منظمة ومتابعة مستمرة.', 'fa-solid fa-city', 40],
  ['RENOVATION', 'الترميم والتأهيل والصيانة', 'finishing', 'معالجة وتجديد المباني القائمة وتحسين كفاءتها ومظهرها.', 'fa-solid fa-screwdriver-wrench', 50],
  ['FINISHING', 'التشطيبات الداخلية والخارجية', 'finishing', 'أعمال التشطيبات المتكاملة للأسقف والجدران والأرضيات والواجهات.', 'fa-solid fa-paint-roller', 60],
  ['INTERIOR-DESIGN', 'التصميم والديكور الداخلي', 'finishing', 'تصميم المساحات الداخلية واختيار الخامات والألوان وتنفيذ الديكور.', 'fa-solid fa-couch', 70],
  ['WATER-SEWER', 'شبكات المياه والصرف الصحي', 'infrastructure', 'تصميم وتنفيذ شبكات المياه والصرف والتوصيلات الداخلية والخارجية.', 'fa-solid fa-faucet-drip', 80],
  ['ELECTRICAL', 'الأعمال الكهربائية', 'systems', 'تنفيذ التمديدات واللوحات والإنارة وأنظمة الحماية الكهربائية.', 'fa-solid fa-bolt', 90],
  ['SOLAR-ENERGY', 'أنظمة الطاقة الشمسية', 'systems', 'تصميم وتركيب حلول الطاقة الشمسية المناسبة للمباني والمنشآت.', 'fa-solid fa-solar-panel', 100],
  ['HVAC-FIRE', 'التكييف والتهوية وأنظمة الحريق', 'systems', 'حلول التكييف والتهوية والإنذار والإطفاء بما يلائم المشروع.', 'fa-solid fa-temperature-arrow-down', 110],
  ['PERMITS', 'المخططات والتراخيص الهندسية', 'consulting', 'إعداد المخططات والملفات المطلوبة للإجراءات والتراخيص الهندسية.', 'fa-solid fa-file-signature', 120],
  ['QUANTITY-SURVEY', 'حصر الكميات وإعداد المقايسات', 'consulting', 'إعداد جداول الكميات والمواصفات والتكلفة التقديرية للمشروع.', 'fa-solid fa-ruler-combined', 130],
  ['FEASIBILITY', 'دراسات الجدوى والتسعير الفني', 'consulting', 'تحليل الاحتياجات والتكلفة والبدائل وإعداد عرض فني أولي.', 'fa-solid fa-chart-line', 140],
  ['SURVEY', 'الرفع المساحي وتخطيط المواقع', 'infrastructure', 'رفع الموقع وتحديد المناسيب والحدود وتجهيز بيانات التخطيط والتنفيذ.', 'fa-solid fa-map-location-dot', 150],
  ['SUPPLY-INSTALL', 'توريد وتركيب المواد والمعدات', 'supply', 'توريد وتركيب المواد والمعدات ذات الصلة بالمشروع حسب المواصفات المعتمدة.', 'fa-solid fa-truck-fast', 160]
];

router.post('/services-catalog/add-recommended', async (req, res) => {
  try {
    let added = 0;
    let normalized = 0;
    const legacyCategories = new Set(['التصميم والإشراف', 'المقاولات', 'ترميم وصيانة', 'تشطيبات', 'بنية تحتية', 'أنظمة', 'استشارات', 'توريد', 'survey']);
    for (const [code, title, category, description, icon, displayOrder] of RECOMMENDED_VISITOR_SERVICES) {
      const exists = await db.get('SELECT id, category FROM engineering_services WHERE code = ?', [code]);
      if (exists) {
        if (legacyCategories.has(exists.category)) {
          await db.run('UPDATE engineering_services SET category = ? WHERE id = ?', [category, exists.id]);
          normalized += 1;
        }
        continue;
      }
      await db.run(`INSERT INTO engineering_services (code, title, category, description, icon, is_active, display_order) VALUES (?, ?, ?, ?, ?, 1, ?)`, [code, title, category, description, icon, displayOrder]);
      added += 1;
    }
    await logAudit(req, { action: 'ENGINEERING_SERVICE_RECOMMENDED_SEED', entity_type: 'engineering_services', entity_id: null, details: `إضافة ${added} خدمة مقترحة وتوحيد ${normalized} نوع خدمة في كتالوج الزوار` });
    res.json({ success: true, added, normalized, total: RECOMMENDED_VISITOR_SERVICES.length, message: added ? `تمت إضافة ${added} خدمة مقترحة وتنسيق ${normalized} خدمة` : normalized ? `تم تنسيق أنواع ${normalized} خدمة موجودة` : 'جميع الخدمات المقترحة موجودة ومنسقة مسبقاً' });
  } catch (err) {
    console.error('Add recommended services error:', err);
    res.status(500).json({ success: false, message: 'تعذر إضافة الخدمات المقترحة' });
  }
});

router.put('/services-catalog/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await db.get('SELECT id, title FROM engineering_services WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'الخدمة غير موجودة' });
    const { code, title, category, description, icon, display_order, is_active } = req.body || {};
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle || cleanTitle.length > 200) return res.status(400).json({ success: false, message: 'اسم الخدمة مطلوب وبحد أقصى 200 حرف' });
    const cleanCode = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 50) || null;
    const duplicate = cleanCode ? await db.get('SELECT id FROM engineering_services WHERE code = ? AND id != ?', [cleanCode, id]) : null;
    if (duplicate) return res.status(409).json({ success: false, message: 'رمز الخدمة مستخدم مسبقاً' });
    await db.run(`UPDATE engineering_services SET code = ?, title = ?, category = ?, description = ?, icon = ?, is_active = ?, display_order = ? WHERE id = ?`, [cleanCode, cleanTitle, String(category || 'general').trim().slice(0, 100), String(description || '').trim().slice(0, 2000), String(icon || 'fa-solid fa-compass-drafting').trim().slice(0, 100), is_active === false || is_active === 0 ? 0 : 1, parseDisplayOrder(display_order), id]);
    await logAudit(req, { action: 'ENGINEERING_SERVICE_UPDATE', entity_type: 'engineering_services', entity_id: id, details: `تعديل خدمة البوابة: ${existing.title} → ${cleanTitle}` });
    res.json({ success: true, message: 'تم حفظ تعديل الخدمة' });
  } catch (err) {
    console.error('Update service catalog error:', err);
    res.status(500).json({ success: false, message: 'تعذر تعديل الخدمة' });
  }
});

router.delete('/services-catalog/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await db.get('SELECT id, title FROM engineering_services WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'الخدمة غير موجودة' });
    const used = await db.get('SELECT COUNT(*) AS count FROM service_request_items WHERE service_id = ?', [id]);
    if (Number(used?.count || 0) > 0) return res.status(409).json({ success: false, message: 'لا يمكن حذف خدمة مرتبطة بطلبات سابقة؛ أخفها بدلاً من ذلك' });
    await db.run('DELETE FROM engineering_services WHERE id = ?', [id]);
    await logAudit(req, { action: 'ENGINEERING_SERVICE_DELETE', entity_type: 'engineering_services', entity_id: id, details: `حذف خدمة غير مستخدمة من البوابة: ${existing.title}` });
    res.json({ success: true, message: 'تم حذف الخدمة' });
  } catch (err) {
    console.error('Delete service catalog error:', err);
    res.status(500).json({ success: false, message: 'تعذر حذف الخدمة' });
  }
});

/**
 * GET /api/admin/client-users/messages
 * جلب جميع رسائل واستفسارات العملاء للإدارة مع الفلترة والإحصائيات
 */
router.get('/messages', async (req, res) => {
  try {
    const { status, project_id, search } = req.query;
    let query = `
      SELECT 
        cm.id,
        cm.client_user_id,
        cm.project_id,
        cm.direction,
        cm.subject,
        cm.body,
        cm.attachment_url,
        cm.priority,
        cm.status,
        cm.replied_by,
        cm.reply_body,
        cm.replied_at,
        cm.created_at,
        cu.full_name AS client_name,
        cu.email AS client_email,
        cu.phone AS client_phone,
        c.name AS company_name,
        p.name AS project_name,
        p.code AS project_code,
        u.username AS replied_by_username
      FROM client_messages cm
      JOIN client_users cu ON cm.client_user_id = cu.id
      LEFT JOIN clients c ON cu.client_id = c.id
      LEFT JOIN projects p ON cm.project_id = p.id
      LEFT JOIN users u ON cm.replied_by = u.id
      WHERE 1=1
    `;
    const params = [];

    if (status && status !== 'all') {
      query += ` AND cm.status = ?`;
      params.push(status);
    }
    if (project_id) {
      query += ` AND cm.project_id = ?`;
      params.push(project_id);
    }
    if (search) {
      query += ` AND (cm.subject LIKE ? OR cm.body LIKE ? OR cu.full_name LIKE ? OR cu.email LIKE ?)`;
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }

    query += ` ORDER BY cm.created_at DESC`;

    const messages = await db.query(query, params);

    const stats = await db.get(`
      SELECT 
        COUNT(*) AS total_count,
        SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS pending_count,
        SUM(CASE WHEN status = 'replied' THEN 1 ELSE 0 END) AS replied_count,
        SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed_count
      FROM client_messages
    `);

    res.json({
      success: true,
      messages: messages || [],
      stats: {
        total: Number(stats?.total_count || 0),
        pending: Number(stats?.pending_count || 0),
        replied: Number(stats?.replied_count || 0),
        closed: Number(stats?.closed_count || 0)
      }
    });
  } catch (err) {
    console.error('Fetch Admin Client Messages Error:', err);
    res.status(500).json({ success: false, message: 'خطأ أثناء جلب رسائل واستفسارات العملاء' });
  }
});

/**
 * POST /api/admin/client-users/messages/:id/reply
 * إرسال رد رسمي من الإدارة على رسالة أو استفسار العميل
 */
router.post('/messages/:id/reply', async (req, res) => {
  try {
    const messageId = parseInt(req.params.id, 10);
    const { reply_body, status } = req.body;

    if (!reply_body || !reply_body.trim()) {
      return res.status(400).json({ success: false, message: 'نص الرد مطلوب' });
    }

    const message = await db.get(`
      SELECT cm.*, cu.full_name, cu.email, cu.id as user_id 
      FROM client_messages cm
      JOIN client_users cu ON cm.client_user_id = cu.id
      WHERE cm.id = ?
    `, [messageId]);

    if (!message) {
      return res.status(404).json({ success: false, message: 'الرسالة غير موجودة' });
    }

    const newStatus = status || 'replied';
    const repliedBy = req.user?.id || 1;

    await db.run(`
      UPDATE client_messages
      SET reply_body = ?, replied_by = ?, replied_at = CURRENT_TIMESTAMP, status = ?
      WHERE id = ?
    `, [reply_body.trim(), repliedBy, newStatus, messageId]);

    // إرسال إشعار للعميل في تطبيقه
    try {
      await db.run(`
        INSERT INTO client_notifications (client_user_id, title, body, type, reference_type, reference_id, created_at)
        VALUES (?, 'رد جديد على استفسارك', ?, 'message', 'client_messages', ?, CURRENT_TIMESTAMP)
      `, [
        message.user_id,
        `قامت إدارة شركة رواسي عدن بالرد على استفسارك حول: "${message.subject}"`,
        messageId
      ]);
    } catch (notifErr) {
      console.warn('Failed to insert client notification for reply:', notifErr);
    }

    await logAudit(req, {
      action: 'CLIENT_MESSAGE_REPLIED',
      entity_type: 'client_messages',
      entity_id: messageId,
      details: `تم إرسال رد رسمي على رسالة العميل ${message.full_name} بخصوص: ${message.subject}`
    });

    res.json({ success: true, message: 'تم إرسال الرد للعميل بنجاح' });
  } catch (err) {
    console.error('Reply Client Message Error:', err);
    res.status(500).json({ success: false, message: 'حدث خطأ أثناء إرسال الرد للعميل' });
  }
});

/**
 * POST /api/admin/client-users/messages/:id/status
 * تحديث حالة رسالة العميل (open, replied, closed)
 */
router.post('/messages/:id/status', async (req, res) => {
  try {
    const messageId = parseInt(req.params.id, 10);
    const { status } = req.body;
    if (!['open', 'replied', 'closed'].includes(status)) {
      return res.status(400).json({ success: false, message: 'حالة غير صالحة' });
    }

    await db.run(`UPDATE client_messages SET status = ? WHERE id = ?`, [status, messageId]);
    res.json({ success: true, message: 'تم تحديث حالة الرسالة بنجاح' });
  } catch (err) {
    console.error('Update Message Status Error:', err);
    res.status(500).json({ success: false, message: 'خطأ في تحديث حالة الرسالة' });
  }
});

/**
 * GET /api/admin/client-users/:id/details
 * جلب التفاصيل الشاملة للعميل ومستخدميه وصلاحياته ومشاريعه وسجل النشاط
 */
router.get('/:id/details', async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    const user = await db.get(`
      SELECT 
        cu.*,
        c.name AS client_name,
        c.company AS client_company,
        c.phone AS client_phone,
        c.email AS client_email,
        c.address AS client_address
      FROM client_users cu
      LEFT JOIN clients c ON c.id = cu.client_id
      WHERE cu.id = ?
    `, [userId]);

    if (!user) {
      return res.status(404).json({ success: false, message: 'مستخدم العميل غير موجود' });
    }

    // المستخدمون المرتبطون بنفس العميل التجاري
    const linkedUsers = await db.query(`
      SELECT id, full_name, email, phone, role, status, last_login_at, created_at
      FROM client_users
      WHERE client_id = ?
      ORDER BY id DESC
    `, [user.client_id]);

    // الصلاحيات والمشاريع المصرح بها
    const projectAccess = await db.query(`
      SELECT 
        cpa.*,
        p.name AS project_name,
        p.code AS project_code,
        p.status AS project_status,
        p.contract_value
      FROM client_project_access cpa
      INNER JOIN projects p ON p.id = cpa.project_id
      WHERE cpa.client_user_id = ?
    `, [userId]);

    // سجل النشاط والتدقيق الخاص بهذا الحساب
    let auditLogs = [];
    try {
      auditLogs = await db.query(`
        SELECT id, action, details, ip_address, created_at
        FROM audit_logs
        WHERE entity_type = 'client_users' AND (entity_id = ? OR details LIKE ?)
        ORDER BY id DESC
        LIMIT 25
      `, [userId, `%${user.email}%`]);
    } catch {
      auditLogs = [];
    }

    res.json({
      success: true,
      user,
      linked_users: linkedUsers,
      project_access: projectAccess,
      audit_logs: auditLogs
    });
  } catch (err) {
    console.error('Fetch client user details error:', err);
    res.status(500).json({ success: false, message: 'حدث خطأ في تحميل تفاصيل الحساب' });
  }
});

/**
 * POST /api/admin/client-users
 * إنشاء حساب جديد لمستخدم عميل
 */
router.post('/', async (req, res) => {
  try {
    if (typeof req.body.password !== 'string' || req.body.password.length < 6 || req.body.password !== req.body.password_confirm) return res.status(400).json({success:false,message:'كلمة المرور وتأكيدها غير متطابقين'});
    const { client_id, email, password, full_name, phone, role, status, two_factor_enabled, project_ids } = req.body;

    if (!client_id || !email || !password || !full_name) {
      return res.status(400).json({
        success: false,
        message: 'الحقول المطلوبة: العميل، البريد الإلكتروني، كلمة المرور، الاسم الكامل'
      });
    }

    const parsedClientId = parseInt(client_id, 10);
    if (isNaN(parsedClientId)) {
      return res.status(400).json({
        success: false,
        message: 'معرف العميل غير صحيح'
      });
    }

    const cleanEmail = String(email).trim().toLowerCase();

    // التحقق من عدم تكرار البريد الإلكتروني
    const existing = await db.get(`SELECT id FROM client_users WHERE LOWER(email) = ?`, [cleanEmail]);
    if (existing) {
      return res.status(400).json({
        success: false,
        message: 'البريد الإلكتروني مسجل بالفعل لمستخدم آخر'
      });
    }

    // التحقق من وجود العميل في سجلات العملاء
    const client = await db.get(`SELECT id, name FROM clients WHERE id = ?`, [parsedClientId]);
    if (!client) {
      return res.status(404).json({
        success: false,
        message: 'العميل المحدد غير موجود في قاعدة البيانات'
      });
    }

    const salt = bcrypt.genSaltSync(10);
    const passwordHash = bcrypt.hashSync(String(password), salt);
    const userRole = ['owner', 'manager', 'viewer'].includes(role) ? role : 'viewer';
    const userStatus = ['active', 'inactive', 'suspended'].includes(status) ? status : 'active';
    const enable2fa = typeof two_factor_enabled === 'boolean' ? (two_factor_enabled ? 1 : 0) : 1;

    const result = await db.run(`
      INSERT INTO client_users 
      (client_id, email, phone, password_hash, full_name, role, status, two_factor_enabled, two_factor_pin, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, CURRENT_TIMESTAMP)
    `, [
      parsedClientId,
      cleanEmail,
      phone ? String(phone).trim() : null,
      passwordHash,
      String(full_name).trim(),
      userRole,
      userStatus,
      enable2fa
    ]);

    const newUserId = result.lastID || result.lastInsertRowid || result.id;

    // تعيين المشاريع المسموحة إذا تم تمريرها، أو التعيين التلقائي لمشاريع العميل إذا كان المالك أو المدير
    let targetProjectIds = Array.isArray(project_ids) && project_ids.length > 0 ? project_ids : [];
    
    if (targetProjectIds.length === 0) {
      const clientProjs = await db.query(`
        SELECT id FROM projects WHERE client_id = ?
      `, [parsedClientId]);
      targetProjectIds = clientProjs.map(p => p.id);
    }

    if (targetProjectIds.length > 0) {
      for (const pId of targetProjectIds) {
        await db.run(`
          INSERT INTO client_project_access 
          (client_user_id, project_id, can_view_progress, can_view_invoices, can_view_payments, can_view_reports, can_view_drawings, can_view_correspondence, can_approve_invoices, can_send_messages, granted_by)
          VALUES (?, ?, 1, 1, 1, 1, 1, 1, ?, 1, ?)
        `, [newUserId, pId, (userRole === 'owner' || userRole === 'manager') ? 1 : 0, req.user?.id || 1]);
      }
    }

    // تسجيل في سجل التدقيق
    await logAudit(req, {
      action: 'CLIENT_USER_CREATE',
      entity_type: 'client_users',
      entity_id: newUserId,
      details: `تم إنشاء حساب عميل جديد: ${full_name} (${cleanEmail}) للعميل التجاري ${client.name}`
    });

    res.json({
      success: true,
      message: 'تم إنشاء حساب العميل وتخصيص المشاريع بنجاح',
      user_id: newUserId,
      assigned_projects_count: targetProjectIds.length
    });
  } catch (err) {
    console.error('Create Client User Error:', err);
    res.status(500).json({ success: false, message: 'حدث خطأ في إنشاء حساب العميل: ' + (err.message || '') });
  }
});

/**
 * GET /api/admin/client-users/client-projects/:clientId
 * جلب قائمة المشاريع التابعة لعميل محدد لإتاحة اختيارها عند إضافة مستخدم
 */
router.get('/client-projects/:clientId', async (req, res) => {
  try {
    const clientId = parseInt(req.params.clientId, 10);
    const client = await db.get(`SELECT id, name FROM clients WHERE id = ?`, [clientId]);
    if (!client) {
      return res.json({ success: true, projects: [] });
    }

    const projects = await db.query(`
      SELECT id, name, code, status 
      FROM projects 
      WHERE client_id = ?
      ORDER BY id DESC
    `, [clientId]);

    res.json({ success: true, projects });
  } catch (err) {
    console.error('Error fetching client projects:', err);
    res.status(500).json({ success: false, message: 'خطأ في جلب مشاريع العميل' });
  }
});

/**
 * PUT /api/admin/client-users/:id
 * تعديل بيانات حساب العميل وحالته
 */
router.put('/:id', async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    const { full_name, phone, role, status, two_factor_enabled, two_factor_pin } = req.body;

    const user = await db.get(`SELECT id, full_name, status, role FROM client_users WHERE id = ?`, [userId]);
    if (!user) {
      return res.status(404).json({ success: false, message: 'المستخدم غير موجود' });
    }

    const updates = [];
    if(role&&role!==user.role&&!require('../middleware/security').hasUserPermission(req.user,'client_app:permissions'))return res.status(403).json({success:false,message:'تغيير دور حساب العميل يتطلب صلاحية تعيين الصلاحيات'});
    const params = [];

    if (full_name) { updates.push('full_name = ?'); params.push(String(full_name).trim()); }
    if (phone !== undefined) { updates.push('phone = ?'); params.push(phone ? String(phone).trim() : null); }
    if (role && ['owner', 'manager', 'viewer'].includes(role)) { updates.push('role = ?'); params.push(role); }
    if (status && ['active', 'inactive', 'suspended'].includes(status)) { 
      updates.push('status = ?'); 
      params.push(status);
      // إذا تم تجميد الحساب: مسح رمز الجهاز وإلغاء كل الجلسات، فلا تعود صالحة حتى لو أُعيد تفعيل الحساب
      if (status !== 'active') {
        updates.push('device_token = NULL');
        updates.push(BUMP_SESSION_SQL);
      }
    }
    if (typeof two_factor_enabled === 'boolean') { updates.push('two_factor_enabled = ?'); params.push(two_factor_enabled ? 1 : 0); }
    if (two_factor_pin) {
      const cleanPin = String(two_factor_pin).trim();
      if (isWeakClientPin(cleanPin)) {
        return res.status(400).json({ success: false, message: 'رمز الأمان يجب أن يكون 6 أرقام وألا يكون رمزاً افتراضياً أو سهلاً مثل 123456' });
      }
      updates.push('two_factor_pin = ?'); params.push(cleanPin);
    }

    if (updates.length > 0) {
      updates.push('updated_at = CURRENT_TIMESTAMP');
      params.push(userId);
      await db.run(`UPDATE client_users SET ${updates.join(', ')} WHERE id = ?`, params);
    }

    // سجل التدقيق
    await logAudit(req, {
      action: 'CLIENT_USER_UPDATE',
      entity_type: 'client_users',
      entity_id: userId,
      old_values: user,
      new_values: {full_name,phone,role,status,two_factor_enabled},
      details: `تحديث بيانات حساب العميل (${user.full_name}) - الحالة الجديدة: ${status || user.status}`
    });

    res.json({ success: true, message: 'تم تحديث بيانات الحساب بنجاح' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'حدث خطأ أثناء تعديل الحساب' });
  }
});

/**
 * POST /api/admin/client-users/:id/reset-password
 * إعادة تعيين كلمة مرور مستخدم العميل
 */
router.post('/:id/reset-password', async (req, res) => {
  try {
    if (req.body.new_password !== req.body.password_confirm) return res.status(400).json({success:false,message:'كلمة المرور وتأكيدها غير متطابقين'});
    const userId = parseInt(req.params.id, 10);
    const { new_password } = req.body;

    const password = String(new_password || '');
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'كلمة المرور يجب أن تتكون من 6 خانات على الأقل' });
    }

    const user = await db.get(`SELECT id, full_name, email FROM client_users WHERE id = ?`, [userId]);
    if (!user) {
      return res.status(404).json({ success: false, message: 'المستخدم غير موجود' });
    }

    const salt = bcrypt.genSaltSync(10);
    const hash = bcrypt.hashSync(password, salt);

    await db.run(`UPDATE client_users SET password_hash = ?, device_token = NULL, otp_code = NULL, otp_expires_at = NULL, ${BUMP_SESSION_SQL}, ${CLEAR_OTP_LOCK_SQL}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [hash, userId]);

    await logAudit(req, {
      action: 'CLIENT_USER_PASSWORD_RESET',
      entity_type: 'client_users',
      entity_id: userId,
      details: `تمت إعادة تعيين كلمة المرور لحساب العميل: ${user.full_name} (${user.email})`
    });

    res.json({ success: true, message: 'تمت إعادة تعيين كلمة المرور وإلغاء ربط الجهاز ورمز التحقق السابقين' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'خطأ في إعادة تعيين كلمة المرور' });
  }
});

const makeTempPassword = () => `Rawasi#${crypto.randomBytes(5).toString('base64url')}`;
const makeOtpCode = () => {
  let code;
  do { code = crypto.randomInt(100000, 1000000).toString(); } while (isWeakClientPin(code));
  return code;
};
const buildInviteText = ({ fullName, email, tempPassword, otpCode, portalUrl, message }) => {
  const greeting = String(message || `مرحباً ${fullName}، تم إنشاء حسابك في بوابة عملاء شركة رواسي عدن للهندسة والمقاولات.`).trim();
  return `${greeting}\n\nالبريد: ${email}\nكلمة المرور المؤقتة: ${tempPassword}\nرمز الأمان (OTP): ${otpCode}\nرابط الدخول: ${portalUrl}`;
};

// معاينة قابلة للتحرير: لا تحفظ كلمة مرور ولا رمزاً قبل تأكيد الإرسال.
router.get('/:id/invite-preview', async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    const user = await db.get(`SELECT id, full_name, email, phone, status FROM client_users WHERE id = ?`, [userId]);
    if (!user) return res.status(404).json({ success: false, message: 'حساب العميل غير موجود' });
    if (user.status !== 'active') return res.status(400).json({ success: false, message: 'لا يمكن إرسال دعوة لحساب غير نشط' });
    const portalUrl = `${req.protocol}://${req.get('host')}/client-app/`;
    res.json({
      success: true,
      preview: {
        user_id: user.id, full_name: user.full_name, email: user.email, phone: user.phone,
        temp_password: makeTempPassword(), otp_code: makeOtpCode(), expiry_days: 7,
        message: `مرحباً ${user.full_name}، تم إنشاء حسابك في بوابة عملاء شركة رواسي عدن للهندسة والمقاولات.`,
        portal_url: portalUrl
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'تعذر تجهيز معاينة دعوة التفعيل' });
  }
});

/**
 * POST /api/admin/client-users/:id/send-invite
 * يثبت بيانات الدخول فقط بعد مراجعة المدير وتأكيده للإرسال.
 */
router.post('/:id/send-invite', async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    const user = await db.get(`SELECT id, full_name, email, phone, status FROM client_users WHERE id = ?`, [userId]);
    if (!user) {
      return res.status(404).json({ success: false, message: 'حساب العميل غير موجود' });
    }

    if (user.status !== 'active') return res.status(400).json({ success: false, message: 'لا يمكن إرسال دعوة لحساب غير نشط' });
    const requested = req.body || {};
    const tempPassword = String(requested.temp_password || makeTempPassword()).trim();
    const otpCode = String(requested.otp_code || makeOtpCode()).trim();
    const expiryDays = Math.max(1, Math.min(30, Number(requested.expiry_days) || 7));
    const portalUrl = `${req.protocol}://${req.get('host')}/client-app/`;
    if (tempPassword.length < 10 || tempPassword.length > 128) {
      return res.status(400).json({ success: false, message: 'كلمة المرور المؤقتة يجب أن تكون بين 10 و128 حرفاً' });
    }
    if (!/^\d{6}$/.test(otpCode)) {
      return res.status(400).json({ success: false, message: 'رمز OTP يجب أن يتكون من 6 أرقام إنجليزية' });
    }
    if (isWeakClientPin(otpCode)) {
      return res.status(400).json({ success: false, message: 'رمز الأمان سهل التخمين (مثل 123456). اختر رمزاً آخر أو اترك الرمز المولَّد تلقائياً.' });
    }
    const message = String(requested.message || '').trim().slice(0, 600);
    const defaultShareText = buildInviteText({ fullName: user.full_name, email: user.email, tempPassword, otpCode, portalUrl, message });
    const whatsappShareText = String(requested.whatsapp_share_text || defaultShareText).trim().slice(0, 2500);
    if (!whatsappShareText) {
      return res.status(400).json({ success: false, message: 'نص رسالة واتساب لا يمكن أن يكون فارغاً' });
    }
    const salt = bcrypt.genSaltSync(10);
    const hash = bcrypt.hashSync(tempPassword, salt);

    // رمز الدعوة يصبح رمز الأمان الدائم للحساب (two_factor_pin)، لأن تسجيل الدخول يستبدل otp_code المؤقت.
    // يُحسب تاريخ الانتهاء في JavaScript ليعمل مع SQLite و MySQL معاً.
    const otpExpiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString();
    await db.run(`
      UPDATE client_users
      SET password_hash = ?, otp_code = ?, otp_expires_at = ?, two_factor_pin = ?, ${BUMP_SESSION_SQL}, ${CLEAR_OTP_LOCK_SQL}, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [hash, otpCode, otpExpiresAt, otpCode, userId]);

    await logAudit(req, {
      action: 'CLIENT_USER_INVITE_SENT',
      entity_type: 'client_users',
      entity_id: userId,
      details: `تم اعتماد وتجهيز دعوة تفعيل جديدة لحساب العميل: ${user.full_name} (صلاحية رمز التفعيل: ${expiryDays} أيام)`
    });

    res.json({
      success: true,
      message: 'تمت إنشاء بيانات الدعوة ورمز التفعيل بنجاح',
      invite_details: {
        user_id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        temp_password: tempPassword,
        otp_code: otpCode,
        portal_url: portalUrl,
        expiry_days: expiryDays,
        whatsapp_share_text: whatsappShareText
      }
    });
  } catch (err) {
    console.error('Send Invite Error:', err);
    res.status(500).json({ success: false, message: 'حدث خطأ أثناء تجهيز دعوة التفعيل' });
  }
});

/**
 * POST /api/admin/client-users/:id/revoke-sessions
 * إنهاء وإبطال جميع الجلسات الفعالة لحساب العميل عند تجميد الحساب أو الاشتباه بالسيادة الأجهزة
 */
router.post('/:id/revoke-sessions', async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    const user = await db.get(`SELECT id, full_name, email FROM client_users WHERE id = ?`, [userId]);
    if (!user) {
      return res.status(404).json({ success: false, message: 'حساب العميل غير موجود' });
    }

    // إبطال الجلسة ومسح التوكن وحظر الدخول
    await db.run(`
      UPDATE client_users 
      SET device_token = NULL, status = 'suspended', updated_at = CURRENT_TIMESTAMP 
      WHERE id = ?
    `, [userId]);

    await logAudit(req, {
      action: 'CLIENT_USER_SESSIONS_REVOKED',
      entity_type: 'client_users',
      entity_id: userId,
      details: `تم إبطال جميع جلسات الدخول وتجميد الحساب فوراً لحساب العميل: ${user.full_name}`
    });

    res.json({ success: true, message: 'تم إبطال جميع الجلسات الفعالة وتجميد الحساب بنجاح' });
  } catch (err) {
    console.error('Revoke Sessions Error:', err);
    res.status(500).json({ success: false, message: 'حدث خطأ أثناء إبطال الجلسات' });
  }
});

/**
 * GET /api/admin/client-users/:id/projects
 * جلب المشاريع المخصصة للمستخدم
 */
router.get('/:id/projects', async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    const access = await db.query(`
      SELECT 
        cpa.*,
        p.name AS project_name,
        p.code AS project_code,
        p.status AS project_status
      FROM client_project_access cpa
      INNER JOIN projects p ON p.id = cpa.project_id
      WHERE cpa.client_user_id = ?
    `, [userId]);

    res.json({ success: true, access });
  } catch (err) {
    res.status(500).json({ success: false, message: 'خطأ في جلب صلاحيات المشاريع' });
  }
});

/**
 * POST /api/admin/client-users/:id/projects
 * تحديث صلاحيات الوصول التفصيلية للمشاريع
 */
router.post('/:id/projects', async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    const { projects } = req.body; // Array of { project_id, can_view_progress, can_view_invoices, can_view_payments, can_view_reports, can_view_drawings, can_approve_invoices, can_send_messages }

    if (!Array.isArray(projects)) {
      return res.status(400).json({ success: false, message: 'صيغة البيانات غير صحيحة' });
    }

    const user = await db.get(`SELECT id, full_name FROM client_users WHERE id = ?`, [userId]);
    if (!user) {
      return res.status(404).json({ success: false, message: 'حساب العميل غير موجود' });
    }

    // حذف الصلاحيات السابقة وإعادة الإدراج بتفصيل دقيق
    await db.run(`DELETE FROM client_project_access WHERE client_user_id = ?`, [userId]);

    for (const p of projects) {
      await db.run(`
        INSERT INTO client_project_access 
        (client_user_id, project_id, can_view_progress, can_view_invoices, can_view_payments, can_view_reports, can_view_drawings, can_view_correspondence, can_approve_invoices, can_send_messages, granted_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        userId,
        p.project_id,
        p.can_view_progress !== undefined ? (p.can_view_progress ? 1 : 0) : 1,
        p.can_view_invoices !== undefined ? (p.can_view_invoices ? 1 : 0) : 1,
        p.can_view_payments !== undefined ? (p.can_view_payments ? 1 : 0) : 1,
        p.can_view_reports !== undefined ? (p.can_view_reports ? 1 : 0) : 1,
        p.can_view_drawings !== undefined ? (p.can_view_drawings ? 1 : 0) : 1,
        p.can_view_correspondence !== undefined ? (p.can_view_correspondence ? 1 : 0) : 1,
        p.can_approve_invoices !== undefined ? (p.can_approve_invoices ? 1 : 0) : 0,
        p.can_send_messages !== undefined ? (p.can_send_messages ? 1 : 0) : 1,
        req.user?.id || 1
      ]);
    }

    await logAudit(req, {
      action: 'CLIENT_USER_PERMISSIONS_UPDATE',
      entity_type: 'client_users',
      entity_id: userId,
      details: `تم تحديث مصفوفة الصلاحيات والمشاريع لـ ${user.full_name} (${projects.length} مشروع)`
    });

    res.json({ success: true, message: 'تم تحديث صلاحيات المشاريع بنجاح' });
  } catch (err) {
    console.error('Update client projects error:', err);
    res.status(500).json({ success: false, message: 'خطأ في تحديث صلاحيات المشاريع' });
  }
});

/**
 * DELETE /api/admin/client-users/:id
 * حذف حساب مستخدم العميل نهائياً
 */
router.delete('/:id', async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    const user = await db.get(`SELECT id, full_name, email FROM client_users WHERE id = ?`, [userId]);
    if (!user) {
      return res.status(404).json({ success: false, message: 'حساب العميل غير موجود' });
    }

    // حذف الصلاحيات والمشاريع المرتبطة أولاً
    await db.run(`DELETE FROM client_project_access WHERE client_user_id = ?`, [userId]);
    // حذف حساب العميل
    await db.run(`DELETE FROM client_users WHERE id = ?`, [userId]);

    await logAudit(req, {
      action: 'CLIENT_USER_DELETE',
      entity_type: 'client_users',
      entity_id: userId,
      details: `تم حذف حساب مستخدم العميل (${user.full_name} - ${user.email}) نهائياً`
    });

    res.json({ success: true, message: `تم حذف حساب العميل (${user.full_name}) بنجاح` });
  } catch (err) {
    console.error('Delete Client User Error:', err);
    res.status(500).json({ success: false, message: 'حدث خطأ أثناء حذف حساب العميل' });
  }
});

// =========================================================================
// مسارات إدارة طلبات خدمات العملاء والزوار (Service Requests Management)
// =========================================================================

/**
 * GET /api/admin/client-users/service-requests
 * استعراض كافة طلبات خدمات العملاء والزوار مع الفلترة والإحصائيات
 */
router.get('/service-requests', async (req, res) => {
  try {
    const { status, source, search } = req.query;
    let query = `
      SELECT 
        sr.id,
        sr.request_no,
        sr.client_user_id,
        sr.source,
        sr.client_name,
        sr.phone,
        sr.email,
        sr.project_name,
        sr.project_type,
        sr.location,
        sr.description,
        sr.estimated_budget,
        sr.currency,
        sr.expected_start_date,
        sr.notes,
        sr.attachments,
        sr.status,
        sr.assigned_to,
        sr.admin_notes,
        sr.quoted_amount,
        sr.verification_code,
        sr.created_at,
        sr.updated_at,
        u.username AS assigned_username,
        COALESCE(u.full_name, u.username) AS assigned_name,
        (
          SELECT GROUP_CONCAT(service_title, ' | ') 
          FROM service_request_items 
          WHERE request_id = sr.id
        ) AS requested_services_text
      FROM service_requests sr
      LEFT JOIN users u ON sr.assigned_to = u.id
      WHERE 1=1
    `;
    const params = [];

    if(isScopedRequestSupervisor(req.user)){query+=' AND sr.assigned_to = ?';params.push(req.user.id);}
    if (status && status !== 'all') {
      query += ` AND sr.status = ?`;
      params.push(status);
    }
    if (source && source !== 'all') {
      query += ` AND sr.source = ?`;
      params.push(source);
    }
    if (search) {
      query += ` AND (sr.request_no LIKE ? OR sr.client_name LIKE ? OR sr.phone LIKE ? OR sr.project_name LIKE ?)`;
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }

    query += ` ORDER BY sr.id DESC`;

    const requests = await db.query(query, params);
    const archiveRows=await db.query('SELECT `key` FROM settings WHERE `key` LIKE ?',['service_request_archive_%']);
    const archiveSet=new Set((archiveRows||[]).map(row=>row.key));

    // إحصائيات الطلبات
    const stats = await db.get(`
      SELECT 
        COUNT(*) AS total_count,
        SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS new_count,
        SUM(CASE WHEN status = 'under_review' THEN 1 ELSE 0 END) AS review_count,
        SUM(CASE WHEN status = 'pricing' THEN 1 ELSE 0 END) AS pricing_count,
        SUM(CASE WHEN status = 'quoted' THEN 1 ELSE 0 END) AS quoted_count,
        SUM(CASE WHEN status = 'converted' THEN 1 ELSE 0 END) AS converted_count,
        SUM(CASE WHEN source = 'guest' THEN 1 ELSE 0 END) AS guest_count,
        SUM(CASE WHEN source = 'registered_client' THEN 1 ELSE 0 END) AS registered_count
      FROM service_requests ${isScopedRequestSupervisor(req.user)?'WHERE assigned_to = ?':''}
    `,isScopedRequestSupervisor(req.user)?[req.user.id]:[]);

    // جلب قائمة الموظفين للإسناد
    const candidates = await db.query(`SELECT u.id,u.username,u.full_name AS name,u.role,u.permissions,(SELECT permissions FROM roles WHERE name=u.role LIMIT 1) AS role_permissions FROM users u WHERE u.status = 'active' OR u.status IS NULL`);
    const engineers=!(await canAssignRequests(req.user))?[]:(candidates||[]).filter(isRequestSupervisor).map(({id,username,name,role})=>({id,username,name,role}));

    res.json({
      success: true,
      requests: (requests || []).map(r=>({...r,is_archived:archiveSet.has(retention.archiveKey(r.id))})),
      engineers: engineers || [],
      stats: {
        total: Number(stats?.total_count || 0),
        new: Number(stats?.new_count || 0),
        review: Number(stats?.review_count || 0),
        pricing: Number(stats?.pricing_count || 0),
        quoted: Number(stats?.quoted_count || 0),
        converted: Number(stats?.converted_count || 0),
        guest: Number(stats?.guest_count || 0),
        registered: Number(stats?.registered_count || 0)
      }
    });
  } catch (err) {
    console.error('Fetch service requests error:', err);
    res.status(500).json({ success: false, message: 'خطأ في جلب طلبات الخدمات' });
  }
});

/**
 * GET /api/admin/client-users/service-requests/:id
 * تفاصيل طلب خدمة محدد مع الخدمات المختارة والمرفقات
 */
router.get('/service-requests/workflow-access', async (req,res) => {
  const can=permission=>require('../middleware/security').hasUserPermission(req.user,permission);
  res.set('Cache-Control','no-store');
  res.json({success:true,access:{user_id:req.user.id,can_view:can('client_app:requests_view'),can_edit:can('client_app:requests_edit'),can_review:can('client_app:requests_review'),can_convert:can('client_app:requests_convert'),can_assign_supervisor:canAssignServiceRequests(req.user),can_assign:await canAssignRequests(req.user),can_clarify:canAssignServiceRequests(req.user),is_scoped_supervisor:isScopedRequestSupervisor(req.user),is_manager:req.user.role==='admin'}});
});

router.get('/service-requests/notification-stream', (req,res) => {
  res.set({'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Accel-Buffering':'no'});
  res.flushHeaders();
  const refresh = () => res.write('event: refresh\ndata: {}\n\n');
  const unsubscribe = workflow.subscribe(refresh);
  const heartbeat = setInterval(()=>res.write(': heartbeat\n\n'),20000);
  const expiry = setTimeout(()=>res.end(),5*60*1000);
  res.once('close',()=>{unsubscribe();clearInterval(heartbeat);clearTimeout(expiry);});
  refresh();
});

router.get('/service-requests/pricing-catalog', async (req,res) => {
  try {
    const [rates,services]=await Promise.all([workflow.rates(db,null),db.query('SELECT id,title FROM engineering_services WHERE is_active=1 ORDER BY title')]);
    res.json({success:true,rates,services});
  } catch(err) { return workflowFailure(res,err); }
});

router.post('/service-requests/pricing-catalog', async (req,res) => {
  if(req.user.role!=='admin')return res.status(403).json({success:false,message:'اعتماد التعرفة متاح لمدير الإدارة فقط'});
  try {
    const id=await db.transaction(tx=>workflow.saveRate(tx,req.body,req.user.id));
    return res.status(201).json({success:true,id,message:'اعتُمدت تعرفة الخدمة'});
  } catch(err) {return workflowFailure(res,err);}
});

router.get('/service-requests/contacts', async (req,res) => {
  try {
    const users=await db.query("SELECT u.id,u.username,u.full_name AS name,u.role,u.permissions,(SELECT permissions FROM roles WHERE name=u.role LIMIT 1) AS role_permissions FROM users u WHERE u.status='active' OR u.status IS NULL");
    const contacts=(users||[]).filter(u=>{let permissions=[];try{permissions=JSON.parse(u.permissions||u.role_permissions||'[]');}catch{}return require('../middleware/security').hasUserPermission({...u,permissions},'client_app:requests_view');}).map(({id,username,name,role})=>({id,username,name,role}));
    res.json({success:true,contacts});
  }catch{res.status(500).json({success:false,message:'تعذر تحميل جهات التواصل'});}
});

router.get('/service-requests/inbox', async (req,res) => {
  try {
    const userId=Number(req.user.id),admin=req.user.role==='admin',scope=isScopedRequestSupervisor(req.user)?' AND sr.assigned_to=?':'',params=isScopedRequestSupervisor(req.user)?[userId]:[];
    const incoming=admin?"'message_from_client','message_pending_approval'":"'message_from_client'";
    const rows=await db.query(`SELECT sr.id,sr.request_no,sr.client_name,sr.updated_at,
      (SELECT MAX(e.id) FROM service_request_events e WHERE e.request_id=sr.id AND (e.event_type IN (${incoming}) OR e.event_type=?)) AS last_incoming,
      (SELECT MAX(e.id) FROM service_request_events e WHERE e.request_id=sr.id AND e.event_type='message_from_client') AS last_guest,
      (SELECT MAX(e.id) FROM service_request_events e WHERE e.request_id=sr.id AND e.event_type='message_to_client') AS last_reply,
      (SELECT MAX(e.id) FROM service_request_events e WHERE e.request_id=sr.id AND (e.event_type IN ('message_from_client','message_to_client','message_pending_approval','message_declined') OR e.event_type IN (?,?))) AS last_message
      FROM service_requests sr WHERE 1=1 ${scope} ORDER BY sr.updated_at DESC,sr.id DESC`,[`internal_to_${userId}`,`internal_to_${userId}`,`internal_read_to_${userId}`,...params]);
    const prefix=`staff_message_read_${userId}_`;
    const marks=await db.query('SELECT `key`,value FROM settings WHERE `key` LIKE ?',[prefix+'%']);
    const read=new Map((marks||[]).map(row=>[row.key,Number(row.value)||0]));
    res.set('Cache-Control','no-store');
    res.json({success:true,conversations:(rows||[]).filter(r=>r.last_message).map(r=>({id:r.id,request_no:r.request_no,client_name:r.client_name,updated_at:r.updated_at,unread:Number(r.last_incoming||0)>(read.get(prefix+r.id)||0),reply_status:r.last_guest?(Number(r.last_reply||0)>Number(r.last_guest)?'replied':'unanswered'):'none'}))});
  }catch(err){console.error('service request inbox',err);res.status(500).json({success:false,message:'تعذر تحميل المراسلات'});}
});

router.post('/service-requests/:id/read-messages', async (req,res) => {
  try {
    const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<=0)return res.status(400).json({success:false,message:'رقم الطلب غير صالح'});
    const request=await db.get('SELECT id FROM service_requests WHERE id=?',[id]);if(!request)return res.status(404).json({success:false,message:'الطلب غير موجود'});
    const row=await db.get('SELECT MAX(id) AS id FROM service_request_events WHERE request_id=?',[id]);const key=`staff_message_read_${Number(req.user.id)}_${id}`,value=String(Number(row?.id)||0);
    await db.transaction(async tx=>{const existing=await tx.get('SELECT `key` FROM settings WHERE `key`=?',[key]);if(existing)await tx.run('UPDATE settings SET value=? WHERE `key`=?',[value,key]);else await tx.run('INSERT INTO settings (`key`,value) VALUES (?,?)',[key,value]);});
    res.json({success:true});
  }catch(err){console.error('mark messages read',err);res.status(500).json({success:false,message:'تعذر تحديث حالة القراءة'});}
});

router.get('/service-requests/work-queue', async (req,res) => {
  try {
    const userId = Number(req.user.id);
    const edit = hasUserPermission(req.user,'client_app:requests_edit');
    const reviewer = edit && hasUserPermission(req.user,'client_app:requests_review');
    const support = canAssignServiceRequests(req.user);
    const assign = edit && await canAssignRequests(req.user);
    const manager = req.user.role === 'admin';
    const scope = isScopedRequestSupervisor(req.user) ? 'AND sr.assigned_to = ?' : '';
    const notArchived = "NOT EXISTS (SELECT 1 FROM settings a WHERE a.key = 'service_request_archive_' || sr.id)";
    const rows = await db.query(`
      WITH actionable AS (
        SELECT sr.id, sr.request_no, sr.client_name, sr.updated_at,
          CASE
            WHEN ? AND sr.status = 'pending_manager'
              AND EXISTS (SELECT 1 FROM service_request_quotes q WHERE q.request_id=sr.id AND q.state='pending_manager') THEN 'approve'
            WHEN ? AND sr.status = 'awaiting_catalog' THEN 'catalog'
            WHEN ? AND sr.status = 'new' AND sr.assigned_to IS NULL THEN 'assign'
            WHEN ? AND sr.assigned_to = ? AND sr.status IN ('new','under_review') THEN 'review'
            WHEN ? AND sr.assigned_to = ? AND sr.status IN ('pricing','client_changes','manager_changes') THEN 'pricing'
            WHEN ? AND sr.status = 'clarification' AND EXISTS (
              SELECT 1 FROM service_request_events e WHERE e.request_id=sr.id AND e.event_type='message_from_client' AND e.id>(
                SELECT MAX(c.id) FROM service_request_events c WHERE c.request_id=sr.id AND c.event_type='clarification_opened'
              )
            ) THEN 'clarification'
          END AS action
        FROM service_requests sr WHERE ${notArchived} ${scope}
      )
      SELECT id, request_no, client_name, updated_at, action FROM actionable
      WHERE action IS NOT NULL ORDER BY updated_at ASC, id ASC LIMIT 30
    `,[Number(manager),Number(manager),Number(assign),Number(reviewer),userId,Number(reviewer),userId,Number(edit&&support),...(scope?[userId]:[])]);
    const intake = support ? await db.get(`
      SELECT COUNT(*) AS count FROM service_requests sr
      WHERE sr.status='new' AND sr.assigned_to IS NULL AND ${notArchived}
    `) : null;
    res.set('Cache-Control','no-store');
    res.json({success:true,actions:rows,unassigned_new:intake?.count ?? null});
  } catch(err){workflowFailure(res,err);}
});

router.get('/service-requests/alerts', async (req,res) => {
  try {
    const admin=req.user.role==='admin';
    const customerSupport=canAssignServiceRequests(req.user);
    const unanswered=`EXISTS (SELECT 1 FROM service_request_events guest WHERE guest.request_id=sr.id AND guest.event_type='message_from_client' AND guest.id > COALESCE((SELECT MAX(reply.id) FROM service_request_events reply WHERE reply.request_id=sr.id AND reply.event_type IN ('message_pending_approval','message_approved','message_rejected','message_to_client')),0))`;
    const returnedMessage=`EXISTS (SELECT 1 FROM service_request_events d WHERE d.request_id=sr.id AND d.event_type='message_declined' AND d.id > COALESCE((SELECT MAX(n.id) FROM service_request_events n WHERE n.request_id=sr.id AND n.event_type IN ('message_pending_approval','message_to_client')),0))`;
    const internal=`EXISTS (SELECT 1 FROM service_request_events i WHERE i.request_id=sr.id AND i.event_type='internal_to_${Number(req.user.id)}')`;
    const work=admin ? `(sr.status='pending_manager' OR EXISTS (SELECT 1 FROM service_request_events e WHERE e.request_id=sr.id AND e.event_type='message_pending_approval') OR ${unanswered} OR ${internal})` : `((sr.assigned_to=? AND (sr.status IN ('new','under_review','pricing','client_changes','manager_changes') OR ${unanswered} OR ${returnedMessage})) OR ${internal}${customerSupport?" OR sr.status='new'":''})`;
    const rows=await db.query(`SELECT sr.id,sr.request_no,sr.client_name,sr.status,sr.updated_at,
      (SELECT COUNT(*) FROM service_request_events e WHERE e.request_id=sr.id AND e.event_type='message_pending_approval') AS pending_messages
      FROM service_requests sr WHERE ${isScopedRequestSupervisor(req.user)?`sr.assigned_to=${Number(req.user.id)} AND `:''}
        (${work} OR EXISTS (SELECT 1 FROM notifications n WHERE n.request_id=sr.id AND n.user_id=? AND n.read_at IS NULL))
      ORDER BY sr.updated_at DESC, sr.id DESC LIMIT 100`,admin?[req.user.id]:[req.user.id,req.user.id]);
    res.set('Cache-Control','no-store');
    res.json({success:true,alerts:(rows||[]).map(r=>({id:r.id,request_no:r.request_no,client_name:r.client_name,status:r.status,pending_messages:admin?Number(r.pending_messages||0):0,updated_at:r.updated_at}))});
  } catch(err){console.error('guest request alerts',err);res.status(500).json({success:false,message:'تعذر تحميل تنبيهات ردود الزوار'});}
});

router.put('/service-requests/:id/archive',async(req,res)=>{
  if(req.user.role!=='admin')return res.status(403).json({success:false,message:'الأرشفة متاحة للمدير العام فقط'});
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1||typeof req.body.archived!=='boolean')return res.status(400).json({success:false,message:'حدد حالة الأرشفة'});
  try{if(!await retention.setArchived(id,req.body.archived))return res.status(404).json({success:false,message:'الطلب غير موجود'});await logAudit(req,{action:'SERVICE_REQUEST_ARCHIVE',entity_type:'service_requests',entity_id:id,details:req.body.archived?'حفظ الطلب في الأرشيف':'إلغاء أرشفة الطلب'});res.json({success:true,archived:req.body.archived});}catch{res.status(500).json({success:false,message:'تعذر تحديث الأرشيف'});}
});
router.delete('/service-requests/:id',async(req,res)=>{
  if(req.user.role!=='admin')return res.status(403).json({success:false,message:'الحذف متاح للمدير العام فقط'});
  const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,message:'رقم الطلب غير صالح'});
  try{const removed=await retention.deleteRequest(id);if(!removed)return res.status(404).json({success:false,message:'الطلب غير موجود'});await logAudit(req,{action:'SERVICE_REQUEST_DELETE',entity_type:'service_requests',entity_id:id,details:`حذف الطلب ${removed.request_no} يدوياً`});res.json({success:true,cleanupPending:removed.cleanupPending,message:removed.cleanupPending?'تم حذف الطلب؛ إزالة بعض المرفقات قيد المتابعة':'تم حذف الطلب ومحتوياته'});}catch(err){console.error('request deletion',err);res.status(500).json({success:false,message:'تعذر حذف الطلب'});}
});
router.get('/service-requests/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const request = await db.get(`
      SELECT 
        sr.*,
        u.username AS assigned_username,
        COALESCE(u.full_name, u.username) AS assigned_name
      FROM service_requests sr
      LEFT JOIN users u ON sr.assigned_to = u.id
      WHERE sr.id = ?
    `, [id]);

    if (!request) {
      return res.status(404).json({ success: false, message: 'الطلب غير موجود' });
    }

    const items = await db.query(`
      SELECT sri.*, es.code, es.icon, es.category
      FROM service_request_items sri
      LEFT JOIN engineering_services es ON sri.service_id = es.id
      WHERE sri.request_id = ?
    `, [id]);
    await db.run('UPDATE service_request_events SET event_type=? WHERE request_id=? AND event_type=?',[`internal_read_to_${Number(req.user.id)}`,id,`internal_to_${Number(req.user.id)}`]);
    await db.run('UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE request_id=? AND user_id=? AND read_at IS NULL',[id,req.user.id]);
    const quotes = await db.query('SELECT * FROM service_request_quotes WHERE request_id = ? ORDER BY version DESC', [id]);
    const events = await db.query('SELECT * FROM service_request_events WHERE request_id = ? ORDER BY id DESC', [id]);

    let attachments = [];
    try {
      attachments = request.attachments ? JSON.parse(request.attachments) : [];
    } catch {
      attachments = [];
    }

    res.json({
      success: true,
      request: {
        ...request,
        attachments,
        items: items || [], quotes, events,
        rates: await workflow.rates(db, request.currency || 'YER'),
        proposed: await db.query(`SELECT a.item_id,a.note FROM request_approvals a WHERE a.request_id=? AND a.action='rate_requested'
          AND NOT EXISTS (SELECT 1 FROM request_approvals b WHERE b.request_id=a.request_id AND b.item_id=a.item_id AND b.action='rate_approved' AND b.id>a.id)
          ORDER BY a.id DESC`,[id])
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'خطأ في جلب تفاصيل الطلب' });
  }
});

/**
 * PUT /api/admin/client-users/service-requests/:id
 * تحديث حالة طلب الخدمة، تعيين موظف، حفظ عرض السعر وملاحظات الإدارة
 */
router.put('/service-requests/:id/assignee', async (req,res) => {
  // الإسناد للمدير العام أو خدمة العملاء (صلاحية تحديد المشرف)، ولا يملكه مشرف مقيّد حتى لنفسه
  if(!(await canAssignRequests(req.user)))return res.status(403).json({success:false,message:'إسناد الطلبات يتم من خدمة العملاء أو المدير العام'});
  const id=Number(req.params.id), assigneeId=Number(req.body.assigned_to);
  if(!Number.isSafeInteger(id)||id<=0||!Number.isSafeInteger(assigneeId)||assigneeId<=0)return res.status(400).json({success:false,message:'حدد الموظف أو المهندس المسؤول'});
  try {
    const assignee=await findRequestSupervisor(assigneeId);
    if(!isRequestSupervisor(assignee))return res.status(400).json({success:false,message:'اختر مشرفاً نشطاً يملك صلاحيات عرض الطلبات وتحديثها واعتماد مراجعتها'});
    const saved=await db.transaction(async tx=>{
      const request=await tx.get('SELECT id FROM service_requests WHERE id=?',[id]);if(!request)return false;
      await tx.run('UPDATE service_requests SET assigned_to=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',[assigneeId,id]);
      await tx.run('INSERT INTO service_request_events (request_id,actor_type,actor_id,event_type,message) VALUES (?,?,?,?,?)',[id,'staff',req.user.id,'request_assigned',`تم إسناد الطلب للمستخدم ${assigneeId}`]);
      await workflow.notifyStaff(tx,id,[assigneeId],'request_assigned','تم إسناد طلب خدمات إليك');
      return true;
    });
    if(!saved)return res.status(404).json({success:false,message:'الطلب غير موجود'});
    workflow.broadcast();
    await logAudit(req,{action:'SERVICE_REQUEST_ASSIGNED',entity_type:'service_requests',entity_id:id,details:`إسناد الطلب للمستخدم ${assigneeId}`});
    res.json({success:true});
  } catch(err){console.error('assign service request',err);res.status(500).json({success:false,message:'تعذر تعيين المسؤول'});}
});

router.put('/service-requests/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { status, assigned_to, admin_notes } = req.body;
    if (req.body.quoted_amount !== undefined) return res.status(400).json({success:false,message:'يُحتسب مبلغ العرض من التعرفة المعتمدة'});

    const request = await db.get(`SELECT * FROM service_requests WHERE id = ?`, [id]);
    if (!request) {
      return res.status(404).json({ success: false, message: 'الطلب غير موجود' });
    }
    // تغيير المسؤول من مسار التحديث العام يخضع لنفس قاعدة الإسناد (خدمة العملاء أو المدير العام)
    if(assigned_to!==undefined && Number(assigned_to||0)!==Number(request.assigned_to||0) && !(await canAssignRequests(req.user))) return res.status(403).json({success:false,message:'إسناد الطلبات يتم من خدمة العملاء أو المدير العام'});
    if(isScopedRequestSupervisor(req.user) && ((assigned_to!==undefined && Number(assigned_to)!==Number(request.assigned_to)) || status==='rejected')) return res.status(403).json({success:false,message:'تغيير المسؤول أو رفض الطلب غير متاح للمشرف'});

    const newStatus = status || request.status;
    if (!['new', 'under_review', 'pricing', 'rejected'].includes(newStatus) || !['new', 'under_review', 'pricing', 'rejected', 'client_changes', 'manager_changes'].includes(request.status)) {
      return res.status(409).json({success:false,message:'استخدم إجراءات اعتماد العرض لتغيير هذه الحالة'});
    }
    const newAssignedTo = assigned_to !== undefined ? (assigned_to ? parseInt(assigned_to, 10) : null) : request.assigned_to;
    if (newAssignedTo && Number(newAssignedTo)!==Number(request.assigned_to) && !isRequestSupervisor(await findRequestSupervisor(newAssignedTo))) return res.status(400).json({success:false,message:'اختر مشرفاً نشطاً يملك صلاحيات عرض الطلبات وتحديثها واعتماد مراجعتها'});
    const newAdminNotes = admin_notes !== undefined ? admin_notes : request.admin_notes;
    if (newStatus === 'pricing' && request.status !== 'pricing') {
      if (!isReviewer(req.user,{assigned_to:newAssignedTo})) return res.status(403).json({success:false,message:'اعتماد المراجعة متاح للمشرف المسند إليه الطلب'});
      if (!newAssignedTo) return res.status(400).json({success:false,message:'عيّن المشرف المسؤول أولاً'});
      if (!String(newAdminNotes || '').trim()) return res.status(400).json({success:false,message:'سجّل نتيجة مراجعة المتطلبات والكميات في ملاحظات الإدارة الهندسية قبل التسعير'});
    }
    await db.transaction(async tx=>{
      const saved=await tx.run(`UPDATE service_requests SET status=?,assigned_to=?,admin_notes=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND status=? AND COALESCE(assigned_to,0)=?`,[newStatus,newAssignedTo,newAdminNotes,id,request.status,request.assigned_to||0]);
      if(!saved.changes)throw workflow.error(409,'تغيرت حالة الطلب أو المشرف، أعد فتحه');
      await workflow.event(tx,id,'staff',req.user.id,'request_updated',`الحالة: ${newStatus}؛ المسؤول: ${newAssignedTo || 'غير معين'}؛ ملاحظات المراجعة: ${newAdminNotes || 'لا يوجد'}`);
      if(newStatus!==request.status) {
        const labels={new:'عاد الطلب إلى قائمة الطلبات الجديدة',under_review:'الطلب قيد المراجعة',pricing:'بدأ إعداد عرض السعر',rejected:'تم تحديث قرار الطلب'};
        await workflow.notifyClient(tx,request,labels[newStatus],`تحديث على الطلب ${request.request_no}`);
      }
      if(newAssignedTo!==request.assigned_to)
        await workflow.notifyStaff(tx,id,[newAssignedTo],'request_assigned',`أُسند إليك الطلب ${request.request_no}`);
    });
    workflow.broadcast();

    await logAudit(req, {
      action: 'SERVICE_REQUEST_UPDATED',
      entity_type: 'service_requests',
      entity_id: id,
      details: `تم تحديث حالة طلب الخدمة (${request.request_no}) إلى [${newStatus}]`
    });

    res.json({
      success: true,
      message: 'تم تحديث بيانات الطلب بنجاح'
    });
  } catch (err) {
    if(err.statusCode)return workflowFailure(res,err);
    console.error('Update service request error:', err);
    res.status(500).json({ success: false, message: 'خطأ في تحديث بيانات الطلب' });
  }
});

/**
 * POST /api/admin/client-users/service-requests/:id/convert-to-project
 * تحويل طلب الخدمة إلى مشروع رسمي في النظام
 */
router.post('/service-requests/:id/message', async (req,res) => {
  const id=Number(req.params.id), message=String(req.body.message||'').trim();
  if(!message || message.length>4000) return res.status(400).json({success:false,message:'أدخل رسالة لا تزيد عن 4000 حرف'});
  try {
    const pending=await db.transaction(async tx=>{
      const request=await tx.get('SELECT id,client_user_id,request_no,source,status FROM service_requests WHERE id=?',[id]);
      if(!request)throw workflow.error(404,'الطلب غير موجود');
      const clarification=request.status==='clarification';
      if(clarification && !canAssignServiceRequests(req.user))throw workflow.error(403,'مراسلات الاستفسار يتولاها فريق خدمة العملاء');
      const pending=request.source==='guest' && !clarification && !(req.user.role==='admin' && req.body.send_direct===true);
      await workflow.event(tx,id,'staff',req.user.id,pending?'message_pending_approval':'message_to_client',message);
      if(!pending)await workflow.notifyClient(tx,request,'رسالة جديدة بشأن طلبك',`لديك رسالة جديدة بشأن الطلب ${request.request_no}`);
      return pending;
    });
    workflow.broadcast();
    res.json({success:true,pending_approval:pending});
  } catch(err) {return workflowFailure(res,err);}
});

router.post('/service-requests/:id/internal-message', async (req,res) => {
  const id=Number(req.params.id), recipient=Number(req.body.recipient_id), message=String(req.body.message||'').trim();
  if(!Number.isSafeInteger(id)||id<=0||!Number.isSafeInteger(recipient)||recipient<=0||!message||message.length>4000)return res.status(400).json({success:false,message:'اختر المستلم واكتب رسالة لا تزيد عن 4000 حرف'});
  try {
    const user=await findRequestSupervisor(recipient);let permissions=[];try{permissions=JSON.parse(user?.permissions||user?.role_permissions||'[]');}catch{}
    if(!user||!require('../middleware/security').hasUserPermission({...user,permissions},'client_app:requests_view'))return res.status(400).json({success:false,message:'المستلم غير نشط أو لا يملك صلاحية عرض الطلبات'});
    const request=await db.get('SELECT id FROM service_requests WHERE id=?',[id]);if(!request)return res.status(404).json({success:false,message:'الطلب غير موجود'});
    await db.run('INSERT INTO service_request_events (request_id,actor_type,actor_id,event_type,message) VALUES (?,?,?,?,?)',[id,'staff',req.user.id,`internal_to_${recipient}`,message]);
    await db.run('UPDATE service_requests SET updated_at=CURRENT_TIMESTAMP WHERE id=?',[id]);
    res.json({success:true});
  }catch(err){console.error('internal service message',err);res.status(500).json({success:false,message:'تعذر إرسال الرسالة الداخلية'});}
});

router.post('/service-requests/:id/message-decision', async (req,res) => {
  if(req.user.role!=='admin') return res.status(403).json({success:false,message:'اعتماد الرد متاح للمدير العام فقط'});
  const id=Number(req.params.id),eventId=Number(req.body.event_id),decision=req.body.decision,note=String(req.body.note||'').trim();
  if(!Number.isSafeInteger(id)||!Number.isSafeInteger(eventId)||!['approve','reject'].includes(decision)||note.length>4000||(decision==='reject'&&!note))return res.status(400).json({success:false,message:'أدخل ملاحظات المدير عند رفض الرد'});
  try {const result=await db.transaction(async tx=>{
    const event=await tx.get("SELECT id,message FROM service_request_events WHERE id=? AND request_id=? AND event_type='message_pending_approval'",[eventId,id]);
    if(!event)return false;
    const changed=await tx.run("UPDATE service_request_events SET event_type=? WHERE id=? AND request_id=? AND event_type='message_pending_approval'",[decision==='approve'?'message_approved':'message_rejected',eventId,id]);
    if(!changed.changes)return false;
    await tx.run('INSERT INTO service_request_events (request_id,actor_type,actor_id,event_type,message) VALUES (?,?,?,?,?)',[id,'manager',req.user.id,decision==='approve'?'message_to_client':'message_declined',decision==='approve'?event.message:note]);
    if(decision==='reject')await tx.run("UPDATE service_requests SET updated_at=CURRENT_TIMESTAMP WHERE id=?",[id]);
    return true;
  }); if(!result)return res.status(409).json({success:false,message:'الرد لم يعد بانتظار الاعتماد'});res.json({success:true});}catch(err){console.error('message approval',err);res.status(500).json({success:false,message:'تعذر تسجيل القرار'});}
});

router.post('/service-requests/:id/clarification', async (req,res) => {
  const id=Number(req.params.id), action=req.body.action, note=String(req.body.note||'').trim();
  if (!['open','resolve'].includes(action) || !note || note.length>4000) return res.status(400).json({success:false,message:'أدخل سبب الاستفسار أو خلاصة التوضيح'});
  try {
    const requestNo=await db.transaction(async tx=>{
      const request=await tx.get('SELECT * FROM service_requests WHERE id=?',[id]);
      if(!request)throw workflow.error(404,'الطلب غير موجود');
      const support=canAssignServiceRequests(req.user);
      if(action==='open'){
        if(!support && !isReviewer(req.user,request))throw workflow.error(403,'الإجراء متاح للمشرف المسند أو خدمة العملاء');
        if(!reviewStates.includes(request.status))throw workflow.error(409,'لا يمكن فتح استفسار في الحالة الحالية');
        const recipients=await workflow.support(tx);
        if(!recipients.length)throw workflow.error(409,'لا يوجد حساب خدمة عملاء متاح');
        await tx.run("UPDATE service_requests SET status='clarification',updated_at=CURRENT_TIMESTAMP WHERE id=?",[id]);
        await workflow.event(tx,id,'staff',req.user.id,'clarification_opened',note);
        await workflow.notifyStaff(tx,id,recipients,'clarification_opened',`يحتاج الطلب ${request.request_no} إلى توضيح`);
      } else {
        if(!support)throw workflow.error(403,'إغلاق الاستفسار متاح لخدمة العملاء');
        if(request.status!=='clarification')throw workflow.error(409,'الطلب ليس في مرحلة الاستفسار');
        const reply=await tx.get(`SELECT id FROM service_request_events WHERE request_id=? AND event_type='message_from_client'
          AND id>(SELECT MAX(id) FROM service_request_events WHERE request_id=? AND event_type='clarification_opened')`, [id,id]);
        if(!reply)throw workflow.error(409,'انتظر رد العميل قبل إغلاق الاستفسار');
        await tx.run("UPDATE service_requests SET status='under_review',updated_at=CURRENT_TIMESTAMP WHERE id=?",[id]);
        await workflow.event(tx,id,'staff',req.user.id,'clarification_resolved',note);
        await workflow.notifyStaff(tx,id,[request.assigned_to],'clarification_resolved',`اكتمل توضيح الطلب ${request.request_no} وعاد للمراجعة`);
        await workflow.notifyClient(tx,request,'اكتمل توضيح الطلب',`عاد الطلب ${request.request_no} للمهندس المشرف`);
      }
      return request.request_no;
    });
    workflow.broadcast();
    return res.json({success:true,request_no:requestNo,status:action==='open'?'clarification':'under_review',
      message:action==='open'?'تم تحويل الطلب إلى خدمة العملاء للتوضيح':'تم إغلاق الاستفسار وإعادة الطلب للمشرف'});
  } catch(err){return workflowFailure(res,err);}
});

router.post('/service-requests/:id/custom-rate', async (req,res) => {
  const id=Number(req.params.id),itemId=Number(req.body.item_id),note=String(req.body.note||'').trim();
  const approving=req.body.action==='approve';
  if (!['propose','approve'].includes(req.body.action) || (!approving && (!note || note.length>4000)))
    return res.status(400).json({success:false,message:'أدخل وصف البند ونتيجة التنسيق الهاتفي مع الإدارة'});
  try {
    const data=await db.transaction(async tx=>{
      const request=await tx.get('SELECT * FROM service_requests WHERE id=?',[id]);
      const item=await tx.get('SELECT * FROM service_request_items WHERE id=? AND request_id=?',[itemId,id]);
      if(!request || !item)throw workflow.error(404,'البند غير موجود في الطلب');
      if(approving){
        if(req.user.role!=='admin')throw workflow.error(403,'اعتماد التعرفة متاح لمدير الإدارة فقط');
        const proposal=await tx.get(`SELECT action FROM request_approvals WHERE request_id=? AND item_id=?
          AND action IN ('rate_requested','rate_approved') ORDER BY id DESC LIMIT 1`,[id,itemId]);
        if(request.status!=='awaiting_catalog' || proposal?.action!=='rate_requested')throw workflow.error(409,'لا يوجد طلب تسعير معلّق لهذا البند');
        if (!item.custom_description && Number(req.body.service_id)!==Number(item.service_id))throw workflow.error(400,'اختر نفس نوع الخدمة الرئيسية للبند');
        const catalogId=await workflow.saveRate(tx,{...req.body,currency:request.currency||'YER'},req.user.id);
        await workflow.approval(tx,id,req.user.id,'rate_approved',{itemId,catalogId,note});
        const other=await tx.get(`SELECT a.id FROM request_approvals a WHERE a.request_id=? AND a.action='rate_requested'
          AND NOT EXISTS (SELECT 1 FROM request_approvals b WHERE b.request_id=a.request_id AND b.item_id=a.item_id AND b.action='rate_approved' AND b.id>a.id)`,[id]);
        const status=other?'awaiting_catalog':request.resume_status||'pricing';
        await tx.run('UPDATE service_requests SET status=?,resume_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',[status,other?request.resume_status:null,id]);
        await workflow.event(tx,id,'manager',req.user.id,'rate_approved','اعتُمدت تعرفة جديدة في الكتالوج');
        await workflow.notifyStaff(tx,id,[request.assigned_to],'rate_approved',`اعتُمدت تسعيرة بند في الطلب ${request.request_no}`);
        return {catalog_id:catalogId,status,message:'اعتُمدت التعرفة وأصبحت متاحة للمشرف'};
      }
      if(!isReviewer(req.user,request))throw workflow.error(403,'طلب اعتماد تسعيرة متاح للمشرف المسند إليه الطلب');
      if(![...pricingStates,'awaiting_catalog'].includes(request.status))throw workflow.error(409,'أكمل مراجعة الطلب أولاً');
      const existing=await tx.get(`SELECT action FROM request_approvals WHERE request_id=? AND item_id=?
        AND action IN ('rate_requested','rate_approved') ORDER BY id DESC LIMIT 1`,[id,itemId]);
      if(existing?.action==='rate_requested')throw workflow.error(409,'سبق إرسال هذا البند لاعتماد التسعيرة');
      const managers=await workflow.managers(tx);
      if(!managers.length)throw workflow.error(409,'لا يوجد مدير إدارة نشط');
      await tx.run("UPDATE service_requests SET status='awaiting_catalog',resume_status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
        [request.status==='awaiting_catalog'?request.resume_status:request.status,id]);
      await workflow.approval(tx,id,req.user.id,'rate_requested',{itemId,note});
      await workflow.event(tx,id,'staff',req.user.id,'rate_requested',note);
      await workflow.notifyStaff(tx,id,managers,'rate_requested',`البند في الطلب ${request.request_no} بانتظار اعتماد تسعيرة`);
      return {status:'awaiting_catalog',message:'تم إرسال البند الجديد لاعتماد تسعيرته'};
    });
    workflow.broadcast();
    return res.json({success:true,...data});
  } catch(err){return workflowFailure(res,err);}
});

router.post('/service-requests/:id/pricing-preview', async (req,res) => {
  try {
    const result=await db.transaction(async tx=>{
      const request=await tx.get('SELECT * FROM service_requests WHERE id=?',[Number(req.params.id)]);
      if(!request)throw workflow.error(404,'الطلب غير موجود');
      if(!isReviewer(req.user,request))throw workflow.error(403,'التسعير متاح للمشرف المسند إليه الطلب');
      if(!pricingStates.includes(request.status))throw workflow.error(409,'أكمل مراجعة الطلب أولاً');
      return workflow.priceRequest(tx,request,req.body.lines);
    });
    return res.json({success:true,...result});
  } catch(err){return workflowFailure(res,err);}
});

router.post('/service-requests/:id/quote', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const details = String(req.body.details || '').trim(), duration = String(req.body.duration || '').trim();
    if (!details || !duration || details.length > 12000 || duration.length > 200 || req.body.amount !== undefined)
      return res.status(400).json({success:false,message:'أدخل تفاصيل العرض والمدة واختر التعرفات؛ يُحسب المبلغ تلقائيًا'});
    const result = await db.transaction(async tx => {
      const request = await tx.get('SELECT * FROM service_requests WHERE id = ?', [id]);
      if (!request) return {status:404,message:'الطلب غير موجود'};
      if (!isReviewer(req.user,request))return {status:403,message:'التحويل متاح للمشرف المسند إليه الطلب'};
      if (!pricingStates.includes(request.status))
        return {status:409,message:'عيّن المسؤول وأكمل مراجعة الطلب قبل إعداد العرض'};
      const managers=await workflow.managers(tx);
      if(!managers.length)return {status:409,message:'لا يوجد مدير إدارة نشط لاستلام العرض'};
      const {amount,lines}=await workflow.priceRequest(tx,request,req.body.lines);
      const version = Number((await tx.get('SELECT MAX(version) AS version FROM service_request_quotes WHERE request_id = ?', [id])).version || 0) + 1;
      const quote=await tx.run('INSERT INTO service_request_quotes (request_id,version,details,duration,amount,currency,state,created_by,lines_json) VALUES (?,?,?,?,?,?,?,?,?)', [id,version,details,duration,amount,request.currency || 'YER','pending_manager',req.user.id,JSON.stringify(lines)]);
      await tx.run("UPDATE service_requests SET status='pending_manager', updated_at=CURRENT_TIMESTAMP WHERE id=?",[id]);
      await tx.run('INSERT INTO service_request_events (request_id,actor_type,actor_id,event_type,message) VALUES (?,?,?,?,?)',[id,'staff',req.user.id,'quote_submitted',`عرض رقم ${version} بانتظار موافقة المدير العام`]);
      await workflow.approval(tx,id,req.user.id,'quote_submitted',{quoteId:quote.lastInsertRowid});
      await workflow.notifyStaff(tx,id,managers,'quote_submitted',`الطلب ${request.request_no} بانتظار موافقة مدير الإدارة`);
      return {status:200,version,amount,request_no:request.request_no,request_status:'pending_manager',
        message:`تم تحويل الطلب ${request.request_no} — بانتظار موافقة مدير الإدارة`};
    });
    if(result.status===200)workflow.broadcast();
    res.status(result.status).json({success:result.status===200,...result});
  } catch (err) { return workflowFailure(res,err); }
});

router.post('/service-requests/:id/manager-decision', async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({success:false,message:'اعتماد العرض متاح للمدير العام فقط'});
  const decision = req.body.decision, note = String(req.body.note || '').trim();
  if (!['approve','return'].includes(decision) || (decision === 'return' && !note) || note.length > 4000) return res.status(400).json({success:false,message:'حدد القرار وأدخل سبب الإعادة إن وجد'});
  try {
    const result = await db.transaction(async tx => {
      const id = Number(req.params.id), quote = await tx.get("SELECT * FROM service_request_quotes WHERE request_id=? AND state='pending_manager' ORDER BY version DESC LIMIT 1",[id]);
      if (!quote) return {status:409,message:'لا يوجد عرض سعر بانتظار موافقة المدير. أرسل العرض للموافقة أولاً.'};
      if (Number(req.body.quote_id) !== Number(quote.id)) return {status:409,message:'تغير عرض السعر؛ أعد فتح الطلب لمراجعة العرض الحالي.'};
      const updated = await tx.run("UPDATE service_requests SET status=?, quoted_amount=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending_manager'",[decision === 'approve' ? 'quoted' : 'manager_changes',decision === 'approve' ? quote.amount : null,id]);
      if (!updated.changes) return {status:409,message:'حالة الطلب تغيرت'};
      await tx.run('UPDATE service_request_quotes SET state=?, approved_by=?, approved_at=CURRENT_TIMESTAMP WHERE id=? AND state=?',[decision === 'approve' ? 'sent' : 'returned',req.user.id,quote.id,'pending_manager']);
      await tx.run('INSERT INTO service_request_events (request_id,actor_type,actor_id,event_type,message) VALUES (?,?,?,?,?)',[id,'manager',req.user.id,decision === 'approve' ? 'quote_approved' : 'quote_returned',note]);
      const request=await tx.get('SELECT id,request_no,client_user_id,assigned_to FROM service_requests WHERE id=?',[id]);
      const approved=decision==='approve';
      const message=approved?`تم إرسال عرض السعر للعميل · ${request.request_no}`:`أُعيد الطلب ${request.request_no} للمشرف للتعديل`;
      await workflow.approval(tx,id,req.user.id,approved?'quote_approved':'quote_returned',{quoteId:quote.id,note});
      await workflow.notifyStaff(tx,id,[request.assigned_to],approved?'quote_approved':'quote_returned',message);
      if(approved)await workflow.notifyClient(tx,request,'عرض سعر رسمي جاهز',`عرض السعر الخاص بالطلب ${request.request_no} جاهز لمراجعتك`);
      return {status:200,message,request_status:approved?'quoted':'manager_changes'};
    });
    if(result.status===200)workflow.broadcast();
    res.status(result.status).json({success:result.status===200,...result});
  } catch(err) { console.error('manager quote decision',err); res.status(500).json({success:false,message:'تعذر تسجيل القرار'}); }
});

router.post('/service-requests/:id/convert-to-project', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({success:false,message:'رقم الطلب غير صالح'});
    const result = await require('../services/serviceRequestConversionService').convertServiceRequest(db, id, req.user.id);
    await logAudit(req, {action:'SERVICE_REQUEST_CONVERTED',entity_type:'service_requests',entity_id:id,details:`تم تحويل طلب الخدمة (${result.requestNo}) إلى مشروع (${result.projectName}) بكود (${result.projectCode})`});
    res.json({success:true,message:`تم تحويل الطلب بنجاح إلى مشروع جديد بكود: ${result.projectCode}`,project_id:result.projectId,project_code:result.projectCode,cost_center_id:result.costCenterId});
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({success:false,message:err.message});
    console.error('Convert to project error:', err);
    res.status(500).json({success:false,message:'حدث خطأ أثناء تحويل الطلب إلى مشروع'});
  }
});

module.exports = router;
