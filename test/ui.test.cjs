const test=require('node:test');
const assert=require('node:assert/strict');
const {render}=require('../src/whatsapp-ui.cjs');
const Vinos=require('../google-apps-script/Core.js');
test('seven-option main menu uses native WhatsApp list',()=>{const r=Vinos.step({products:[],movements:[],seller:{},now:1,eventId:'a'},null,'hola');const m=render(r.ui,r.reply);assert.equal(m.interactive.type,'list');assert.equal(m.interactive.action.sections[0].rows.length,7);});
test('confirm and cancel use native reply buttons',()=>{const m=render({token:'a',options:[{id:'1',title:'Confirmar venta'},{id:'2',title:'Cancelar'}],body:'Total S/ 37'},'');assert.equal(m.interactive.type,'button');assert.equal(m.interactive.action.buttons.length,2);});
test('long catalogs have safe navigation and preserve descriptions',()=>{const options=Array.from({length:37},(_,i)=>({id:String(i+1),title:'Macerado con nombre largo '+i+' 750 ml'}));for(let page=0;page<5;page++){const m=render({token:'a',options,body:'Elige un vino',page},'');const rows=m.interactive.action.sections[0].rows;assert.ok(rows.length<=10);assert.ok(rows.every(r=>r.title.length<=24));assert.ok(rows.every(r=>!r.description||r.description.length<=72));}const first=render({token:'a',options,body:'Elige',page:0},'');assert.match(first.interactive.action.sections[0].rows.at(-1).id,/page:a:1/);});
