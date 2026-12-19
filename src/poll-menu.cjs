const crypto=require('node:crypto');
function pollMenuJobs(id,to,result,recipient){
  const ui=result.ui;
  if(!ui?.options?.length)return [{id:id+':reply',body:{to,result,plainText:true}}];
  const page=ui.options.length>10?(ui.page||0):0;
  const options=ui.options.length>10?ui.options.slice(page*8,page*8+8):ui.options;
  const rows=options.map(o=>({id:'choice:'+ui.token+':'+o.id,title:o.title}));
  if(ui.options.length>10&&page>0)rows.push({id:'page:'+ui.token+':'+(page-1),title:'← Anteriores'});
  if(ui.options.length>10&&(page+1)*8<ui.options.length)rows.push({id:'page:'+ui.token+':'+(page+1),title:'Siguientes →'});
  if(rows.length===1)rows.push({id:'cancelar',title:'Cancelar'});
  const seen=new Set();
  const choices=rows.map((r,i)=>{
    let label=r.title.slice(0,95);if(seen.has(label))label=label.slice(0,88)+' ('+(i+1)+')';seen.add(label);
    return {id:r.id,label,hash:crypto.createHash('sha256').update(label).digest('hex')};
  });
  const prompt=(ui.body||result.reply.replace(/^\d+\.\s+[^\n]+\n?/gm,'')).trim();
  const jobs=[];
  if(prompt.length>200)jobs.push({id:id+':detail',body:{to,result:{reply:prompt},plainText:true}});
  jobs.push({id:id+':reply',body:{to,recipient,result,pollChoices:choices,pollQuestion:prompt.length>200?'Elige una opción para continuar con el detalle anterior.':(prompt||'🍷 Tienda Ejemplo · Elige una opción')}});
  return jobs;
}
function choiceFromVote(choices,vote){
  if(vote?.selectedOptions?.length!==1)return null;
  const hash=Buffer.from(vote.selectedOptions[0]).toString('hex');
  return choices.find(c=>c.hash===hash)?.id||null;
}
function menuNavigation(choices,selected){
  const labels=['Registrar venta','Registrar compra / ingreso','Consultar stock','Ver resultados','Agregar producto','Registrar gasto','Anular venta'];
  if(![6,7].includes(choices.length)||!choices.every((choice,i)=>choice.label===labels[i]))return selected;
  const index=choices.findIndex(c=>c.id===selected);
  return index<0?selected:'nav:'+(index+1);
}
async function processIncoming(backend,incoming){
  if(!/^nav:[1-7]$/.test(incoming.text))return backend(incoming);
  await backend({...incoming,eventId:incoming.eventId+':menu-reset',text:'menú'});
  return backend({...incoming,text:incoming.text.slice(4)});
}
module.exports={pollMenuJobs,choiceFromVote,menuNavigation,processIncoming};
