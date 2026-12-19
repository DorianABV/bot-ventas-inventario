/* Núcleo compartido con las pruebas y la demostración local. Sin servicios externos. */
var Vinos = (function () {
  'use strict';
  const MENU = '🍷 Control de vinos\n1. Registrar venta\n2. Registrar compra / ingreso\n3. Consultar stock\n4. Ver resultados\n5. Agregar producto\n6. Registrar gasto\n7. Anular venta\n\nElige una opción. «cancelar» vuelve al menú.';
  const money = n => Number(n).toFixed(2);
  const round = n => Math.round((n + Number.EPSILON) * 100) / 100;
  const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  function productEmoji(product) {
    const name=plain(product.name), category=plain(product.category);
    const matches=[['pina','🍍'],['maracu','🟡'],['mango','🥭'],['manzana','🍏'],['coco','🥥'],['arandano','🫐'],['cereza','🍒'],['durazno','🍑'],['higo','🟣'],['uva','🍇'],['borgona','🍇'],['rose','🌹'],['rosado','🌹'],['pisco','🥃']];
    const match=matches.find(pair=>name.includes(pair[0]));
    return match?match[1]:(category==='macerado'?'🍹':'🍷');
  }
  function number(text) {
    if (!/^\d{1,9}([.,]\d{1,2})?$/.test(text)) return null;
    const n = Number(text.replace(',', '.'));
    return Number.isFinite(n) && n <= 10000000 ? n : null;
  }
  function balances(products, movements) {
    const result = {};
    products.forEach(p => { result[p.id] = {stock: 0, value: 0}; });
    movements.forEach(m => {
      if (!result[m.productId]) throw Error('Movimiento con producto desconocido: ' + m.productId);
      const b = result[m.productId];
      const bottles = m.quantity * m.pack;
      if (m.kind === 'VENTA') {
        b.stock -= bottles;
        b.value -= bottles * m.cost;
      } else if (m.kind === 'COMPRA' || m.kind === 'INICIAL') {
        b.stock += bottles;
        b.value += m.quantity * m.price;
      } else throw Error('Tipo de movimiento desconocido');
      if (b.stock < 0 || b.value < -0.02) throw Error('Inventario inconsistente; revisar historial.');
      if (!b.stock) b.value = 0;
    });
    return result;
  }
  function totals(movements) {
    let revenue = 0, cost = 0, purchases = 0;
    movements.forEach(m => {
      if (m.kind === 'VENTA') {
        revenue += round(m.quantity * m.price);
        cost += m.quantity * m.pack * m.cost;
      } else if (m.kind === 'COMPRA') purchases += round(m.quantity * m.price);
    });
    return {revenue:round(revenue),cost:round(cost),purchases:round(purchases),profit:round(revenue-cost)};
  }
  function financials(movements, finance) {
    const t=totals(movements);
    const expenses=(finance||[]).reduce((sum,f)=>sum+f.amount,0);
    const initial=movements.filter(m=>m.kind==='INICIAL').reduce((sum,m)=>sum+m.quantity*m.price,0);
    return {...t,expenses:round(expenses),initial:round(initial),net:round(t.profit-expenses),flow:round(t.revenue-initial-t.purchases-expenses)};
  }
  function step(data, session, input) {
    const {products, movements, seller, now, eventId} = data;
    let text = String(input || '').trim();
    let word = plain(text);
    let s = session ? JSON.parse(JSON.stringify(session)) : {stage:'menu'};
    const respond = (reply, movement, extra) => {
      const options=Array.from(reply.matchAll(/^(\d+)\.\s+([^\n]+)$/gm)).map(m=>({id:m[1],title:m[2]}));
      if(s.stage==='price' && s.defaultPrice!==null)options.push({id:'ok',title:'Usar S/ '+money(s.defaultPrice)});
      const token=eventId.replace(/[^a-zA-Z0-9]/g,'').slice(-30);
      s.view={token,options,reply,body:reply.replace(/^\d+\.\s+[^\n]+\n?/gm,'').trim(),page:0};
      return {reply,session:s,ui:s.view,movement:movement||null,...(extra||{})};
    };
    const reset = reply => { s = {stage:'menu'}; return respond(reply); };
    const saleReview = () => {
      const person=(data.sellers||[]).find(x=>x.id===s.saleSellerId)||seller;
      const total=round(s.cart.reduce((sum,line)=>sum+round(line.quantity*line.price),0));
      const lines=s.cart.map(line=>products.find(p=>p.id===line.productId).name+' · '+line.quantity+' '+line.unit+' a S/ '+money(line.price)).join('\n');
      return 'Revisa la venta · '+person.name+(data.requireSaleDetails?'\nRegistra: '+seller.name+' · Pago: '+s.paymentMethod:'')+(s.customer?'\nCliente: '+s.customer:'')+'\n'+lines+'\nTotal: S/ '+money(total)+'\n1. Confirmar venta\n2. Agregar otro vino\n3. Cancelar';
    };
    if(text.startsWith('choice:')||text.startsWith('page:')) {
      const parts=text.split(':');
      if(!s.view || parts[1]!==s.view.token)return s.view?{reply:s.view.reply,session:s,ui:s.view,movement:null}:reset(MENU);
      if(parts[0]==='page') {
        const page=Number(parts[2]),max=Math.max(0,Math.ceil(s.view.options.length/8)-1);
        if(Number.isSafeInteger(page)&&page>=0&&page<=max)s.view.page=page;
        return {reply:s.view.reply,session:s,ui:s.view,movement:null};
      }
      const option=s.view.options.find(o=>o.id===parts[2]);
      if(!option)return {reply:s.view.reply,session:s,ui:s.view,movement:null};
      text=option.id;word=plain(text);
    }
    if (['menu','menú','cancelar','hola','inicio','/start'].includes(word)) return reset(MENU);
    if (s.updatedAt && now - s.updatedAt > 30*60*1000) return reset('La operación pendiente venció tras 30 minutos.\n' + MENU);
    s.updatedAt = now;
    if (s.stage === 'menu') {
      if (text === '3') {
        const b = balances(products,movements);
        const available=products.filter(p=>p.active&&b[p.id].stock>0);
        const categories=Array.from(new Set(available.map(p=>p.category||'OTROS')));
        const sections=categories.map(category=>'✨ *'+category+'*\n'+available.filter(p=>(p.category||'OTROS')===category).map(p=>productEmoji(p)+' '+p.name+(p.ml?' · '+p.ml+' ml':'')+'\n   └ 🍾 *'+b[p.id].stock+'* '+(b[p.id].stock===1?'botella disponible':'botellas disponibles')).join('\n\n'));
        const total=available.reduce((sum,p)=>sum+b[p.id].stock,0);
        return respond('🍷 *STOCK DISPONIBLE*\n\n'+(sections.join('\n\n')||'Por ahora no hay productos disponibles.')+'\n\n📦 *Total: '+total+' '+(total===1?'botella':'botellas')+'*\n\n'+MENU);
      }
      if (text === '4') {
        const t = financials(movements,data.finance);
        const sellers=data.sellers||[];
        const sales=sellers.map(person=>{
          const amount=round(movements.filter(m=>m.kind==='VENTA'&&m.sellerId===person.id).reduce((sum,m)=>sum+round(m.quantity*m.price),0));
          return '👤 '+person.name+': S/ '+money(amount);
        }).join('\n');
        const other=round(movements.filter(m=>m.kind==='VENTA'&&!sellers.some(person=>person.id===m.sellerId)).reduce((sum,m)=>sum+round(m.quantity*m.price),0));
        const sold=movements.filter(m=>m.kind==='VENTA');
        const grouped=new Map();
        sold.forEach(m=>{
          const key=m.productId||'';
          const item=grouped.get(key)||{productId:key,bottles:0,bySeller:new Map()};
          const quantity=m.quantity*m.pack, sellerId=m.sellerId||'';
          item.bottles+=quantity;item.bySeller.set(sellerId,(item.bySeller.get(sellerId)||0)+quantity);grouped.set(key,item);
        });
        const soldProducts=Array.from(grouped.values()).filter(x=>x.bottles>0).sort((a,b)=>b.bottles-a.bottles);
        const soldLines=soldProducts.slice(0,8).map(item=>{
          const product=products.find(p=>p.id===item.productId);
          const people=Array.from(item.bySeller).filter(([,count])=>count>0).map(([id,count])=>{const person=sellers.find(s=>s.id===id);return (person?person.name:'Sin identificar')+' '+count;}).join(' · ');
          return (product?productEmoji(product):'🍷')+' '+(product?product.name:(item.productId||'Producto sin identificar'))+': '+people;
        }).join('\n')+(soldProducts.length>8?'\n➕ '+(soldProducts.length-8)+' productos más en Movimientos.':'');
        return respond('🍷 *RESULTADOS DEL NEGOCIO*\n\n🍾 *Vinos vendidos (botellas)*\n'+(soldLines||'Aún no hay ventas registradas.')+'\n\n💰 *Ventas por vendedor*\n'+(sales||'Sin vendedores registrados')+(other?'\n👤 Sin vendedor identificado: S/ '+money(other):'')+'\n\n🧾 *Ventas totales:* S/ '+money(t.revenue)+'\n\n📦 *Compras y gastos*\n• Mercadería inicial: S/ '+money(t.initial)+'\n• Compras nuevas: S/ '+money(t.purchases)+'\n• Gastos registrados: S/ '+money(t.expenses)+'\n\n📊 *Resultados estimados*\n• Costo de lo vendido: S/ '+money(t.cost)+'\n• Ganancia bruta: S/ '+money(t.profit)+'\n• Resultado después de gastos: S/ '+money(t.net)+'\n• Cobros menos pagos desde inicio: S/ '+money(t.flow)+'\n\nℹ️ Las ventas por vendedor no indican cuánto dinero tiene cada uno: pueden haber pagos, gastos o transferencias no registrados. El costo inicial por producto es estimado.\n\n'+MENU);
      }
      if(text==='5'){s.stage='newName';return respond('Nombre del nuevo vino o macerado:');}
      if(text==='6'){s.stage='financeAmount';return respond('Importe del gasto en soles:');}
      if(text==='7'){
        const reversed=new Set(movements.filter(m=>m.reversalOf).map(m=>m.reversalOf));
        const groups=new Map();
        movements.filter(m=>m.kind==='VENTA'&&m.quantity>0&&!reversed.has(String(m.id))).forEach(m=>{
          const key=String(m.orderId||m.id);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(m);
        });
        s.voidChoices=Array.from(groups.values()).reverse().slice(0,8).map(lines=>lines.map(m=>String(m.id)));
        if(!s.voidChoices.length)return reset('No hay ventas disponibles para anular.\n'+MENU);
        s.stage='voidSelect';
        return respond('Elige una de las últimas ventas para revisar. No se anulará todavía:\n'+s.voidChoices.map((ids,i)=>{
          const lines=ids.map(id=>movements.find(m=>String(m.id)===id)),first=lines[0],person=(data.sellers||[]).find(x=>x.id===first.sellerId);
          const names=lines.map(m=>(products.find(p=>p.id===m.productId)||{name:m.productId}).name).join(' + ');
          const amount=lines.reduce((sum,m)=>sum+m.quantity*m.price,0);
          const date=new Date(first.at), dateLabel=Number.isNaN(date.getTime())?'':date.toLocaleDateString('es-PE',{timeZone:'America/Lima'});
          return (i+1)+'. '+(dateLabel?dateLabel+' · ':'')+names+' · '+(person?person.name:'Sin identificar')+' · S/ '+money(amount)+(first.customer?' · '+first.customer:'');
        }).join('\n'));
      }
      if (!['1','2'].includes(text)) return respond(MENU);
      s.kind = text === '1' ? 'VENTA':'COMPRA';
      if(text==='1'&&data.requireSaleDetails){s.stage='saleSeller';return respond('¿Quién vendió?\n'+data.sellers.filter(x=>x.active).map((x,i)=>(i+1)+'. '+x.name).join('\n'));}
      s.stage = 'category';
      s.choices = Array.from(new Set(products.filter(p=>p.active).map(p=>p.category)));
      if (!s.choices.length) return reset('Falta activar productos en la hoja Productos.\n'+MENU);
      return respond('¿Qué tipo?\n'+s.choices.map((c,i)=>(i+1)+'. '+c).join('\n'));
    }
    if(s.stage==='voidSelect'){
      const ids=s.voidChoices&&s.voidChoices[Number(text)-1];
      if(!/^\d+$/.test(text)||!ids)return respond('Elige una venta de la encuesta anterior o escribe cancelar.');
      const lines=ids.map(id=>movements.find(m=>String(m.id)===id));
      if(lines.some(m=>!m||movements.some(x=>x.reversalOf===String(m.id))))return reset('Esa venta ya cambió o fue anulada. Consulta de nuevo.\n'+MENU);
      s.voidIds=ids;s.stage='voidConfirm';
      const detail=lines.map(m=>(products.find(p=>p.id===m.productId)||{name:m.productId}).name+': '+(m.quantity*m.pack)+' botellas · S/ '+money(m.quantity*m.price)).join('\n');
      return respond('⚠️ ¿Anular esta venta completa?\n'+detail+'\nSe devolverán las botellas al stock y se descontará la venta de los resultados.\n1. Sí, anular venta\n2. No, conservar venta');
    }
    if(s.stage==='voidConfirm'){
      if(text==='2')return reset('Venta conservada.\n'+MENU);
      if(text!=='1')return respond('1. Sí, anular venta\n2. No, conservar venta');
      const lines=(s.voidIds||[]).map(id=>movements.find(m=>String(m.id)===id));
      if(!lines.length||lines.some(m=>!m||m.kind!=='VENTA'||m.quantity<=0||movements.some(x=>x.reversalOf===String(m.id))))return reset('La venta ya fue anulada o cambió. No se realizó ninguna modificación.\n'+MENU);
      const reversals=lines.map(m=>({...m,id:'ANULACION:'+m.id,at:new Date(now).toISOString(),quantity:-m.quantity,reversalOf:String(m.id),recordedBy:seller.id,recordedByName:seller.name}));
      s={stage:'menu'};return respond('✅ Venta anulada. Las botellas regresaron al stock y los resultados fueron actualizados.\n'+MENU,reversals[0],{movements:reversals});
    }
    if(s.stage==='saleSeller'){
      const selected=(data.sellers||[]).filter(x=>x.active)[Number(text)-1];
      if(!/^\d+$/.test(text)||!selected)return respond('¿Quién vendió?\n'+data.sellers.filter(x=>x.active).map((x,i)=>(i+1)+'. '+x.name).join('\n'));
      s.saleSellerId=selected.id;s.stage='salePayment';
      return respond('¿Cómo pagaron?\n1. Yape\n2. Plin\n3. Transferencia\n4. Efectivo');
    }
    if(s.stage==='salePayment'){
      const methods=['Yape','Plin','Transferencia','Efectivo'];
      if(!/^[1-4]$/.test(text))return respond('¿Cómo pagaron?\n1. Yape\n2. Plin\n3. Transferencia\n4. Efectivo');
      s.paymentMethod=methods[Number(text)-1];
      if(s.cart&&s.cart.length){s.stage='confirmSale';return respond(saleReview());}
      s.stage='category';s.choices=Array.from(new Set(products.filter(p=>p.active).map(p=>p.category)));
      return respond('¿Qué tipo?\n'+s.choices.map((c,i)=>(i+1)+'. '+c).join('\n'));
    }
    if(s.stage==='newName') {
      if(text.length<2||text.length>100)return respond('Escribe un nombre entre 2 y 100 caracteres.');
      s.newProduct={id:data.newProductId||('SKU-'+eventId.replace(/[^a-zA-Z0-9]/g,'').slice(-24)),name:text,active:true,buyBottle:null,buyBox:null,sellBox:null,box:null,ml:null};
      s.stage='newCategory';return respond('Tipo (por ejemplo MACERADO, VINO, MISTELA o PISCO). También puedes escribir otro tipo:');
    }
    if(s.stage==='newCategory') {
      if(text.length<2||text.length>30)return respond('Tipo entre 2 y 30 caracteres.');
      s.newProduct.category=text.toUpperCase();s.stage='newVolume';return respond('Volumen de la botella en ml (ejemplo 750 o 500). Escribe 0 si está pendiente:');
    }
    if(s.stage==='newVolume') {
      const n=/^\d+$/.test(text)?Number(text):-1;if(n<0||n>30000)return respond('Volumen entero entre 0 y 30000 ml.');
      s.newProduct.ml=n||null;
      if(products.some(p=>plain(p.name)===plain(s.newProduct.name)&&(p.ml||null)===s.newProduct.ml))return reset('Ese producto y volumen ya existen. Usa 2 para registrar su compra.\n'+MENU);
      s.stage='newPrice';return respond('Precio de venta por botella en soles, según tu lista. Macerado 750 ml: 22; 500 ml: 20; vino dulce: 15. Escribe el precio que corresponda:');
    }
    if(s.stage==='newPrice') {
      const n=number(text);if(n===null)return respond('Importe válido con hasta dos decimales.');
      s.newProduct.sellBottle=n;s.stage='newBox';return respond('¿Cuántas botellas trae una caja? Escribe 0 si todavía no lo sabes.');
    }
    if(s.stage==='newBox') {
      const n=/^\d+$/.test(text)?Number(text):-1;if(n<0||n>1000)return respond('Cantidad entera entre 0 y 1000.');
      s.newProduct.box=n||null;s.stage='newConfirm';return respond('Nuevo producto: '+s.newProduct.name+'\nTipo: '+s.newProduct.category+'\nVenta/botella: S/ '+money(s.newProduct.sellBottle)+'\nBotellas/caja: '+(n||'pendiente')+'\nSe creará con stock 0. Luego registra la compra con su costo y cantidad.\n1. Confirmar\n2. Cancelar');
    }
    if(s.stage==='newConfirm') {
      if(text==='2')return reset('Cancelado.\n'+MENU);
      if(text!=='1')return respond('1 para confirmar o 2 para cancelar.');
      if(products.some(p=>p.id===s.newProduct.id||(plain(p.name)===plain(s.newProduct.name)&&(p.ml||null)===s.newProduct.ml)))return reset('El producto ya existe; consulta el catálogo.\n'+MENU);
      const product=s.newProduct;s={stage:'menu'};return respond('✅ Producto agregado al catálogo compartido. Usa 2 para registrar su compra.\n'+MENU,null,{product});
    }
    if(s.stage==='financeAmount') {
      const n=number(text);if(n===null||n<=0)return respond('Importe válido mayor que cero.');
      s.amount=n;s.stage='financeNote';return respond('Concepto del gasto:');
    }
    if(s.stage==='financeNote') {
      if(text.length<2||text.length>150)return respond('Concepto entre 2 y 150 caracteres.');
      s.note=text;s.financeId=eventId;s.stage='financeConfirm';return respond('Revisa el gasto:\n'+text+'\nTotal: S/ '+money(s.amount)+'\n1. Confirmar\n2. Cancelar');
    }
    if(s.stage==='financeConfirm') {
      if(text==='2')return reset('Cancelado.\n'+MENU);
      if(text!=='1')return respond('1 para confirmar o 2 para cancelar.');
      if((data.finance||[]).some(f=>f.id===s.financeId))return reset('Ya estaba registrado.\n'+MENU);
      const f={id:s.financeId,at:new Date(now).toISOString(),kind:'GASTO',sellerId:seller.id,amount:s.amount,note:s.note};
      s={stage:'menu'};return respond('✅ Gasto registrado.\n'+MENU,null,{financeMovement:f});
    }
    if(s.stage==='confirmSale') {
      if(text==='3')return reset('Venta cancelada.\n'+MENU);
      if(text==='2') {
        s.stage='category';s.choices=Array.from(new Set(products.filter(p=>p.active).map(p=>p.category)));
        return respond('Agrega otro vino:\n'+s.choices.map((c,i)=>(i+1)+'. '+c).join('\n'));
      }
      if(text!=='1')return respond('1. Confirmar venta\n2. Agregar otro vino\n3. Cancelar');
      if(data.requireCustomer&&!s.customer){s.stage='saleCustomer';return respond('¿A quién vendimos? Escribe el nombre del cliente.');}
      if(data.requireSaleDetails&&(!s.saleSellerId||!s.paymentMethod)){s.stage='saleSeller';return respond('Antes de guardar: ¿quién vendió?\n'+data.sellers.filter(x=>x.active).map((x,i)=>(i+1)+'. '+x.name).join('\n'));}
      const salePerson=(data.sellers||[]).find(x=>x.active&&x.id===s.saleSellerId)||seller;
      const all=[];const trial=movements.slice();
      if(s.cart.every((line,i)=>movements.some(m=>m.id===s.orderId+':'+(i+1))))return reset('La venta ya estaba registrada.\n'+MENU);
      for(let i=0;i<s.cart.length;i++) {
        const line=s.cart[i],p=products.find(p=>p.id===line.productId&&p.active);
        if(!p||(line.unit==='CAJA'&&p.box!==line.pack))return reset('Cambió un producto de la venta. Inicia nuevamente.\n'+MENU);
        const b=balances(products,trial)[p.id];
        if(line.quantity*line.pack>b.stock)return reset('El stock cambió y no alcanza para '+p.name+'. No se guardó ningún producto de la venta.\n'+MENU);
        const m={...line,id:s.orderId+':'+(i+1),at:new Date(now).toISOString(),kind:'VENTA',sellerId:salePerson.id,cost:b.value/b.stock,orderId:s.orderId,paymentMethod:s.paymentMethod||'',recordedBy:seller.id,recordedByName:seller.name,customer:s.customer||''};
        all.push(m);trial.push(m);
      }
      const total=round(all.reduce((sum,m)=>sum+round(m.quantity*m.price),0));
      const sold=all.map(m=>products.find(p=>p.id===m.productId).name+': '+m.quantity+' '+m.unit).join('\n');
      const pay=s.paymentMethod;s={stage:'menu'};
      return respond('✅ Venta registrada · '+salePerson.name+(pay?'\nRegistra: '+seller.name+' · Pago: '+pay:'')+'\n'+sold+'\nTotal: S/ '+money(total)+'\nStock descontado de cada producto.\n\n'+MENU,all[0],{movements:all});
    }
    if(s.stage==='saleCustomer'){
      if(text.length<2||text.length>100)return respond('Escribe el nombre del cliente (entre 2 y 100 caracteres).');
      s.customer=text;s.stage='confirmSale';return respond(saleReview());
    }
    if (s.stage === 'category') {
      const i = /^\d+$/.test(text) ? Number(text)-1 : -1;
      const category = s.choices[i];
      if (!category) return respond('Elige un número de la lista anterior.');
      s.choices = products.filter(p=>p.active && p.category===category).map(p=>p.id);
      s.stage = 'product';
      return respond('¿Cuál?\n'+s.choices.map((id,j)=>{const p=products.find(p=>p.id===id);return (j+1)+'. '+p.name+(p.ml?' · '+p.ml+' ml':'');}).join('\n'));
    }
    if (s.stage === 'product') {
      const i = /^\d+$/.test(text) ? Number(text)-1 : -1;
      if (!s.choices[i]) return respond('Elige un número de la lista anterior.');
      s.productId = s.choices[i];
      s.stage = 'unit';
      return respond('Presentación:\n1. Botella\n2. Caja');
    }
    const p = products.find(p=>p.id===s.productId && p.active);
    if (!p) return reset('El producto cambió o está inactivo. Inicia nuevamente.\n'+MENU);
    if (s.stage === 'unit') {
      if (!['1','2'].includes(text)) return respond('Escribe 1 para botella o 2 para caja.');
      s.unit = text==='1'?'BOTELLA':'CAJA';
      s.pack = text==='1'?1:p.box;
      if (!Number.isSafeInteger(s.pack) || s.pack < 1) return respond('Falta indicar las botellas por caja en Productos. Puedes elegir 1 para botella.');
      s.stage = 'quantity';
      return respond('¿Cuántas '+(s.unit==='CAJA'?'cajas':'botellas')+'?');
    }
    if (s.stage === 'quantity') {
      const q = /^\d+$/.test(text) ? Number(text):0;
      if (!Number.isSafeInteger(q) || q<1 || q>100000) return respond('Escribe una cantidad entera entre 1 y 100000.');
      const b = balances(products,movements)[p.id];
      const reserved=(s.cart||[]).filter(x=>x.productId===p.id).reduce((sum,x)=>sum+x.quantity*x.pack,0);
      if (s.kind==='VENTA' && q*s.pack+reserved>b.stock) return respond('Stock insuficiente: hay '+b.stock+' botellas y '+reserved+' ya están en esta venta. Indica una cantidad menor o escribe cancelar.');
      s.quantity = q;
      s.stage = 'price';
      const price = s.kind==='VENTA'?(s.unit==='CAJA'?p.sellBox:p.sellBottle):(s.unit==='CAJA'?p.buyBox:p.buyBottle);
      s.defaultPrice = (price !== '' && price !== null && price !== undefined && Number.isFinite(Number(price)) && Number(price)>=0) ? Number(price):null;
      return respond('Precio '+(s.kind==='VENTA'?'de venta':'de compra')+' por '+s.unit.toLowerCase()+' ('+data.currency+').'+(s.defaultPrice===null?'\nEscribe el importe real.':'\nDe tu lista: '+money(s.defaultPrice)+'. Puedes usarlo o escribir el precio real con descuento.')+(s.kind==='COMPRA'?'\nIncluye el costo que quieras asignar al producto.':''));
    }
    if (s.stage === 'price') {
      const price = word==='ok'?s.defaultPrice:number(text);
      if (price===null || !Number.isFinite(price) || price<0) return respond('Indica un importe válido con hasta dos decimales.');
      s.price = price;
      if(s.kind==='VENTA') {
        s.orderId=s.orderId||eventId;s.cart=s.cart||[];
        s.cart.push({productId:s.productId,unit:s.unit,pack:s.pack,quantity:s.quantity,price});
        s.stage='confirmSale';
        return respond(saleReview());
      }
      s.draftId = eventId;
      s.stage = 'confirm';
      return respond('Revisa antes de guardar:\n'+s.kind+' · '+seller.name+'\n'+p.name+'\n'+s.quantity+' '+s.unit+' ('+s.quantity*s.pack+' botellas)\nPrecio por '+s.unit.toLowerCase()+': '+money(price)+'\nTotal: '+money(round(s.quantity*price))+' '+data.currency+'\n1. Confirmar\n2. Cancelar');
    }
    if (s.stage === 'confirm') {
      if (text==='2') return reset('Operación cancelada.\n'+MENU);
      if (text!=='1') return respond('Escribe 1 para confirmar o 2 para cancelar.');
      const already = movements.find(m=>m.id===s.draftId);
      if (already) return reset('La operación ya estaba registrada.\n'+MENU);
      if (s.unit==='CAJA' && p.box!==s.pack) return reset('Cambió la presentación de la caja; inicia nuevamente.\n'+MENU);
      const b = balances(products,movements)[p.id];
      if (s.kind==='VENTA' && s.quantity*s.pack>b.stock) return reset('El stock cambió y ya no alcanza. No se guardó la venta.\n'+MENU);
      const m = {id:s.draftId,at:new Date(now).toISOString(),kind:s.kind,productId:p.id,sellerId:seller.id,unit:s.unit,quantity:s.quantity,pack:s.pack,price:s.price,cost:s.kind==='VENTA'?b.value/b.stock:0};
      const left = b.stock + (m.kind==='VENTA'?-1:1)*m.quantity*m.pack;
      s = {stage:'menu'};
      return respond('✅ '+(m.kind==='VENTA'?'Venta':'Ingreso')+' registrado.\nResponsable: '+seller.name+'\nTotal: '+money(round(m.quantity*m.price))+' '+data.currency+'\nStock de '+p.name+': '+left+' botellas.\n\n'+MENU,m);
    }
    return reset(MENU);
  }
  return {step,balances,totals,financials,MENU};
})();
if (typeof module !== 'undefined') module.exports = Vinos;

// Oculta agotados en consultas y selecciones de venta; conserva el catálogo para compras.
(function(){
  var original=Vinos.step;
  Vinos.step=function(data,session,input){
    var text=String(input||'').trim(),stage=session?session.stage:'menu';
    if(text.indexOf('choice:')===0&&session&&session.view){
      var parts=text.split(':');
      if(parts[1]===session.view.token){var option=session.view.options.find(function(o){return o.id===parts[2];});if(option)text=option.id;}
    }
    var stock=stage==='menu'&&text==='3';
    var selling=(stage==='menu'&&text==='1')||(session&&session.kind==='VENTA'&&(stage==='salePayment'||stage==='category'||(stage==='confirmSale'&&text==='2')));
    if(stock||selling){
      var balance=Vinos.balances(data.products,data.movements);
      var reserved={};
      var filtered=Object.assign({},data,{products:data.products.map(function(p){return Object.assign({},p,{active:p.active&&balance[p.id].stock>(reserved[p.id]||0)});})});
      return original(filtered,session,input);
    }
    return original(data,session,input);
  };
})();
