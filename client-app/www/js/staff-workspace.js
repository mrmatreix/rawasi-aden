'use strict';
(()=>{
 const $=id=>document.getElementById(id),state={token:sessionStorage.getItem('rawasi_staff_token')||'',user:null,access:null,request:null,quote:null,tempToken:null,engineers:[],inbox:[],inboxFilter:'all',actionIds:new Set(),preferencesKey:null};
 const base='/api/admin/client-users/service-requests';
 let quoteSelection=()=>[], alertStream;
 function notice(message){$('notice').textContent=message||'';}
 function show(id,visible){$(id).classList.toggle('hidden',!visible);}
 async function api(path,options={}){const response=await fetch(path,{...options,headers:{'Content-Type':'application/json',...(state.token?{Authorization:'Bearer '+state.token}:{}),...(options.headers||{})}});const data=await response.json();if(!response.ok||data.success===false)throw new Error(data.message||'تعذر تنفيذ العملية');return data;}
 function post(path,body,method='POST'){return api(path,{method,body:JSON.stringify(body)});}
 function task(fn){return async event=>{event?.preventDefault();try{notice('');await fn(event);}catch(error){notice(error.message||'تعذر الاتصال بالخادم');}};}
 async function finishLogin(result){if(result.requires2FA){state.tempToken=result.tempToken;show('pinForm',true);return;}if(!result.token)throw new Error(result.message||'تعذر تسجيل الدخول');state.token=result.token;try{await api('/api/auth/staff-access');}catch(error){state.token='';throw error;}sessionStorage.setItem('rawasi_staff_token',state.token);state.user=result.user;await loadRequests();}
 $('loginForm').addEventListener('submit',task(async()=>finishLogin(await post('/api/auth/login',{username:$('username').value,password:$('password').value}))));
 $('pinForm').addEventListener('submit',task(async()=>finishLogin(await post('/api/auth/verify-2fa',{tempToken:state.tempToken,code:$('pin').value}))));
 async function loadRequests(){await api('/api/auth/staff-access');const [who,access,result]=await Promise.all([api('/api/auth/me'),api(base+'/workflow-access'),api(base)]);state.user=who.user||who.data?.user||state.user;state.access=access.access;loadListPreferences();state.engineers=result.engineers||[];show('defaultSupervisor',!!state.access.can_assign_supervisor);if(state.access.can_assign_supervisor){const field=$('defaultSupervisorSelect');field.replaceChildren(new Option('اختر المشرف',''));for(const u of state.engineers)field.add(new Option(u.name||u.username,u.id));try{const setting=await api('/api/admin/client-users/service-request-supervisor');field.value=String(setting.supervisor_id||'');$('currentDefaultSupervisor').textContent=field.selectedOptions[0]?.value?field.selectedOptions[0].textContent:setting.supervisor_id?'المشرف السابق غير متاح':'غير محدد';}catch(error){notice(error.message);}}show('login',false);show('notificationArea',true);show('staffNavigation',true);if(!alertStream){alertStream=new EventSource(base+'/notification-stream');alertStream.addEventListener('refresh',refreshAlerts);}document.body.classList.remove('staff-detail-open');show('workspace',true);show('detail',false);show('staffAccount',false);$('greeting').textContent='مرحباً، '+(state.user?.full_name||state.user?.username||'فريق العمل');const list=$('requests');list.replaceChildren();await refreshAlerts();for(const req of result.requests||[]){const card=document.createElement('div');card.className='card';card.dataset.requestId=req.id;card.dataset.assignee=req.assigned_to??'';card.dataset.createdAt=req.created_at||'';const heading=document.createElement('strong');heading.textContent=req.request_no+' — '+(req.client_name||'زائر');const description=document.createElement('p');description.className='muted';description.textContent=req.requested_services_text||'طلب خدمة';const status=document.createElement('span');status.className='staff-status';status.textContent=RequestWorkflow.statusText(req.status);const button=document.createElement('button');button.textContent='فتح الطلب';button.addEventListener('click',task(()=>openRequest(req.id)));card.append(heading,description,status,button);list.append(card);}if(!list.childElementCount)list.textContent='لا توجد طلبات متاحة حالياً.';filterRequests();}
 async function openRequest(id){const [data,contacts]=await Promise.all([api(base+'/'+id),api(base+'/contacts')]);state.request=data.request;state.quote=(state.request.quotes||[])[0]||null;const r=state.request;$('title').textContent=r.request_no;$('summary').textContent=[r.client_name,r.phone,r.location,r.description].filter(Boolean).join(' — ');renderGuestPricing(r);renderConversation(r.events||[]);try{await post(base+'/'+id+'/read-messages',{});await refreshAlerts();}catch(error){notice(error.message||'تعذر تحديث حالة القراءة');}$('notes').value=r.admin_notes||'';$('details').value=state.quote?.details||'';$('duration').value=state.quote?.duration||'';$('amount').value=state.quote?.amount??r.quoted_amount??'';const select=$('assignee');select.replaceChildren(new Option('اختر المشرف',''));for(const u of state.engineers)select.add(new Option(u.name||u.username,u.id));select.value=String(r.assigned_to||'');const recipients=$('recipient');recipients.replaceChildren(new Option('العميل','visitor'));for(const u of contacts.contacts||[])if(Number(u.id)!==Number(state.access.user_id))recipients.add(new Option(u.name||u.username,u.id));const edit=!!state.access.can_edit,manager=!!state.access.is_manager;show('statusUpdate',edit&&state.user?.role!=='service_supervisor'&&['new','under_review','pricing','rejected'].includes(r.status));$('statusSelect').value=r.status||'new';show('assignment',edit&&!!state.access.can_assign);show('review',edit&&state.access.can_review&&Number(r.assigned_to)===Number(state.access.user_id)&&['new','under_review'].includes(r.status));show('quote',edit&&state.access.can_review&&Number(r.assigned_to)===Number(state.access.user_id)&&['pricing','client_changes','manager_changes'].includes(r.status));quoteSelection=RequestWorkflow.mount($('requestPricing'),{request:r,access:state.access,amount:$('amount'),submit:$('submitQuote'),send:(action,body)=>post(action==='pricing-catalog'?base+'/pricing-catalog':base+'/'+id+'/'+action,body),reload:()=>openRequest(id),report:notice,getCatalog:()=>api(base+'/pricing-catalog')});show('manager',manager&&state.quote?.state==='pending_manager'&&r.status==='pending_manager');$('sendMessage').disabled=!edit||(r.status==='clarification'&&!state.access.can_clarify);renderAttachments(r);renderPending(r,manager);show('staffAccount',false);show('workspace',true);document.body.classList.add('staff-detail-open');show('detail',true);}
 function filterRequests(){
   const query=$('staffSearch').value.trim().toLocaleLowerCase();
   const filter=$('staffListFilter').value, oldest=$('staffListSort').value==='oldest';
   const list=$('requests');
   const cards=[...list.querySelectorAll('[data-request-id]')];
   cards.sort((a,b)=>{
     const order=a.dataset.createdAt.localeCompare(b.dataset.createdAt)||Number(a.dataset.requestId)-Number(b.dataset.requestId);
     return oldest?order:-order;
   });
   let matches=0;
   for(const card of cards){
     const inFilter=filter==='all'||filter==='mine'&&Number(card.dataset.assignee)===Number(state.access?.user_id)||
       filter==='action'&&state.actionIds.has(Number(card.dataset.requestId));
     card.hidden=!inFilter||!card.textContent.toLocaleLowerCase().includes(query);
     if(!card.hidden)matches++;
     list.append(card);
   }
   list.querySelector('[data-empty-filter]')?.remove();
   if(cards.length&&!matches){
     const empty=document.createElement('p');
     empty.dataset.emptyFilter='';
     empty.textContent='لا توجد طلبات مطابقة.';
     list.append(empty);
   }
 }
 $('staffSearch').addEventListener('input',filterRequests);
 function loadListPreferences(){
   const key='rawasi-staff-list:'+state.access.user_id;
   if(state.preferencesKey===key)return;
   state.preferencesKey=key;
   let saved={};
   try { saved=JSON.parse(localStorage.getItem(key)||'{}')||{}; } catch {}
   for(const [id,key] of [['staffListFilter','filter'],['staffListSort','sort']]){
     const select=$(id);
     select.value=[...select.options].some(option=>option.value===saved[key])?saved[key]:select.options[0].value;
   }
 }
 for(const id of ['staffListFilter','staffListSort'])$(id).addEventListener('change',()=>{
   try { if(state.preferencesKey)localStorage.setItem(state.preferencesKey,JSON.stringify({filter:$('staffListFilter').value,sort:$('staffListSort').value})); } catch {}
   filterRequests();
 });
 const actionTargets={
   approve:['مراجعة الاعتماد','manager'],catalog:['مراجعة التعرفة','requestPricing'],
   assign:['إسناد الطلب','assignment'],review:['مراجعة الطلب','review'],
   pricing:['إعداد عرض السعر','requestPricing'],clarification:['مراجعة رد العميل','history']
 };
 async function refreshWorkQueue(){
   const account=state.access?.user_id;
   const list=$('staffActionList');
   try {
     const data=await api(base+'/work-queue');
     if(!state.token||state.access?.user_id!==account)return;
     $('staffUnassignedCount').textContent=data.unassigned_new??'—';
     state.actionIds=new Set(data.actions.map(item=>Number(item.id)));
     const rows=data.actions.map(item=>{
       const [label,target]=actionTargets[item.action];
       const row=document.createElement('div');
       row.className='staff-action-row';
       const title=document.createElement('strong');
       title.textContent=item.request_no+' — '+(item.client_name||'عميل');
       const button=document.createElement('button');
       button.type='button';
       button.textContent=label;
       button.addEventListener('click',task(async()=>{
         await openRequest(item.id);
         const section=$(target);
         const visible=section&&!section.classList.contains('hidden');
         const focus=visible?section:$('title');
         focus.tabIndex=-1;focus.focus({preventScroll:true});focus.scrollIntoView({block:'start'});
       }));
       row.append(title,button);return row;
     });
     list.replaceChildren(...rows);
     if(!rows.length)list.textContent='لا توجد طلبات تنتظر إجراءً منك حالياً.';
     if($('staffListFilter').value==='action')filterRequests();
   } catch {
     if(state.access?.user_id===account)list.textContent='تعذر تحديث الإجراءات. يمكنك إعادة المحاولة بتحديث الطلبات.';
   }
 }
 function renderGuestPricing(request) {
 const summary=$('guestPricingSummary');
 summary.hidden=request.source!=='guest';
 if(summary.hidden)return;
 let estimate;
 try { estimate=JSON.parse(request.initial_estimate_json||'null'); } catch {}
 const money=value=>Number(value).toLocaleString('ar-YE')+' '+(request.currency||'YER');
 $('guestBudgetSummary').textContent=request.estimated_budget==null?'لم تُحدد':money(request.estimated_budget);
 $('guestEstimateSummary').textContent=!estimate?'—':(estimate.amount==null?'يُحدد بعد المراجعة':money(estimate.amount))+
   (estimate.pending?' · بنود تحتاج مراجعة: '+estimate.pending:'');
 }
 function renderConversation(events){const target=$('history');target.replaceChildren();const labels={message_from_client:'العميل',message_to_client:'رواسي عدن',message_pending_approval:'رد بانتظار اعتماد المدير',message_declined:'ملاحظات المدير على الرد',quote_returned:'ملاحظات المدير على العرض'};const filtered=events.filter(e=>labels[e.event_type]||/^internal_(?:read_)?to_\d+$/.test(e.event_type||'')).reverse();for(const event of filtered){const node=document.createElement('article');node.className='message-bubble'+(event.event_type==='message_from_client'?' client':/^internal_/.test(event.event_type)?' internal':'');const meta=document.createElement('span');meta.className='meta';meta.textContent=(labels[event.event_type]||'رسالة داخلية')+(event.created_at?' · '+event.created_at:'');const body=document.createElement('p');body.textContent=event.message||'';node.append(meta,body);target.append(node);}if(!filtered.length){const p=document.createElement('p');p.className='empty-messages';p.textContent='لا توجد مراسلات بعد.';target.append(p);}target.scrollTop=target.scrollHeight;}
 function renderAttachments(request){const target=$('attachments');target.replaceChildren();for(const attachment of request.attachments||[]){let url;try{url=new URL(attachment.url,location.origin);}catch{continue;}if(url.origin!==location.origin||!url.pathname.startsWith('/uploads/service_requests/'))continue;const button=document.createElement('button');button.className='secondary';button.textContent='معاينة / تحميل: '+(attachment.fileName||'مرفق');button.addEventListener('click',task(async()=>{const response=await fetch(url.href,{headers:{Authorization:'Bearer '+state.token}});if(!response.ok)throw new Error(response.status===404?'المرفق غير موجود أو لم يعد متاحاً':'تعذر فتح المرفق، تحقق من صلاحيتك');const blob=await response.blob(),name=attachment.fileName||'attachment';const match=name.match(/\.(png|jpe?g|webp|gif)$/i);const type=match?(match[1].toLowerCase().startsWith('jp')?'image/jpeg':'image/'+match[1].toLowerCase()):'application/octet-stream';const object=URL.createObjectURL(new Blob([blob],{type}));const download=()=>{const a=document.createElement('a');a.href=object;a.download=name;a.click();};if(/\.pdf$/i.test(name)||blob.type==='application/pdf'){
  URL.revokeObjectURL(object);
  return viewProjectPdf(blob,name,async()=>{
    const cap=window.Capacitor;
    if(cap?.isNativePlatform?.()){
      const data=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result.split(',')[1]);
        reader.onerror=()=>reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return cap.nativePromise('ProjectFiles','save',{data,name,type:'application/pdf'});
    }
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);a.download=name;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  });
}
if(!match){download();setTimeout(()=>URL.revokeObjectURL(object),30000);return;}const overlay=document.createElement('div'),panel=document.createElement('div'),image=document.createElement('img'),row=document.createElement('div'),close=document.createElement('button'),save=document.createElement('button'),error=document.createElement('p');overlay.className='attachment-overlay';panel.className='attachment-view';row.className='row';overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-label','معاينة '+name);image.src=object;image.alt=name;error.className='error';image.onerror=()=>{image.hidden=true;error.textContent='تعذرت معاينة الصورة على هذا الجهاز. يمكنك تحميلها لفتحها.';};close.className='secondary';close.textContent='إغلاق';save.textContent='تحميل الصورة';const finish=()=>{URL.revokeObjectURL(object);overlay.remove();button.focus();};close.addEventListener('click',finish);save.addEventListener('click',download);overlay.addEventListener('click',event=>{if(event.target===overlay)finish();});row.append(save,close);panel.append(image,error,row);overlay.append(panel);document.body.append(overlay);close.focus();}));target.append(button);}}
 function renderPending(request,manager){const target=$('pendingMessages');target.replaceChildren();if(!manager)return;for(const event of request.events||[]){if(event.event_type!=='message_pending_approval')continue;const card=document.createElement('div');card.className='card';const label=document.createElement('p');label.textContent='رد بانتظار الاعتماد: '+event.message;const note=document.createElement('textarea');note.placeholder='ملاحظات المدير عند الرفض';const approve=document.createElement('button');approve.textContent='اعتماد الرد للزائر';const reject=document.createElement('button');reject.className='secondary';reject.textContent='إعادة الرد للتعديل';for(const [button,decision] of [[approve,'approve'],[reject,'reject']])button.addEventListener('click',task(async()=>{await post(base+'/'+request.id+'/message-decision',{event_id:event.id,decision,note:note.value});notice('تم تسجيل قرار المدير');await openRequest(request.id);}));card.append(label,note,approve,reject);target.append(card);}}
 function renderInbox(){const list=$('inboxList');list.replaceChildren();const filter=state.inboxFilter;const entries=state.inbox.filter(item=>filter==='all'||(filter==='unread'&&item.unread)||(filter==='read'&&!item.unread)||(filter==='replied'&&item.reply_status==='replied')||(filter==='unanswered'&&item.reply_status==='unanswered'));for(const item of entries){const button=document.createElement('button');button.type='button';button.className='inbox-item';const title=document.createElement('strong');title.textContent=(item.request_no||'طلب')+' — '+(item.client_name||'زائر');const detail=document.createElement('small');detail.textContent=(item.unread?'غير مقروءة':'مقروءة')+' · '+(item.reply_status==='replied'?'تم الرد على آخر رسالة للزائر':item.reply_status==='unanswered'?'آخر رسالة للزائر لم يُرد عليها':'لا توجد رسالة من الزائر')+(item.updated_at?' · '+item.updated_at:'');if(item.unread)detail.className='unread';button.append(title,detail);button.addEventListener('click',task(async()=>{show('alerts',false);$('alertsButton').setAttribute('aria-expanded','false');await openRequest(item.id);}));list.append(button);}if(!entries.length)list.textContent='لا توجد مراسلات ضمن هذا التصنيف.';}
 async function refreshAlerts(){void refreshWorkQueue();const list=$('alertItems');try{const [alerts,inbox]=await Promise.all([api(base+'/alerts'),api(base+'/inbox')]);state.inbox=inbox.conversations||[];renderInbox();list.replaceChildren();$('alertsCount').textContent=String((alerts.alerts||[]).length);for(const item of alerts.alerts||[]){const button=document.createElement('button');button.className='inbox-item';button.textContent=(item.request_no||'طلب')+' — '+(item.client_name||'عميل')+' — '+RequestWorkflow.statusText(item.status);button.addEventListener('click',task(async()=>{show('alerts',false);$('alertsButton').setAttribute('aria-expanded','false');await openRequest(item.id);}));list.append(button);}if(!list.childElementCount)list.textContent='لا توجد إجراءات معلقة حالياً.';}catch(error){list.textContent=error.message||'تعذر تحميل الإشعارات';}}
 $('inboxFilters').addEventListener('click',event=>{const button=event.target.closest('button[data-filter]');if(!button)return;state.inboxFilter=button.dataset.filter;for(const item of $('inboxFilters').querySelectorAll('button'))item.classList.toggle('selected',item===button);renderInbox();});
 $('alertsButton').addEventListener('click',task(async()=>{const opened=$('alerts').classList.contains('hidden');show('alerts',opened);$('alertsButton').setAttribute('aria-expanded',String(opened));if(opened)await refreshAlerts();}));
 setInterval(()=>{if(state.token&&!$('notificationArea').classList.contains('hidden'))refreshAlerts();},30000);
 function closeStaffAccount() {
   show('staffAccount',false);
   show('workspace',true);
 }
 function openStaffAccount() {
   const user=state.user||{};
   const roles={admin:'مدير النظام',service_supervisor:'مشرف الخدمات',manager:'مدير',accountant:'محاسب',engineer:'مهندس',employee:'موظف'};
   const statuses={active:'نشط',inactive:'معطّل',suspended:'موقوف'};
   for(const [id,value] of Object.entries({
     accountFullName:user.full_name, accountUsername:user.username, accountRole:roles[user.role]||user.role,
     accountStatus:statuses[user.status]||user.status, accountBranch:user.branch, accountDepartment:user.department
   })) $(id).textContent=value||'—';

   show('workspace',false);show('detail',false);show('alerts',false);show('staffAccount',true);
   $('alertsButton').setAttribute('aria-expanded','false');
   document.body.classList.remove('staff-detail-open');
   $('accountTitle').focus();
 }
 $('staffRequests').addEventListener('click',()=>{$('back').click();$('staffSearch').scrollIntoView({block:'nearest'});});
 $('staffInbox').addEventListener('click',()=>{
   closeStaffAccount();
   if($('alerts').classList.contains('hidden'))$('alertsButton').click();
   $('alerts').scrollIntoView({block:'nearest'});
 });
 $('staffMore').addEventListener('click',openStaffAccount);
 $('accountAlerts').addEventListener('click',()=>{$('alertsButton').click();$('alerts').scrollIntoView({block:'nearest'});});
 $('refresh').addEventListener('click',task(loadRequests));$('back').addEventListener('click',()=>{closeStaffAccount();document.body.classList.remove('staff-detail-open');show('detail',false);$('staffSearch').focus();});
 $('logout').addEventListener('click',task(async()=>{try{await post('/api/auth/logout',{});}finally{alertStream?.close();alertStream=null;sessionStorage.removeItem('rawasi_staff_token');state.token='';state.actionIds=new Set();state.preferencesKey=null;show('notificationArea',false);show('staffNavigation',false);show('workspace',false);show('detail',false);show('staffAccount',false);show('login',true);}}));
 $('saveDefaultSupervisor').addEventListener('click',task(async()=>{await post('/api/admin/client-users/service-request-supervisor',{supervisor_id:Number($('defaultSupervisorSelect').value)},'PUT');$('currentDefaultSupervisor').textContent=$('defaultSupervisorSelect').selectedOptions[0]?.textContent||'—';notice('تم حفظ مشرف استقبال الطلبات الجديدة');}));
 $('saveStatus').addEventListener('click',task(async()=>{await post(base+'/'+state.request.id,{status:$('statusSelect').value,admin_notes:$('notes').value},'PUT');notice('تم تحديث الحالة');await openRequest(state.request.id);}));
 $('assign').addEventListener('click',task(async()=>{await post(base+'/'+state.request.id+'/assignee',{assigned_to:Number($('assignee').value)},'PUT');notice('تم تعيين المشرف');await openRequest(state.request.id);}));
 $('saveReview').addEventListener('click',task(async()=>{await post(base+'/'+state.request.id,{status:'pricing',admin_notes:$('notes').value},'PUT');notice('تم حفظ المراجعة');await openRequest(state.request.id);}));
 $('submitQuote').addEventListener('click',task(async()=>{const result=await post(base+'/'+state.request.id+'/quote',{details:$('details').value,duration:$('duration').value,lines:quoteSelection()});notice(result.message);await openRequest(state.request.id);}));
 for(const [id,decision] of [['approve','approve'],['returnQuote','return']])$(id).addEventListener('click',task(async()=>{const result=await post(base+'/'+state.request.id+'/manager-decision',{decision,quote_id:state.quote?.id,note:$('managerNote').value});notice(result.message);await openRequest(state.request.id);}));
 $('sendMessage').addEventListener('click',task(async()=>{const recipient=$('recipient').value,internal=recipient!=='visitor';const result=await post(base+'/'+state.request.id+(internal?'/internal-message':'/message'),{message:$('message').value,recipient_id:internal?Number(recipient):undefined,send_direct:!internal&&!!state.access.is_manager});$('message').value='';notice(result.pending_approval?'أُرسلت الرسالة لموافقة المدير':'تم إرسال الرسالة');await openRequest(state.request.id);}));
 if(state.token)loadRequests().catch(()=>{sessionStorage.removeItem('rawasi_staff_token');state.token='';notice('يرجى تسجيل الدخول مجدداً');});
})();
