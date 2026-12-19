// Variante de transporte para comprobar menús nativos en dispositivos vinculados.
async function sendWrappedButtons(sock,api,to,content,messageId){
  const built=await api.generateWAMessageContent(content,{});
  if(!built.interactiveMessage)throw Error('Esta prueba requiere un menú nativo.');
  const wrapped={viewOnceMessage:{message:{messageContextInfo:{deviceListMetadata:{},deviceListMetadataVersion:2},...built}}};
  const message=api.generateWAMessageFromContent(to,wrapped,{userJid:sock.user.id,messageId});
  const biz=api.getBizNodeForMessage(message.message);
  if(!biz)throw Error('Falta la estructura del menú.');
  await sock.relayMessage(to,message.message,{messageId:message.key.id,additionalNodes:[biz,{tag:'bot',attrs:{biz_bot:'1'}}],awaitServerAck:true});
  return message;
}
module.exports={sendWrappedButtons};
