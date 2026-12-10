/* Shared by the staff app and the desktop request details. */
(() => {
  const states = {
    new:['طلب مستلم','المشرف'], under_review:['قيد المراجعة','المشرف'],
    clarification:['بانتظار توضيح','خدمة العملاء والعميل'], pricing:['جاري التسعير','المشرف'],
    awaiting_catalog:['بانتظار اعتماد تسعيرة بند','مدير الإدارة'], pending_manager:['بانتظار موافقة مدير الإدارة','مدير الإدارة'],
    manager_changes:['عاد للتعديل','المشرف'], client_changes:['عاد بملاحظات العميل','المشرف'],
    quoted:['تم إرسال عرض السعر للعميل','العميل'], client_accepted:['قَبِل العميل العرض','الإدارة'],
    converted:['تم تحويل الطلب إلى مشروع','المشروع'], rejected:['معتذر عنه','مغلق']
  };
  const reviews=['new','under_review','pricing','client_changes','manager_changes'];
  const pricing=['pricing','client_changes','manager_changes'];
  const el=(tag,text)=>{
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    return node;
  };
  const money=(amount,currency)=>new Intl.NumberFormat('ar',{style:'currency',currency:currency||'YER',maximumFractionDigits:2}).format(amount);
  function field(title,input){
    const label=el('label',title);
    label.append(input);
    return label;
  }
  function button(text,run,report){
    const node=el('button',text);
    node.type='button';
    node.className='request-workflow-button';
    node.addEventListener('click',async()=>{
      node.disabled=true;
      try{await run();}catch(error){report(error.message,true);}
      finally{node.disabled=false;}
    });
    return node;
  }
  function statusText(status){
    const [label,owner]=states[status]||[status,''];
    return owner?`${label} · المسؤول: ${owner}`:label;
  }
  function rateForm({services,serviceId,locked=false,submit,report}){
    const form=el('div');
    form.className='request-workflow-rate';
    const service=el('select');service.add(new Option('اختر الخدمة الرئيسية',''));
    for(const item of services)service.add(new Option(item.title,item.id));
    service.value=String(serviceId||'');service.disabled=locked;
    const title=el('input'),unit=el('input'),price=el('input'),ceiling=el('input'),currency=el('input');
    for(const input of [price,ceiling]) { input.type='text';input.inputMode='decimal'; }
    currency.value='YER';currency.maxLength=3;
    form.append(field('نوع الخدمة الرئيسي',service),field('نوع الخدمة الفرعي',title),field('وحدة القياس',unit),
      field('سعر الوحدة المعتمد',price),field('سقف سعر الوحدة',ceiling));
    return {form,button:button('اعتماد التعرفة',()=>submit({service_id:Number(service.value),title:title.value,unit:unit.value,unit_price:price.value,ceiling:ceiling.value,currency:currency.value}),report),currency};
  }

  function mount(target,{request,access,amount,submit,send,reload,report,getCatalog}){
    target.replaceChildren();
    target.classList.add('request-workflow');
    const assigned=access.can_edit&&access.can_review&&Number(access.user_id)===Number(request.assigned_to);
    const canPrice=assigned&&pricing.includes(request.status);
    const currentQuote=request.quotes?.[0];
    let quoteLines=[];
    try { quoteLines=JSON.parse(currentQuote?.lines_json||'[]'); } catch {}
    target.append(el('strong',statusText(request.status)));
    const selectors=new Map();
    const result=el('p');
    result.setAttribute('aria-live','polite');
    const totals=new Map();
    for(const item of request.items||[]){
      const row=el('div');
      row.className='request-workflow-item';
      row.append(el('strong',item.custom_description||item.service_title));
      row.append(el('p',item.quantity==null?'الكمية بانتظار تأكيد العميل':`الكمية التي أكدها العميل: ${item.quantity}`));
      const saved=quoteLines.find(line=>Number(line.item_id)===Number(item.id));
      if(!canPrice&&saved&&['pending_manager','quoted','client_accepted','converted'].includes(request.status))
        row.append(el('p',`${saved.service_title} / ${saved.title} · ${money(saved.unit_price,request.currency)} × ${saved.quantity} = ${money(saved.total,request.currency)}`));
      if(canPrice){
        const select=el('select'); select.add(new Option('اختر نوع الخدمة والتعرفة',''));
        const groups=new Map();
        for(const rate of request.rates||[]){
          if(!item.custom_description && Number(rate.service_id)!==Number(item.service_id))continue;
          if(!groups.has(rate.service_title)){const group=el('optgroup');group.label=rate.service_title;groups.set(rate.service_title,group);select.append(group);}
          groups.get(rate.service_title).append(new Option(`${rate.title} · ${money(rate.unit_price_minor/100,rate.currency)} / ${rate.unit}`,rate.id));
        }
        if(saved)select.value=String(saved.catalog_id);
        selectors.set(item.id,select);
        select.addEventListener('change',preview);
        row.append(field('التعرفة المعتمدة',select));
        const linePrice=el('output');totals.set(item.id,linePrice);row.append(linePrice);
      }
      const pending=(request.proposed||[]).find(line=>Number(line.item_id)===Number(item.id));
      if(pending)row.append(el('p','طلب تسعيرة: '+pending.note));
      if(assigned&&!pending&&(canPrice||request.status==='awaiting_catalog')){
        const proposal=el('details');proposal.append(el('summary','خدمة غير مسعّرة'));
        const note=el('textarea');note.maxLength=4000;
        proposal.append(field('وصف البند ونتيجة الاتصال بالإدارة',note),button('طلب اعتماد تسعيرة',async()=>{
          const r=await send('custom-rate',{action:'propose',item_id:item.id,note:note.value});
          report(r.message);await reload();
        },report));row.append(proposal);
      }
      if(access.is_manager&&pending&&request.status==='awaiting_catalog'){
        row.append(button('فتح نموذج اعتماد التعرفة',async()=>{
          const catalog=await getCatalog();
          const rate=rateForm({services:catalog.services,serviceId:item.custom_description?null:item.service_id,locked:!item.custom_description,report,submit:async data=>{
            const r=await send('custom-rate',{action:'approve',item_id:item.id,...data});
            report(r.message);await reload();
          }});
          rate.form.append(rate.button);row.append(rate.form);
        },report));
      }
      target.append(row);
    }
    if((assigned||access.can_clarify)&&reviews.includes(request.status) || access.can_clarify&&request.status==='clarification'){
      const resolve=request.status==='clarification', note=el('textarea');note.maxLength=4000;
      const clarify=el('details');clarify.append(el('summary',resolve?'إغلاق الاستفسار':'تحويل إلى خدمة العملاء للتوضيح'));
      clarify.append(field(resolve?'خلاصة التوضيح':'ما المعلومة التي تحتاج توضيحًا؟',note),button(resolve?'إعادة الطلب للمشرف':'فتح الاستفسار',async()=>{
        const r=await send('clarification',{action:resolve?'resolve':'open',note:note.value});
        report(r.message);await reload();
      },report));target.append(clarify);
    }
    if(access.is_manager){
      const catalog=el('details');catalog.append(el('summary','اعتماد تعرفة في دليل الخدمات'));
      catalog.append(button('تحميل نموذج التعرفة',async()=>{
        const data=await getCatalog();
        const rate=rateForm({services:data.services,report,submit:async body=>{
          const r=await send('pricing-catalog',body);report(r.message);await reload();
        }});
        rate.form.append(field('العملة',rate.currency),rate.button);catalog.append(rate.form);
      },report));target.append(catalog);
    }
    target.append(result);
    let version=0;
    const selection=()=>Array.from(selectors,([item_id,select])=>({item_id,catalog_id:Number(select.value)}));
    async function preview(){
      const token=++version;
      const lines=selection();
      for(const node of totals.values())node.textContent='';
      submit.disabled=true;
      if(!canPrice)return;
      amount.value='';
      if(!lines.length||lines.some(line=>!line.catalog_id)){result.textContent='اختر التعرفة لكل بند لحساب الإجمالي.';return;}
      result.textContent='جارٍ احتساب الإجمالي…';
      try{
        const quote=await send('pricing-preview',{lines});
        if(token!==version||!result.isConnected)return;
        for(const line of quote.lines)totals.get(line.item_id).textContent=`قيمة البند: ${money(line.total,request.currency)}`;
        amount.value=quote.amount.toFixed(2);
        result.textContent='إجمالي العرض: '+money(quote.amount,request.currency);
        submit.disabled=false;
      }catch(err){if(token===version)result.textContent=err.message;}
    }
    amount.readOnly=true;
    submit.style.display=canPrice?'':'none';
    preview();
    return selection;
  }
  const stage=status=>states[status]?.[1]||'';
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const itemName=item=>escape(item.custom_description||item.service_title);
  function itemSummary(items=[]){
    return items.length ? '<ul>'+items.map(item=>'<li>'+itemName(item)+' · الكمية: '+escape(item.quantity??'بانتظار تأكيدك')+'</li>').join('')+'</ul>' : '';
  }
  function quantityFields(request){
    if(request.status!=='clarification'||!request.items?.length)return '';
    return '<details><summary>تأكيد أو تصحيح كميات البنود</summary>'+request.items.map(item=>
      '<label style="display:block;margin-block:8px">'+itemName(item)+' <input type="number" min="0.001" max="1000000" step="0.001" data-request-quantity="'+Number(item.id)+'" value="'+escape(item.quantity)+'"></label>').join('')+'</details>';
  }
  function quantityPayload(root){
    const inputs=[...root.querySelectorAll('details[open] [data-request-quantity]')];
    if(!inputs.length)return {};
    if(inputs.some(input=>!input.value||!input.checkValidity()))throw new Error('أكّد كمية صحيحة لكل بند قبل الإرسال.');
    return {quantities:inputs.map(input=>({item_id:Number(input.dataset.requestQuantity),quantity:input.value}))};
  }
  function quoteLines(quote){
    let lines;
    try{lines=JSON.parse(quote?.lines_json||'[]');}catch{return '';}
    if(!Array.isArray(lines)||!lines.length)return '';
    return '<ul aria-label="بنود عرض السعر">'+lines.map(line=>'<li><strong>'+escape(line.title)+'</strong> · '+
      escape(line.quantity)+' '+escape(line.unit)+' × '+escape(money(line.unit_price,quote.currency))+' = '+escape(money(line.total,quote.currency))+'</li>').join('')+'</ul>';
  }
  window.RequestWorkflow={mount,statusText,stage,itemSummary,quantityFields,quantityPayload,quoteLines};
})();
