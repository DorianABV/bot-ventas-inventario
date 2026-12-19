function render(ui,reply) {
  if(!ui?.options?.length)return {type:'text',text:{body:reply.slice(0,4096)}};
  const buttonId=id=>'choice:'+ui.token+':'+id;
  if(ui.options.length<=3) return {type:'interactive',interactive:{type:'button',body:{text:ui.body.slice(0,1000)||'Elige una opción'},action:{buttons:ui.options.map(o=>({type:'reply',reply:{id:buttonId(o.id),title:o.title.slice(0,20)}}))}}};
  const paged=ui.options.length>10,page=paged?(ui.page||0):0;
  const items=paged?ui.options.slice(page*8,page*8+8):ui.options;
  const rows=items.map(o=>({id:buttonId(o.id),title:o.title.slice(0,24),description:o.title.length>24?o.title.slice(0,72):'Seleccionar'}));
  if(paged&&page>0)rows.push({id:'page:'+ui.token+':'+(page-1),title:'← Anteriores'});
  if(paged&&(page+1)*8<ui.options.length)rows.push({id:'page:'+ui.token+':'+(page+1),title:'Siguientes →'});
  return {type:'interactive',interactive:{type:'list',body:{text:ui.body.slice(0,4000)||'Elige una opción'},action:{button:'Elegir opción',sections:[{title:'Opciones',rows}]}}};
}
module.exports={render};
