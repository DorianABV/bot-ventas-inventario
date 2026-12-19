const source = require('../data-source.json');
function initialData() {
  const historicalTotal=source.rows.reduce((sum,r)=>sum+r[3]*r[4],0);
  const factor=source.actualStockPurchase/historicalTotal;
  return {
    currency: source.currency,
    finance: [{id:'GASTO-INICIAL-RECOJO',at:'2026-12-11T17:00:00.000Z',kind:'GASTO',sellerId:'APERTURA',amount:12,note:'Gasto de ejemplo'}],
    products: source.rows.map(([id,name,category,stock,sourceCost,sellBottle,buyBox,sellBox,ml]) => ({id,name,category,box:source.boxSizeConfirmed&&buyBox?12:null,buyBottle:null,buyBox:null,sellBottle:category==='MACERADO'&&ml===750?22:['VIN-BORGONA','VIN-ROSE','VIN-PERFECTO-AMOR','VIN-MARACUMANGO','MIS-MISTELA'].includes(id)?15:sellBottle,sellBox,ml,active:true})),
    movements: source.rows.filter(r=>r[3]>0).map(r=>({id:'INICIAL-'+r[0],at:'2026-12-11T17:00:00.000Z',kind:'INICIAL',productId:r[0],sellerId:'APERTURA',unit:'BOTELLA',quantity:r[3],pack:1,price:r[4]*factor,cost:0})),
    sellers: [{id:'VEN-1',name:'Alex',phone:'15550000001',active:true},{id:'VEN-2',name:'Sam',phone:'15550000002',active:true}]
  };
}
module.exports = {initialData};
