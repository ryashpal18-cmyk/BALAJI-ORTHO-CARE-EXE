'use strict';
const fs=require('fs'),path=require('path');
async function buildFixture(root){
 const esbuild=require(require.resolve('esbuild',{paths:[path.dirname(require.resolve('vite',{paths:[root]}))]}));
 const stubs={
  '@/components/DashboardLayout':`export const DashboardLayout=({children})=>{window.fixture.layoutRenders++;return <main>{children}</main>};`,
  '@/hooks/useDatabase':`import{useSyncExternalStore}from'react';const mutation={isPending:false,mutate(){window.fixture.writes++},async mutateAsync(payload){window.fixture.writes++;window.fixture.savedPayload=payload;return{smsQueued:false}}};export const useBills=()=>({data:useSyncExternalStore(window.fixture.subscribe,()=>window.fixture.bills),isLoading:false});export const usePatients=()=>({data:useSyncExternalStore(window.fixture.subscribe,()=>window.fixture.patients)});export const useAddBill=()=>mutation;export const useUpdateBill=()=>mutation;export const useDeleteBill=()=>mutation;`,
  '@/hooks/useDoctors':`const data=[];export const useDoctors=()=>({data});`,
  '@/hooks/useOrtho':`export const useAddFractureCase=()=>({mutateAsync:async()=>{window.fixture.writes++}});`,
  '@/hooks/useIsAdmin':`export const useIsAdmin=()=>({isAdmin:true});`,
  '@/hooks/use-toast':`export const toast=()=>{};`,
  '@/integrations/supabase/client':`export const supabase={};`,
  '@/lib/offlineQuery':`export const offlineUpdate=async()=>{window.fixture.writes++;return{}};`,
  '@/lib/offlineSync':`export const isOnline=async()=>false;`,
  '@/lib/clientLogger':`export const cLog={error(){},warn(){},info(){}};`,
  '@/pages/WhatsApp':`export const openWhatsAppWeb=()=>{window.fixture.writes++};`,
  'qrcode':`export default {toDataURL:async()=>''};`,
  'html2pdf.js':`export default ()=>{};`,
  'xlsx':`export const utils={json_to_sheet:rows=>{window.fixture.exported=rows;return{}},book_new:()=>({}),book_append_sheet(){}};export const writeFile=()=>{};`,
 };
 const bundle=await esbuild.build({absWorkingDir:root,stdin:{resolveDir:root,loader:'tsx',contents:`import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter,useNavigate}from'react-router-dom';import Billing from './src/pages/Billing';import{rememberBillingRegistration}from './src/lib/billingRegistration';import{businessDate}from'./src/lib/businessDate';const time=new Date(businessDate()+'T12:00:00+05:30');const patients=Array.from({length:1501},(_,i)=>({id:'p-'+i,name:'Synthetic Patient '+i,mobile:String(9000000000+i),created_at:new Date(time.getTime()-i*1000).toISOString()}));const bills=patients.map((p,i)=>({id:'bill-'+i,patient_id:p.id,patients:p,created_at:p.created_at,service:'Test:660',amount:660,discount:60,amount_paid:600,status:'Paid'}));const listeners=new Set();window.fixture={patients,bills,writes:0,exported:[],tallies:0,layoutRenders:0,rowListRenders:0,catalogReads:0,subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn)},updateBills:rows=>{window.fixture.bills=rows;listeners.forEach(fn=>fn())}};localStorage.setItem('bocc_service_catalog',JSON.stringify(Array.from({length:49},(_,i)=>({id:'service-'+i,name:'Saved service '+i,rate:300+i}))));function App(){const navigate=useNavigate();window.fixture.openRegisteredBill=patient=>{rememberBillingRegistration(patient.id);navigate('/billing',{state:{registeredPatient:patient}})};window.fixture.openBilling=()=>navigate('/billing');return <Billing/>;}createRoot(document.getElementById('root')).render(<MemoryRouter><App/></MemoryRouter>);`},bundle:true,write:false,loader:{'.jpg':'dataurl','.png':'dataurl'},jsx:'automatic',plugins:[{name:'synthetic-billing',setup(build){
 build.onResolve({filter:/^(@\/|qrcode$|xlsx$|html2pdf\.js$)/},a=>{
  if(stubs[a.path])return{path:a.path,namespace:'fixture'};
  const p=path.join(root,'src',a.path.slice(2));return{path:[p,p+'.ts',p+'.tsx'].find(f=>fs.existsSync(f)&&fs.statSync(f).isFile())};
 });
 build.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:root}));
 build.onLoad({filter:/Billing\.tsx$/},a=>({contents:fs.readFileSync(a.path,'utf8').replace('const billRows = useMemo(() => {','const billRows = useMemo(() => { window.fixture.rowListRenders++;'),loader:'tsx'}));
 build.onLoad({filter:/appConfig\.ts$/},a=>({contents:fs.readFileSync(a.path,'utf8').replace('export const getServiceCatalog = (): ServiceCatalogItem[] => {','export const getServiceCatalog = (): ServiceCatalogItem[] => { window.fixture.catalogReads++;'),loader:'ts'}));
 build.onLoad({filter:/collectionReport\.ts$/},a=>({contents:fs.readFileSync(a.path,'utf8').replace(/(export function cashTallyForPeriod\([^)]*\)\s*\{)/,'$1 window.fixture.tallies++;'),loader:'ts'}));
 }}]});return bundle.outputFiles[0].text;
}
async function verifyBillingUI(){
 const check=(v,msg)=>{if(!v)throw Error(msg)},wait=()=>new Promise(r=>setTimeout(r,60)),button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
 const input=(el,value)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));};
 for(let i=0;i<100&&!document.querySelector('tbody tr');i++)await wait();
 check(window.fixture.rowListRenders>0,'Bill row instrumentation must be active');
 check(document.querySelectorAll('tbody tr').length===50,'Must render only 50 of 1501 bills');
 check(document.querySelector('[aria-label="Bill list page"]').textContent.includes('1501'),'Total must include every matching bill');
 button('अगला पेज').click();await wait();check(document.querySelector('tbody').textContent.includes('Synthetic Patient 50'),'Next page must reach later bills');
 button('Excel Export').click();await wait();check(window.fixture.exported.length===1501,'Excel export must retain all matching bills, not just visible page');
 button('New Bill').click();await wait();
 const tallyCount=window.fixture.tallies, rowCount=window.fixture.rowListRenders, layoutCount=window.fixture.layoutRenders, catalogCount=window.fixture.catalogReads;
 const search=document.querySelector('input[placeholder="🔍 Type name or mobile number..."]');check(search,'Patient search field');
 input(search,'Synthetic Patient 1500');await wait();
 let dialog=document.querySelector('[role="dialog"]');dialog.querySelector('[role="combobox"]').click();await wait();
 check(document.querySelector('[role="listbox"]').textContent.includes('Synthetic Patient 1500'),'Search must find patient outside first 50');
 check(document.querySelectorAll('[role="option"]').length<=51,'Patient options must be bounded');
 [...document.querySelectorAll('[role="option"]')].find(n=>n.textContent.includes('Synthetic Patient 1500')).click();await wait();
 input(document.querySelector('[aria-label="Service 1 name"]'),'Synthetic service');await wait();
 input(document.querySelector('[aria-label="Service 1 rate"]'),'660');await wait();
 check(window.fixture.tallies===tallyCount,'Typing into form must not recalculate whole-clinic cash tally');
 check(window.fixture.rowListRenders===rowCount,'New Bill typing must not rebuild background bill action controls');
 check(window.fixture.layoutRenders===layoutCount,'New Bill typing must not rerender the sidebar/navigation');
 check(window.fixture.catalogReads===catalogCount,'Service typing must not reread localStorage catalog');
 check(window.fixture.writes===0,'Typing must not save bills or send messages');
 // Memoized rows must still update when genuine billing data changes.
 const changed=window.fixture.bills.map((b,i)=>i===50?{...b,amount:770,service:'Test:770'}:b);
 window.fixture.updateBills(changed);await wait();
 check(document.querySelector('tbody').textContent.includes('₹770'),'Bill list must refresh when bill data changes');
 check(window.fixture.rowListRenders>rowCount,'A real bill update must rebuild visible rows');
 const payments=[...dialog.querySelectorAll('input[placeholder="0"]')];check(payments.length===2,'Paid and discount fields');
 input(payments[0],'600');await wait();input(payments[1],'661');await wait();
 check(payments[1].max==='660'&&payments[1].getAttribute('aria-invalid')==='true','Discount above total must be marked immediately');
 check(dialog.querySelector('[data-diagnostic-action="save-bill"]').disabled,'Invalid discount must disable New Bill save');
 dialog.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await wait();
 check(window.fixture.writes===0,'Invalid discount must not save when submitting the form directly');
 input(payments[1],'660');await wait();
 check(!dialog.querySelector('[data-diagnostic-action="save-bill"]').disabled,'Discount equal to total is allowed');
 input(payments[1],'60');await wait();
 const performanceResult={bills:1501,renderedRows:document.querySelectorAll('tbody tr').length,exported:window.fixture.exported.length,backgroundRendersWhileTyping:0,catalogReadsWhileTyping:0};
 dialog.querySelector('form').requestSubmit();await wait();await wait();
 check(window.fixture.writes===1,'Save must commit exactly one synthetic bill');
 const payload=window.fixture.savedPayload;
 check(payload.patient_id==='p-1500'&&payload.amount===660&&payload.discount===60&&payload.amount_paid===600&&payload.status==='Paid','New Bill save must retain selected patient, total, discount, paid and status');
 document.querySelector('[title="Edit Bill"]').click();await wait();
 dialog=document.querySelector('[role="dialog"]');
 const editDiscount=dialog.querySelector('#bill-discount');
 input(editDiscount,String(Number(editDiscount.max)+1));await wait();
 check(editDiscount.getAttribute('aria-invalid')==='true'&&dialog.querySelector('[data-diagnostic-action="update-bill"]').disabled,'Edit Bill must apply the same discount limit');
 dialog.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await wait();
 check(window.fixture.writes===1,'Invalid discount must not update the existing bill');
 const priorSaves=window.fixture.writes;
 dialog.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await wait();
 const registered={id:'local_new-patient',name:'Synthetic Patient 1',mobile:window.fixture.patients[1].mobile,address:'New Village'};
 window.fixture.openRegisteredBill(registered);await wait();
 dialog=document.querySelector('[role="dialog"]');
 check(dialog.querySelector('[role="combobox"]').textContent.includes('New Village'),'The exact registered patient must be selected before the list refreshes, even with a matching name and mobile');
 check(dialog.querySelector('input[placeholder="🔍 Type name or mobile number..."]').value==='','Registration should not require a manual search');
 dialog.querySelector('[role="combobox"]').click();await wait();
 check(document.querySelector('[role="option"]').textContent.includes('New Village'),'The registered patient must be the first option');
 document.querySelector('[role="option"]').click();await wait();
 window.fixture.patients=[...window.fixture.patients,{...registered,id:'new-patient',address:'Synced Village'}];
 window.fixture.updateBills(window.fixture.bills);await wait();
 check(dialog.querySelector('[role="combobox"]').textContent.includes('Synced Village'),'The selection must survive the ID change after sync');
 button('Close').click();await wait();
 check(!document.querySelector('[role="dialog"]'),'The registered bill dialog must close before reopening');
 window.fixture.openBilling();await wait();
 button('New Bill').click();await wait();
 dialog=document.querySelector('[role="dialog"]');
 check(dialog,'New Bill must reopen without registration navigation state');
 check(dialog.querySelector('[role="combobox"]').textContent.includes('Synced Village'),'Manually reopening New Bill without navigation state must show the saved registration');
 dialog.querySelector('[role="combobox"]').click();await wait();
 check(document.querySelector('[role="option"]').textContent.includes('Synced Village'),'The recent registration stays first when the form is reopened');
 document.querySelector('[role="option"]').click();await wait();
 input(document.querySelector('[aria-label="Service 1 name"]'),'Synthetic service');await wait();
 input(document.querySelector('[aria-label="Service 1 rate"]'),'100');await wait();
 dialog.querySelector('form').requestSubmit();await wait();
 check(window.fixture.writes===priorSaves+1&&window.fixture.savedPayload.patient_id==='new-patient','The bill must be saved against the registered patient, using its current ID');
 button('New Bill').click();await wait();
 check(document.querySelector('[role="dialog"] [role="combobox"]').textContent.includes('Select patient'),'The following unrelated bill must not reuse the already billed registration');
 return {...performanceResult,syntheticSaves:window.fixture.writes};
}
module.exports={buildFixture,verifyBillingUI};
