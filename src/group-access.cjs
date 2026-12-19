const {phoneFromJid}=require('./local-whatsapp.cjs');
async function verifyBusinessGroup(metadata,{name,sellers,botPhone,botLid,mapping}){
  if(metadata.subject.normalize('NFC')!==name.normalize('NFC'))return false;
  const expected=new Set([...sellers,botPhone]);const members=new Set();
  for(const p of metadata.participants){
    let phone=phoneFromJid(p.phoneNumber)||phoneFromJid(p.id);
    if(!phone&&p.id===botLid)phone=botPhone;
    if(!phone&&p.id.endsWith('@lid'))phone=phoneFromJid(await mapping.getPNForLID(p.id));
    if(!phone||!expected.has(phone))return false;members.add(phone);
  }
  return members.size===expected.size;
}
module.exports={verifyBusinessGroup};
