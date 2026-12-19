const readline = require('node:readline/promises');
const {randomUUID} = require('node:crypto');
const Vinos = require('../google-apps-script/Core.js');
const {initialData} = require('./seed.cjs');
const data = initialData();
let sellerIndex=0;
const sessions = {};
const rl = readline.createInterface({input:process.stdin,output:process.stdout});
console.log('DEMOSTRACIÓN LOCAL. Parte del stock de tu tabla, pero los cambios NO se guardan ni se envían a Google o WhatsApp.\nEscribe /vendedor para alternar entre los dos vendedores, /salir para terminar.\n'+Vinos.MENU);
(async()=>{
  while (true) {
    const input = await rl.question('\nVendedor '+(sellerIndex+1)+'> ');
    if(input==='/salir') break;
    if(input==='/vendedor') {sellerIndex=1-sellerIndex;continue;}
    const seller = data.sellers[sellerIndex];
    try {
      const r = Vinos.step({...data,seller,now:Date.now(),eventId:randomUUID()},sessions[seller.id],input);
      sessions[seller.id]=r.session;
      if(r.movements) data.movements.push(...r.movements);
      else if(r.movement) data.movements.push(r.movement);
      if(r.product) data.products.push(r.product);
      if(r.financeMovement) data.finance.push(r.financeMovement);
      console.log('\n'+r.reply);
      if(r.movement) console.log('\n[Vista previa del aviso al otro vendedor] '+seller.name+' registró '+r.movement.kind+': '+r.movement.quantity+' '+r.movement.unit+'.');
    } catch(e) {console.log('No se guardó: '+e.message);}
  }
  rl.close();
})();
