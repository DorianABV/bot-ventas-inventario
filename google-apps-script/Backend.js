/* Desplegar junto con Core.js. Se enlaza a una hoja existente importada. */
var VINOS_SPREADSHEET_ID='ID_DE_HOJA_DE_EJEMPLO';
var VINOS_TABLE_ID='ID_DE_TABLA_DE_EJEMPLO';
function doPost(e) {
  try {
    var p = JSON.parse(e.postData.contents);
    var config = PropertiesService.getScriptProperties();
    if (e.parameter && e.parameter.tg) return telegramWebhook_(e,p,config);
    var secret = config.getProperty('BACKEND_SECRET');
    if (!secret || secret.length<32 || p.secret!==secret) throw Error('No autorizado');
    if(p.action==='telegramSetup') return jsonOutput_(telegramSetup_(p,config));
    if(p.action==='telegramRelayPrepare') {
      var key=config.getProperty('TELEGRAM_WEBHOOK_KEY');
      if(!key||!/^[a-f0-9]{64}$/.test(key)||!config.getProperty('TELEGRAM_BOT_TOKEN'))throw Error('Telegram no configurado');
      return jsonOutput_({ok:true,webhookKey:key});
    }
    if(p.action==='telegramRelayActivate') {
      if(!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\/?$/.test(p.url||'')||!/^[a-f0-9]{64}$/.test(p.relaySecret||''))throw Error('Puente inválido');
      var botToken=config.getProperty('TELEGRAM_BOT_TOKEN');if(!botToken)throw Error('Telegram no configurado');
      telegramCall_(botToken,'setWebhook',{url:p.url,secret_token:p.relaySecret,allowed_updates:['message','callback_query'],max_connections:1});
      return jsonOutput_({ok:true});
    }
    if(p.action==='telegramStatus') {
      var tgToken=config.getProperty('TELEGRAM_BOT_TOKEN');if(!tgToken)throw Error('Telegram no está configurado');
      var info=telegramCall_(tgToken,'getWebhookInfo',{});
      return jsonOutput_({ok:true,pending:Number(info.pending_update_count||0),lastError:info.last_error_message||'',lastErrorDate:info.last_error_date||null,hasWebhook:!!info.url});
    }
    if(p.action==='crossNotifications') return jsonOutput_(crossNotifications_(p,config));
    if(p.action==='health'){
      var configuredId=config.getProperty('SPREADSHEET_ID')||VINOS_SPREADSHEET_ID;
      var target=SpreadsheetApp.openById(configuredId);
      if(!target.getSheetByName('Productos')||!target.getSheetByName('Movimientos')||!target.getSheetByName('Gastos'))throw Error('Faltan hojas del negocio');
      return jsonOutput_({ok:true,spreadsheetId:configuredId,version:7});
    }
    if (!p.eventId || !/^[a-zA-Z0-9_:.=+\/-]{1,250}$/.test(p.eventId)) throw Error('ID de mensaje inválido');
    if (!/^\d{8,15}$/.test(String(p.sender||''))) throw Error('Remitente inválido');
    if (typeof p.text!=='string' || p.text.length>1000) throw Error('Mensaje inválido');
    if(p.chatId&&!/^[0-9-]{5,50}@g\.us$/.test(p.chatId))throw Error('Grupo inválido');
    var lock = LockService.getScriptLock();
    if(!lock.tryLock(20000)) throw Error('Ocupado; reintentar');
    var processed;
    try { processed=processMessage_(p,config); }
    finally { lock.releaseLock(); }
    if(!processed.duplicate)sendTelegramNotifications_(processed.notifications,config);
    return jsonOutput_(processed);
  } catch(err) {
    // No devolver tokens, contenido recibido ni trazas de Google al canal público.
    return jsonOutput_({ok:false,error:'No se procesó la operación. Revisa la configuración o reintenta con el mismo ID.'});
  }
}
function crossNotifications_(p,config) {
  if(!Number.isSafeInteger(p.after)||p.after < -1)throw Error('Cursor inválido');
  var ss=SpreadsheetApp.openById(config.getProperty('SPREADSHEET_ID')||VINOS_SPREADSHEET_ID),sheet=ss.getSheetByName('Mensajes');
  var last=sheet.getLastRow();
  if(p.after===-1)return {ok:true,cursor:last,notifications:[]};
  var start=Math.max(8,p.after+1),end=Math.min(last,start+99),notifications=[];
  if(start<=end)sheet.getRange(start,2,end-start+1,6).getValues().forEach(function(r){
    if(String(r[0]).indexOf('telegram-')!==0||!r[4])return;
    var items=JSON.parse(r[4]);if(Array.isArray(items))items.forEach(function(n){notifications.push(n);});
  });
  return {ok:true,cursor:start<=end?end:Math.min(p.after,last),notifications:notifications};
}
function sendTelegramNotifications_(notifications,config) {
  var token=config.getProperty('TELEGRAM_BOT_TOKEN');if(!token)return;
  (notifications||[]).forEach(function(n){
    var target=n.to===config.getProperty('TELEGRAM_OWNER_PHONE')?config.getProperty('TELEGRAM_OWNER_ID'):(n.to===config.getProperty('TELEGRAM_MILA_PHONE')?config.getProperty('TELEGRAM_MILA_ID'):null);
    if(target){try{telegramCall_(token,'sendMessage',{chat_id:target,text:'🍷 '+n.text});}catch(ignored){}}
  });
}
function jsonOutput_(data) { return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON); }
function rows_(ss,name,width) {
  var sheet=ss.getSheetByName(name);
  if(!sheet) throw Error('Falta hoja '+name);
  var last=sheet.getLastRow();
  return last<8?[]:sheet.getRange(8,2,last-7,width).getValues().map(function(r,i){r.sheetRow=i+8;return r;}).filter(function(r){return r[0]!==''||(name==='Productos'&&r[1]!=='');});
}
function processMessage_(p,config) {
  var id=config.getProperty('SPREADSHEET_ID')||VINOS_SPREADSHEET_ID;
  if(!id) throw Error('Falta SPREADSHEET_ID');
  var ss=SpreadsheetApp.openById(id);
  var sellerRows=rows_(ss,'Vendedores',4);
  var sellers=sellerRows.map(function(r){return {id:String(r[0]),name:r[1],phone:String(r[2]),active:r[3]===true};});
  var seller=sellers.find(function(s){return s.phone===p.sender && s.active;});
  if(!seller) throw Error('Remitente no autorizado');
  var messageRows=rows_(ss,'Mensajes',6);
  var old=messageRows.find(function(r){return r[0]===p.eventId;});
  if(old) {
    if(old[1]!==p.sender) throw Error('ID usado por otro remitente');
    return {ok:true,reply:old[3],notifications:old[4]?JSON.parse(old[4]):[],ui:old[5]?JSON.parse(old[5]):null,duplicate:true};
  }
  var newSheetProducts=[];
  var newLayout=ss.getSheetByName('Productos').getRange(7,11,1,1).getValues()[0][0]==='Stock inicial';
  var mlIndex=newLayout?14:12;
  var products=rows_(ss,'Productos',newLayout?17:15).map(function(r){
    var generated=!r[0];
    var productId=generated?'SKU-'+Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,r[1]+'|'+r[mlIndex]).slice(0,8).map(function(b){return ('0'+((b+256)%256).toString(16)).slice(-2);}).join(''):String(r[0]);
    if(generated)newSheetProducts.push({row:r.sheetRow,id:productId,activate:r[8]===''});
    return {sheetRow:r.sheetRow,id:productId,name:r[1],category:r[2]||'OTROS',box:r[3]===''?null:Number(r[3]),buyBottle:r[4]===''?null:Number(r[4]),buyBox:r[5]===''?null:Number(r[5]),sellBottle:r[6]===''?null:Number(r[6]),sellBox:r[7]===''?null:Number(r[7]),ml:r[mlIndex]===''?null:Number(r[mlIndex]),active:r[8]===true||(generated&&r[8]==='')};
  });
  if(new Set(products.map(function(x){return x.id;})).size!==products.length) throw Error('SKU duplicado');
  if(new Set(sellers.filter(function(s){return s.phone;}).map(function(s){return s.phone;})).size!==sellers.filter(function(s){return s.phone;}).length) throw Error('Teléfono duplicado');
  var movements=rows_(ss,'Movimientos',22).map(function(r){var id=String(r[0]);return {id:id,at:r[1],kind:r[2],productId:r[3],sellerId:r[4],unit:r[5],quantity:Number(r[6]),pack:Number(r[7]),price:Number(r[8]),cost:Number(r[9]),reversalOf:id.indexOf('ANULACION:')===0?id.slice(10):'',orderId:r[18]||'',paymentMethod:r[19]||'',customer:r[21]||''};});
  var sessionRows=rows_(ss,'Sesiones',3);
  var sessionKey=p.sessionKey||p.sender+(p.chatId?'|'+p.chatId:'');
  var sessionIndex=sessionRows.findIndex(function(r){return r[0]===sessionKey;});
  var session=(p.resetSession||sessionIndex<0)?null:JSON.parse(sessionRows[sessionIndex][1]);
  var finance=rows_(ss,'Gastos',5).map(function(r){return {id:r[0],at:r[1],kind:'GASTO',sellerId:r[2],note:r[3],amount:Number(r[4])};});
  var result=Vinos.step({products:products,movements:movements,finance:finance,seller:seller,sellers:sellers,requireSaleDetails:true,requireCustomer:true,now:Date.now(),eventId:p.eventId,newProductId:'SKU-'+Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,p.eventId).slice(0,8).map(function(b){return ('0'+((b+256)%256).toString(16)).slice(-2);}).join(''),currency:'PEN'},session,p.text);
  var notifications=[];
  var saleLines=result.movements||(result.movement?[result.movement]:[]);
  if(result.movement && result.movement.kind==='VENTA' && !result.movement.reversalOf) {
    var m=result.movement;
    var productNames=saleLines.map(function(line){return products.find(function(x){return x.id===line.productId;}).name;}).join(' + ');
    var saleTotal=saleLines.reduce(function(sum,line){return sum+Math.round(line.quantity*line.price*100)/100;},0).toFixed(2);
    sellers.filter(function(s){return s.active && s.id!==seller.id && s.phone;}).forEach(function(s){
      var soldBy=sellers.find(function(person){return person.id===m.sellerId;})||seller;
      notifications.push({id:(m.orderId||m.id)+':'+s.id,to:s.phone,seller:soldBy.name,product:productNames,kind:m.kind,quantity:saleLines.length,unit:'PRODUCTOS',total:saleTotal,text:'Vendió '+soldBy.name+' · Registró '+seller.name+' · Pago: '+m.paymentMethod+'. '+productNames+'. Total S/ '+saleTotal+'.'});
    });
  }
  var requests=[];
  newSheetProducts.forEach(function(p){
    requests.push({updateCells:{start:{sheetId:ss.getSheetByName('Productos').getSheetId(),rowIndex:p.row-1,columnIndex:1},rows:[{values:[cell_(p.id)]}],fields:'userEnteredValue'}});
    if(p.activate)requests.push({updateCells:{start:{sheetId:ss.getSheetByName('Productos').getSheetId(),rowIndex:p.row-1,columnIndex:9},rows:[{values:[cell_(true)]}],fields:'userEnteredValue'}});
  });
  if(movements.length+saleLines.length>10000) throw Error('Ampliar capacidad de movimientos');
  saleLines.forEach(function(line,i){requests.push(append_(ss,'Movimientos',movementCells_(line,ss.getSheetByName('Movimientos').getLastRow()+1+i)));});
  if(result.product) {
    if(products.length>=1000) throw Error('Ampliar capacidad del catálogo');
    requests.push(append_(ss,'Productos',productCells_(result.product,ss.getSheetByName('Productos').getLastRow()+1,newLayout),newLayout));
  }
  var tableId=config.getProperty('CATALOG_TABLE_ID')||(id===VINOS_SPREADSHEET_ID?VINOS_TABLE_ID:null);
  if(tableId){
    var labels=['SKU','Producto','Tipo','Botellas/caja','Compra/botella','Compra/caja','Venta/botella','Venta/caja','Activo','Stock botellas','Valor stock est.','Costo asignado','Volumen ml','Pendiente','Observación'];
    if(newLayout)labels.splice(9,1,'Stock inicial','Botellas vendidas','Stock actual');
    var cats=Array.from(new Set(products.map(function(p){return p.category;}).concat(result.product?[result.product.category]:[])));
    var cols=labels.map(function(columnName,columnIndex){var c={columnName:columnName,columnIndex:columnIndex};if(columnIndex===2){c.columnType='DROPDOWN';c.dataValidationRule={condition:{type:'ONE_OF_LIST',values:cats.map(function(v){return {userEnteredValue:v};})}};}return c;});
    requests.push({updateTable:{table:{tableId:tableId,range:{sheetId:ss.getSheetByName('Productos').getSheetId(),startRowIndex:6,endRowIndex:ss.getSheetByName('Productos').getLastRow()+(result.product?1:0),startColumnIndex:1,endColumnIndex:newLayout?18:16},columnProperties:cols},fields:'range,columnProperties'}});
  }
  if(result.financeMovement) {
    if(finance.length>=10000) throw Error('Ampliar capacidad financiera');
    requests.push(append_(ss,'Gastos',financeCells_(result.financeMovement)));
  }
  // Repone las fórmulas de stock para filas nuevas añadidas directamente en Sheets.
  products.forEach(function(product,i){
    var row=product.sheetRow;
    requests.push({updateCells:{start:{sheetId:ss.getSheetByName('Productos').getSheetId(),rowIndex:row-1,columnIndex:10},rows:[{values:productFormulaCells_(row,newLayout)}],fields:'userEnteredValue'}});
    if(!newLayout)requests.push({updateCells:{start:{sheetId:ss.getSheetByName('Productos').getSheetId(),rowIndex:row-1,columnIndex:16},rows:[{values:[soldFormulaCell_(row)]}],fields:'userEnteredValue'}});
  });
  if(result.product&&!newLayout)requests.push({updateCells:{start:{sheetId:ss.getSheetByName('Productos').getSheetId(),rowIndex:ss.getSheetByName('Productos').getLastRow(),columnIndex:16},rows:[{values:[soldFormulaCell_(ss.getSheetByName('Productos').getLastRow()+1)]}],fields:'userEnteredValue'}});
  var row=sessionIndex<0?ss.getSheetByName('Sesiones').getLastRow():sessionRows[sessionIndex].sheetRow-1;
  requests.push({updateCells:{range:{sheetId:ss.getSheetByName('Sesiones').getSheetId(),startRowIndex:row,endRowIndex:row+1,startColumnIndex:1,endColumnIndex:4},rows:[{values:[cell_(sessionKey),cell_(JSON.stringify(result.session)),cell_(new Date().toISOString())]}],fields:'userEnteredValue'}});
  requests.push(append_(ss,'Mensajes',[p.eventId,p.sender,new Date().toISOString(),result.reply,JSON.stringify(notifications),JSON.stringify(result.ui||null)].map(cell_)));
  // Ledger, sesión e idempotencia se confirman juntos en una única solicitud atómica.
  var response=UrlFetchApp.fetch('https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(id)+':batchUpdate',{method:'post',contentType:'application/json',headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()},payload:JSON.stringify({requests:requests}),muteHttpExceptions:true});
  if(response.getResponseCode()!==200) throw Error('Google Sheets rechazó la transacción');
  return {ok:true,reply:result.reply,notifications:notifications,ui:result.ui};
}
function cell_(v) {
  return {userEnteredValue:typeof v==='number'?{numberValue:v}:typeof v==='boolean'?{boolValue:v}:{stringValue:String(v)},userEnteredFormat:{textFormat:{fontFamily:'Arial',fontSize:10},verticalAlignment:'MIDDLE'}};
}
function append_(ss,name,cells,newLayout) {
  var currency={type:'NUMBER',pattern:'"S/ "#,##0.00;[Red]("S/ "#,##0.00);"S/ "0.00'};
  cells.forEach(function(cell,i){
    cell.userEnteredFormat=cell.userEnteredFormat||{textFormat:{fontFamily:'Arial',fontSize:10},verticalAlignment:'MIDDLE'};
    if((name==='Movimientos'&&[8,9,11,12,13,14,16].indexOf(i)>=0)||(name==='Gastos'&&i===4)||(name==='Productos'&&(newLayout?[4,5,6,7,12,13]:[4,5,6,7,10,11]).indexOf(i)>=0))cell.userEnteredFormat.numberFormat=currency;
    if((name==='Movimientos'||name==='Gastos')&&i===1)cell.userEnteredFormat.numberFormat={type:'DATE_TIME',pattern:'dd/mm/yyyy hh:mm'};
  });
  return {appendCells:{sheetId:ss.getSheetByName(name).getSheetId(),rows:[{values:[{}].concat(cells)}],fields:'userEnteredValue,userEnteredFormat'}};
}
function movementCells_(m,row) {
  // Mismo esquema y fórmulas que la plantilla local.
  var cells=[m.id,((Date.parse(m.at)-5*3600000)/86400000)+25569,m.kind,m.productId,m.sellerId,m.unit,m.quantity,m.pack,m.price,m.cost].map(cell_);
  var f=['H'+row+'*I'+row,'IF(D'+row+'="VENTA",ROUND(H'+row+'*J'+row+',2),0)','IF(D'+row+'="COMPRA",ROUND(H'+row+'*J'+row+',2),0)','IF(D'+row+'="VENTA",L'+row+'*K'+row+',0)','M'+row+'-O'+row,'IF(D'+row+'="VENTA",-L'+row+',L'+row+')','IF(D'+row+'="VENTA",-L'+row+'*K'+row+',H'+row+'*J'+row+')'];
  return cells.concat(f.map(function(x){return {userEnteredValue:{formulaValue:'='+x}};}),[cell_(m.reversalOf?'Anulación de '+m.reversalOf:''),cell_(m.orderId||''),cell_(m.paymentMethod||''),cell_(m.recordedByName||''),cell_(m.customer||'')]);
}
function soldFormulaCell_(row){return {userEnteredValue:{formulaValue:'=IF(B'+row+'="","",-SUMIFS(Movimientos!$Q$8:$Q$10007,Movimientos!$E$8:$E$10007,B'+row+',Movimientos!$D$8:$D$10007,"VENTA"))'}};}
function productFormulaCells_(row,newLayout) {
  var formulas=newLayout?['SUMIFS(Movimientos!$Q$8:$Q$10007,Movimientos!$E$8:$E$10007,B'+row+',Movimientos!$D$8:$D$10007,"INICIAL")','-SUMIFS(Movimientos!$Q$8:$Q$10007,Movimientos!$E$8:$E$10007,B'+row+',Movimientos!$D$8:$D$10007,"VENTA")','K'+row+'+SUMIFS(Movimientos!$Q$8:$Q$10007,Movimientos!$E$8:$E$10007,B'+row+',Movimientos!$D$8:$D$10007,"COMPRA")-L'+row,'SUMIFS(Movimientos!$R$8:$R$10007,Movimientos!$E$8:$E$10007,B'+row+')','IF(M'+row+'=0,0,N'+row+'/M'+row+')']:['SUMIFS(Movimientos!$Q$8:$Q$10007,Movimientos!$E$8:$E$10007,B'+row+')','SUMIFS(Movimientos!$R$8:$R$10007,Movimientos!$E$8:$E$10007,B'+row+')','IF(K'+row+'=0,0,L'+row+'/K'+row+')'];
  return formulas.map(function(x){return {userEnteredValue:{formulaValue:'='+x}};});
}
function productCells_(p,row,newLayout) {
  return [p.id,p.name,p.category,p.box===null?'':p.box,p.buyBottle===null?'':p.buyBottle,p.buyBox===null?'':p.buyBox,p.sellBottle,p.sellBox===null?'':p.sellBox,p.active].map(cell_).concat(productFormulaCells_(row,newLayout),[cell_(p.ml||''),{userEnteredValue:{formulaValue:'=IF(F'+row+'="","Falta costo","Listo")'}},cell_('Agregado desde el bot')]);
}
function financeCells_(f) {
  return [f.id,((Date.parse(f.at)-5*3600000)/86400000)+25569,f.sellerId,f.note,f.amount].map(cell_);
}

