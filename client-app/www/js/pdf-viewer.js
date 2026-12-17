(() => {
  const engine = new URL('pdfjs/pdf.js',document.currentScript.src);
  window.viewProjectPdf = async (blob,name,save) => {
    const dialog = document.createElement('dialog');
    dialog.dir='rtl';
    dialog.setAttribute('aria-label','معاينة ملف PDF');
    dialog.style.cssText='position:fixed;inset:0;margin:auto;width:min(100vw,1100px);height:95dvh;max-width:100%;max-height:100%;padding:0;border:0;border-radius:14px;background:#e3e9f1;color:#10223b';
    dialog.innerHTML=`<section style="display:flex;flex-direction:column;height:100%">
      <header style="padding:10px;background:#10223b;color:white;overflow-wrap:anywhere"><strong></strong>
      <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:8px">
      <button>إغلاق</button><button>تنزيل PDF</button><button aria-label="تصغير">−</button><button aria-label="تكبير">+</button>
      </div><div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-top:6px"><button disabled>السابق</button><span aria-live="polite"></span><button disabled>التالي</button></div></header>
      <div style="overflow:auto;flex:1;text-align:center" dir="ltr"><p role="status">جارٍ فتح الملف…</p><canvas hidden></canvas></div></section>`;
    dialog.querySelector('strong').textContent=name;
    const buttons=dialog.querySelectorAll('button');
    for(const b of buttons){b.type='button';b.style.cssText='padding:7px 10px;min-height:42px;border:0;border-radius:8px;background:#fff;color:#142741;font-family:inherit;font-weight:bold;font-size:14px;cursor:pointer'}
    const [close,download,minus,plus,prev,next]=buttons;
    const canvas=dialog.querySelector('canvas'),status=dialog.querySelector('p');
    let task,doc,page=1,zoom=1;
    close.onclick=()=>dialog.close();
    download.style.background='#f0c45d';
    download.onclick=async()=>{
      download.disabled=true;
      try {await save(blob,name)} catch(e){status.textContent=e.message}
      finally {download.disabled=false}
    };
    dialog.onclose=()=>{task?.destroy();dialog.remove()};
    document.body.append(dialog);
    dialog.showModal();
    async function render(){
      for(const b of [minus,plus,prev,next]) b.disabled=true;
      try {
        const sheet=await doc.getPage(page);
        if(!dialog.open)return;
        const base=sheet.getViewport({scale:1});
        const width=(canvas.parentElement.clientWidth-8)*zoom;
        const scale=Math.min(width*Math.min(2,devicePixelRatio)/base.width,4096/Math.max(base.width,base.height));
        const viewport=sheet.getViewport({scale});
        canvas.width=viewport.width;canvas.height=viewport.height;
        canvas.style.width=width+'px';
        canvas.hidden=false;
        canvas.parentElement.scrollTop=0;
        await sheet.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
        sheet.cleanup();
        status.textContent='';prev.parentElement.hidden=doc.numPages===1;prev.parentElement.style.display=doc.numPages===1?'none':'flex';
        dialog.querySelector('span').textContent=page+' من '+doc.numPages;
      }catch{status.textContent='تعذر عرض الصفحة. يمكنك تنزيل الملف.'}
      prev.disabled=page===1;next.disabled=page===doc.numPages;
      minus.disabled=zoom<=1;plus.disabled=zoom>=4;
      for(const b of buttons)b.style.opacity=b.disabled?'.52':'1';
    }
    minus.disabled=plus.disabled=true;
    prev.onclick=()=>{page--;render()};
    next.onclick=()=>{page++;render()};
    minus.onclick=()=>{zoom-=.5;render()};
    plus.onclick=()=>{zoom+=.5;render()};
    try {
      const pdf=await import(engine.href);
      pdf.GlobalWorkerOptions.workerSrc=new URL('pdf.worker.js',engine).href;
      const data=await blob.arrayBuffer();
      if(!dialog.open)return;
      task=pdf.getDocument({data,isEvalSupported:false});
      doc=await task.promise;
      await render();
    }catch(e){status.textContent=e.name==='PasswordException'?'الملف محمي بكلمة مرور. نزّله لفتحه.':'تعذر عرض الملف. يمكنك تنزيله وفتحه بقارئ PDF.'}
  };
})();