// Telegram es un canal independiente: solo se admite la cuenta privada vinculada.
function telegramCall_(token,method,payload) {
  var response=UrlFetchApp.fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'post',contentType:'application/json',payload:JSON.stringify(payload),muteHttpExceptions:true});
  var data=JSON.parse(response.getContentText());
  if(response.getResponseCode()!==200||!data.ok) throw Error('Telegram no confirmó la solicitud');
  return data.result;
}
function telegramSetup_(p,config) {
  if(!/^\d{5,15}:[A-Za-z0-9_-]{30,100}$/.test(p.botToken||'')||!/^\d{1,16}$/.test(String(p.telegramId||''))||!/^[a-f0-9]{64}$/.test(p.webhookKey||'')||!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(p.webhookUrl||'')||!/^\d{8,15}$/.test(p.ownerPhone||'')) throw Error('Configuración inválida');
  var ss=SpreadsheetApp.openById(config.getProperty('SPREADSHEET_ID')||VINOS_SPREADSHEET_ID);
  if(!rows_(ss,'Vendedores',4).some(function(r){return String(r[2])===p.ownerPhone&&r[3]===true;}))throw Error('Vendedor no autorizado');
  var me=telegramCall_(p.botToken,'getMe',{});
  config.setProperties({TELEGRAM_BOT_TOKEN:p.botToken,TELEGRAM_WEBHOOK_KEY:p.webhookKey,TELEGRAM_OWNER_ID:String(p.telegramId),TELEGRAM_OWNER_PHONE:p.ownerPhone});
  telegramCall_(p.botToken,'setWebhook',{url:p.webhookUrl+'?tg='+p.webhookKey,allowed_updates:['message','callback_query'],max_connections:1});
  return {ok:true,username:me.username};
}
function telegramWebhook_(e,update,config) {
  if(!config.getProperty('TELEGRAM_WEBHOOK_KEY')||e.parameter.tg!==config.getProperty('TELEGRAM_WEBHOOK_KEY'))throw Error('No autorizado');
  var token=config.getProperty('TELEGRAM_BOT_TOKEN'),owner=config.getProperty('TELEGRAM_OWNER_ID');
  var cb=update.callback_query, message=cb?cb.message:update.message, from=cb?cb.from:message&&message.from;
  if(!message||!from||!message.chat)return jsonOutput_({ok:true});
  var chat=String(message.chat.id), user=String(from.id), isPrivate=message.chat.type==='private', isGroup=['group','supergroup'].indexOf(message.chat.type)>=0;
  var input=cb?String(cb.data||''):String(message.text||'').trim();
  if(!input)return jsonOutput_({ok:true});
  var lock=LockService.getScriptLock();if(!lock.tryLock(20000))throw Error('Ocupado');
  var result,phone;
  try {
    var invite=input.match(/^\/start mila_([a-f0-9]{32})$/);
    if(isPrivate&&chat===user&&user!==owner&&invite){
      var stored=config.getProperty('TELEGRAM_INVITE'), deadline=Number(config.getProperty('TELEGRAM_INVITE_UNTIL')||0);
      if(!stored||stored!==invite[1]||Date.now()>deadline)return jsonOutput_({ok:true});
      var ss=SpreadsheetApp.openById(config.getProperty('SPREADSHEET_ID')||VINOS_SPREADSHEET_ID);
      var mila=rows_(ss,'Vendedores',4).filter(function(r){return String(r[1]).trim().toLowerCase()==='sam'&&r[3]===true;});
      if(mila.length!==1||!/^\d{8,15}$/.test(String(mila[0][2])))throw Error('Vendedora no identificada');
      config.setProperties({TELEGRAM_MILA_ID:user,TELEGRAM_MILA_PHONE:String(mila[0][2])});config.deleteProperty('TELEGRAM_INVITE');config.deleteProperty('TELEGRAM_INVITE_UNTIL');
      telegramCall_(token,'sendMessage',{chat_id:chat,text:'✅ Hola, Sam. Ya estás vinculada al inventario de Tienda Ejemplo. Envía /start para abrir el menú.'});
      telegramCall_(token,'sendMessage',{chat_id:owner,text:'✅ Sam vinculó su cuenta de Telegram al bot.'});
      return jsonOutput_({ok:true});
    }
    var milaId=config.getProperty('TELEGRAM_MILA_ID');
    phone=user===owner?config.getProperty('TELEGRAM_OWNER_PHONE'):(user===milaId?config.getProperty('TELEGRAM_MILA_PHONE'):null);
    if(!phone)return jsonOutput_({ok:true});
    if(isPrivate&&chat!==user)return jsonOutput_({ok:true});
    if(isGroup&&user===owner&&/^\/activar_grupo(?:@\w+)?$/i.test(input)){
      config.setProperty('TELEGRAM_GROUP_ID',chat);
      telegramCall_(token,'sendMessage',{chat_id:chat,text:'✅ Grupo activado. Alex y Sam pueden escribir /menu para comenzar. Para responder cantidades, precios o nombres, responde al mensaje del bot.'});
      return jsonOutput_({ok:true});
    }
    if(!isPrivate&&(!isGroup||chat!==config.getProperty('TELEGRAM_GROUP_ID')))return jsonOutput_({ok:true});
    if(isPrivate&&user===owner&&(input==='invite' || /^\/invitar(?:@\w+)?$/i.test(input))){
      if(cb){try{telegramCall_(token,'answerCallbackQuery',{callback_query_id:cb.id});}catch(ignored){}}
      var code=Utilities.getUuid().replace(/-/g,'');var me=telegramCall_(token,'getMe',{});
      if(!me||!/^\w{5,32}$/.test(me.username||''))throw Error('Bot no disponible');
      config.setProperties({TELEGRAM_INVITE:code,TELEGRAM_INVITE_UNTIL:String(Date.now()+15*60*1000)});
      telegramCall_(token,'sendMessage',{chat_id:chat,text:'👥 Comparte este enlace solo con Sam. Sirve una sola vez y vence en 15 minutos:\nhttps://t.me/'+me.username+'?start=mila_'+code});
      return jsonOutput_({ok:true});
    }
    if(cb){try{telegramCall_(token,'answerCallbackQuery',{callback_query_id:cb.id});}catch(ignored){}}
    if(isGroup&&!cb&&!/^\/(start|menu|registrar)(?:@\w+)?$/i.test(input)&&!(message.reply_to_message&&message.reply_to_message.from&&String(message.reply_to_message.from.id)===token.split(':')[0]))return jsonOutput_({ok:true});
    if(/^\/(start|menu|registrar)(@\w+)?$/i.test(input))input='menú';
    var base={sender:phone,sessionKey:'tg:'+user+(isGroup?'|'+chat:''),eventId:'telegram-'+String(update.update_id),text:input};
    if(/^nav:[1-7]$/.test(input)){base.text=input.slice(4);base.resetSession=true;}
    result=processMessage_(base,config);
  } finally {lock.releaseLock();}
  if(!result.duplicate){
    telegramReply_(token,chat,result,isPrivate&&user===owner);
    sendTelegramNotifications_(result.notifications,config);
  }
  return jsonOutput_({ok:true});
}
function telegramReply_(token,chatId,result,canInvite) {
  var ui=result.ui,opts=ui&&ui.options||[],main=opts.length===7&&opts.map(function(o){return o.title;}).join('|')==='Registrar venta|Registrar compra / ingreso|Consultar stock|Ver resultados|Agregar producto|Registrar gasto|Anular venta';
  var page=opts.length>10?(ui.page||0):0, shown=opts.length>10?opts.slice(page*8,page*8+8):opts;
  var rows=shown.map(function(o){return [{text:o.title.slice(0,64),callback_data:main?'nav:'+o.id:'choice:'+ui.token+':'+o.id}];});
  if(main&&canInvite)rows.push([{text:'👥 Invitar a Sam',callback_data:'invite'}]);
  var nav=[];if(opts.length>10&&page>0)nav.push({text:'⬅️ Anteriores',callback_data:'page:'+ui.token+':'+(page-1)});if(opts.length>10&&(page+1)*8<opts.length)nav.push({text:'Siguientes ➡️',callback_data:'page:'+ui.token+':'+(page+1)});if(nav.length)rows.push(nav);
  var body=opts.length?ui.body:result.reply;
  // Mantener el texto intacto y evitar errores por caracteres Markdown del cliente.
  var payload={chat_id:chatId,text:body||'🍷 Elige una opción:',reply_markup:rows.length?{inline_keyboard:rows}:{force_reply:true}};
  telegramCall_(token,'sendMessage',payload);
}

