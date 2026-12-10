// Run with Node 22.13+ (node:sqlite) after npm install. No network or real clinic data.
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite'),ts=require('typescript');
const root=path.resolve(__dirname,'..'),noop=()=>{},log={info:noop,warn:noop,error:noop};
let failQueue=false, failQueueAt=0, queueWrites=0;
class SQLiteAdapter {
 constructor(file){this.db=new DatabaseSync(file);this.depth=0;}
 pragma(sql){this.db.exec('PRAGMA '+sql)} exec(sql){this.db.exec(sql)} close(){this.db.close()}
 prepare(sql){const st=this.db.prepare(sql);return {all:(...a)=>st.all(...a),get:(...a)=>st.get(...a),run:(...a)=>{if(/INSERT INTO mutation_queue/.test(sql) && (failQueue || (++queueWrites === failQueueAt)))throw Error('simulated disk failure');return st.run(...a)}}}
 transaction(fn){return (...args)=>{const n=++this.depth,key='t'+n;this.db.exec('SAVEPOINT '+key);try{const value=fn(...args);this.db.exec('RELEASE '+key);return value}catch(e){this.db.exec('ROLLBACK TO '+key);this.db.exec('RELEASE '+key);throw e}finally{--this.depth}}}
}
const moduleStore={exports:{}};
vm.runInNewContext(fs.readFileSync(root+'/sqlite-store.cjs','utf8'),{module:moduleStore,require:n=>n==='better-sqlite3'?SQLiteAdapter:n==='./logger.cjs'?{logInfo:noop,logError:noop}:require(n),console});
const testDir=fs.mkdtempSync(path.join(require('os').tmpdir(),'balaji-offline-test-'));
const store=moduleStore.exports;store.init(testDir);
const storage=new Map([["bocc_selected_branch","00000000-0000-4000-8000-000000000010"]]);const localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
const bridge={};
for(const name of ['cacheMergeServer','cacheGetAll','cacheGetRow','cacheSetRows','cacheReplaceTable','cacheUpsertRow','cacheDeleteRow','cacheReplaceRowKey','queueGetAll','queueRemove','queueUpdate','metaSet','commitMutation','commitBatch','snapshot','restoreSnapshot','adjustStock'])
 bridge[name]=async(...args)=>{try{return {success:true,data:structuredClone(store[name](...args))}}catch(e){return {success:false,error:e.message}}};
bridge.queueAdd=async m=>{try{return {success:true,id:store.queueAdd(m)}}catch(e){return {success:false,id:-1,error:e.message}}};
bridge.metaGet=async key=>({success:true,value:store.metaGet(key)});
const windowMock={electron:{offline:bridge},addEventListener:noop};
function load(file,names,deps={}){
 let source=fs.readFileSync(root+'/'+file,'utf8').replace(/^import[\s\S]*?from\s+["'][^"']+["'];?/gm,'').replaceAll('import.meta.env','({})');
 source=ts.transpile(source.replace(/\bexport\s+/g,''),{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS});
 const ctx={...require("./audit-fixtures.cjs").smsReview(deps),normalizeBill:require("./audit-fixtures.cjs").normalizeBill,ensureCloudSession:async()=>true,exports:{},console,window:windowMock,localStorage,navigator:{onLine:false},cLog:log,crypto:require('crypto').webcrypto,Blob,atob,setTimeout,setInterval,clearTimeout,clearInterval,...deps};
 if (ctx.supabase) ctx.supabase = require("./audit-fixtures.cjs").queryMock(ctx.supabase);
 vm.createContext(ctx);vm.runInContext(source+'\n;globalThis.api={'+names.join(',')+'};',ctx);return ctx.api;
}
const db=load('src/lib/offlineDb.ts',['cacheUpsertRowFromServer','cacheGetAll','cacheGetRow','cacheUpsertRow','cacheReplaceTable','cacheSetRows','cacheDeleteRow','cacheReplaceRowKey','queueAdd','queueGetAll','queueUpdate','queueRemove','queueRemapRowId','metaSet','commitMutation','commitBatch','tempId','getLocalSnapshot','atomicStockAdjustment','MAX_SYNC_RETRIES']);
const payment=load('src/lib/paymentLedger.ts',['paymentHistory','withPaymentHistory','collectionRows']);

const {normalizeBill}=require('./audit-fixtures.cjs');
const invoice=load('src/lib/invoiceNumber.ts',['invoiceNumber']);
const sms=load('src/lib/billSmsMessage.ts',['buildBillSmsMessage','hasPlasterRemovalProduct']);
const dates=load('src/lib/businessDate.ts',['businessDate']);
const plaster=load('src/lib/plasterActive.ts',['isPlasterActive'],dates);
const ids=load('src/lib/doctors.ts',['normId']);
const save=load('src/lib/saveBillOffline.ts',['saveBillOffline'],{...db,...payment,...invoice,...sms,...dates,...plaster,...ids,normalizeBill,normalizeIndianMobile:x=>'91'+x,isValidMobile:x=>/^\d{10}$/.test(x),runSync:async()=>{}}).saveBillOffline;
const amounts=load('src/lib/billAmounts.ts',['billDue','netBillAmount']);
const canonicalId=id=>String(id||'').replace(/^local_/,'');
const attendance=load('src/lib/followupState.ts',['attendedVisit']);
const pending=load('src/lib/plasterActive.ts',['pendingCaseFollowup'],{...dates,...attendance});
const offline=load('src/lib/offlineQuery.ts',['offlineInsert','offlineUpdate','offlineDelete'],{...db,...payment,...dates,...plaster,...attendance,isOnline:async()=>false,runSync:noop});
const reminders=load('src/lib/dueReminder.ts',['queueDueReminder'],{...db,...amounts,canonicalId,normalizeIndianMobile:x=>'91'+x,isValidMobile:()=>true,runSync:async()=>{}});
function expression(file,name) { const text=fs.readFileSync(root+'/'+file,'utf8'),ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let out;function walk(n){if(ts.isVariableDeclaration(n)&&n.name.getText(ast)===name)out=n.initializer;ts.forEachChild(n,walk)}walk(ast);return {node:out,ast}; }
function evaluate(code,ctx){return vm.runInNewContext(ts.transpile('const result = '+code+';',{target:ts.ScriptTarget.ES2022})+'result',ctx)}
(async()=>{
 const patient={id:'local_00000000-0000-4000-8000-000000000111',name:'Test Patient',mobile:'9123456780',branch_id:'branch-test'};store.cacheUpsertRow('patients',patient,'id');
 const input={patient_id:patient.id,amount:1000,discount:200,amount_paid:300,service:'Consultation:1000'};
 failQueueAt=2;await assert.rejects(()=>save(input),/disk/);assert.equal(store.cacheGetAll('billing').length,0);assert.equal(store.cacheGetAll('sms_logs').length,0);assert.equal(store.queueGetAll().length,0);
 failQueueAt=0;const saved=await save(input);assert.equal(saved.smsQueued,true);assert.equal(store.queueGetAll().length,2);assert.match(store.queueGetAll().find(q=>q.op==='sms').payload.message,/हार्दिक स्वागत है/);assert.equal(saved.payment_history[0].amount,300);
 store.close();store.init(testDir);assert.equal(store.cacheGetAll('billing').length,1);assert.equal(store.queueGetAll().length,2);console.log('PASS atomic bill/SMS rollback on second write failure, welcome message and payment history survive restart');
 // Bill pending cloud upload must not block its SMS lane.
 let sent=0;windowMock.electron.sendSMS=async()=>{sent++;return {ok:true}};
 const sync=load('src/lib/offlineSync.ts',['runSync'],{...db,...amounts,ensureCloudSession:async()=>false,isValidMobile:()=>true,navigator:{onLine:true}});await sync.runSync();assert.equal(sent,1);assert.equal(store.queueGetAll().filter(q=>q.table==='billing').length,1);console.log('PASS pending cloud bill does not block atomic SMS outbox');
 const file='src/pages/DueAmount.tsx';let e=expression(file,'dueBills');const due=evaluate(e.node.arguments[0].getText(e.ast),{bills:[{...input,id:'bill',created_at:'2026-10-08'}]})();assert.equal(due[0]._due,500);assert.equal(due[0]._total,800);
 // Text SMS includes gross, discount, net, paid and due without changing the bill.
 const discounted=await save({...input,amount:660,discount:60,amount_paid:600,service:'X-Ray:300|Consultation:360'});
 const text=store.queueGetAll().find(q=>q.op==='sms' && q.payload.billing_id===discounted.id).payload.message;
 assert.match(text,/हार्दिक स्वागत है/);assert.match(text,/कुल बिल: ₹660/);assert.match(text,/छूट: ₹60/);assert.match(text,/देय राशि: ₹600/);assert.match(text,/जमा: ₹600/);assert.match(text,/बाकी: ₹0/);assert.match(text,/सेवा: X-Ray, Consultation/);assert.equal(discounted.amount,660);assert.equal(discounted.discount,60);assert.equal(discounted.amount_paid,600);
 const unpaid=await save({...input,amount:660,discount:0,amount_paid:600,service:'X-Ray:660'});
 e=expression(file,'dueBills');const remaining=evaluate(e.node.arguments[0].getText(e.ast),{bills:[discounted,unpaid]})();
 assert.equal(remaining.length,1);assert.equal(remaining[0].id,unpaid.id);assert.equal(remaining[0]._due,60);
 assert.equal(discounted.status,'Paid');assert.equal(unpaid.status,'Partial');
 console.log('PASS welcome SMS with unchanged bill total, discount, payment and Due-page inclusion');
 failQueueAt=queueWrites+2;
 await assert.rejects(()=>reminders.queueDueReminder(unpaid.id),/disk/);
 assert.equal(store.cacheGetRow('billing',unpaid.id).workflow_data?.last_reminder,undefined);
 assert.equal(store.queueGetAll().filter(q=>q.op==='sms' && q.payload.smsType==='due_reminder').length,0);
 failQueueAt=0;
 const outcomes=await Promise.all([reminders.queueDueReminder(unpaid.id),reminders.queueDueReminder(unpaid.id)]);
 assert.deepEqual(outcomes.sort(),['already-queued','queued']);
 const reminder=store.queueGetAll().find(q=>q.payload.smsType==='due_reminder');
 assert.equal(reminder.payload.expectedDue,60);
 await offline.offlineUpdate('billing',unpaid.id,{_collectAmount:60,_expectedPaid:600,_receiptId:'clear-before-send',payment_mode:'Cash'});
 await sync.runSync();
 assert.equal(store.cacheGetRow('sms_logs',reminder.payload.messageId).status,'failed');
 assert.equal(store.queueGetAll().filter(q=>q.op==='sms' && q.payload.smsType==='due_reminder').length,0);
 console.log('PASS due reminder rollback, duplicate prevention, and cancellation after payment');
 const fullyPaid=await offline.offlineUpdate('billing',saved.id,{
   _collectAmount:due[0]._due,_expectedPaid:300,_receiptId:'full-due',payment_mode:'Cash',
 });
 assert.equal(fullyPaid.amount,1000);assert.equal(fullyPaid.amount_paid,800);assert.equal(fullyPaid.status,'Paid');
 assert.equal(fullyPaid.payment_history.at(-1).source,'due_collection');
 assert.equal(fullyPaid.payment_history.at(-1).amount,500);
 const notices=[];e=expression(file,'handleSendSMS');await evaluate(e.node.getText(e.ast),{setSendingId:()=>{},queueDueReminder:async()=>{throw Error('disk full')},toast:x=>notices.push(x)})({...due[0],patients:patient});assert.equal(notices[0].title,'Reminder कतार में नहीं जुड़ा');console.log('PASS discounted due and full-payment amount; no false SMS success');
 e=expression('src/pages/Ortho.tsx','handleSave');let caseRow;const notices2=[];await evaluate(e.node.getText(e.ast),{name:'Test Patient',mobile:'+919123456780',bodySelection:{body_part:'Arm'},fractureType:'Test',selPt:null,savingCase:{current:false},cacheGetAll:async()=>[patient],addPatient:{mutateAsync:async()=>{throw Error('Duplicate patient')}},addCase:{mutateAsync:async r=>caseRow=r},age:'',cause:'',plasterType:'POP',plasterDate:'2026-10-08',followupDays:'7',nextFU:'2026-10-15',notes:'',toast:{success:x=>notices2.push(x),error:x=>{throw Error(x)}},sendSMS:async()=>({ok:true,queued:true}),tplReminder:()=>'',resetForm:()=>{},refetchCases:()=>{},refetchFollowups:()=>{}})();assert.equal(caseRow.patient_id,patient.id);console.log('PASS Ortho save reuses local patient without any network dependency');
 const correctionDate=dates.businessDate();
 const removedCase={id:'removed-case',patient_id:'correction-patient',plaster_status:'Removed',plaster_date:'2024-01-01',
   next_followup_date:correctionDate,workflow_data:{removed_on:correctionDate,followup_state:'आ गया',followup_for:correctionDate}};
 store.cacheUpsertRow('fracture_cases',removedCase,'id');
 assert.equal(pending.pendingCaseFollowup(removedCase),false);
 const reopened=await offline.offlineUpdate('fracture_cases',removedCase.id,{_reopenPlasterReason:'Entry correction'});
 assert.equal(reopened.plaster_status,'Active');
 assert.equal(reopened.plaster_date,removedCase.plaster_date);
 assert.equal(reopened.workflow_data.plaster_reopen_history[0].reason,'Entry correction');
 assert.equal(pending.pendingCaseFollowup(reopened),false);
 const corrected=await offline.offlineUpdate('fracture_cases',removedCase.id,{_undoFollowup:correctionDate});
 assert.equal(pending.pendingCaseFollowup(corrected),true);
 assert.equal(corrected.workflow_data.followup_history.at(-1).action,'attendance_reversed');
 console.log('PASS reopen preserves the original plaster date and undo attendance keeps its history');
 const normal={...patient,id:'00000000-0000-4000-8000-000000000112'};
 store.cacheUpsertRow('patients',normal,'id');
 const plasterBill={...input,created_at:'2026-12-08T18:35:00Z',service:'X-Ray:600| cRaFt-BD :400'};
 const active={id:'active',patient_id:patient.id.slice(6),plaster_status:'Active',plaster_date:'2026-12-01',workflow_data:{followup_note:'Keep me'}};
 const other={...active,id:'other',patient_id:'00000000-0000-4000-8000-000000000113'};
 const expired={...active,id:'expired',plaster_date:'2026-09-01'};
 [active,other,expired].forEach(row=>store.cacheUpsertRow('fracture_cases',row,'id'));
 assert.equal((await save({...plasterBill,patient_id:normal.id})).removedPlasters,0);
 assert.equal(store.cacheGetRow('fracture_cases','active').plaster_status,'Active');
 const beforeFailure=store.cacheGetAll('billing').length;
 failQueueAt=queueWrites+3;
 await assert.rejects(()=>save(plasterBill),/disk/);
 assert.equal(store.cacheGetAll('billing').length,beforeFailure);
 assert.equal(store.cacheGetRow('fracture_cases','active').plaster_status,'Active');
 failQueueAt=0;
 assert.equal((await save(plasterBill)).removedPlasters,1);
 const removed=store.cacheGetRow('fracture_cases','active');
 assert.equal(removed.plaster_status,'Removed');
 assert.equal(removed.workflow_data.removed_on,'2026-12-09');
 assert.equal(removed.workflow_data.followup_note,'Keep me');
 assert.equal(store.cacheGetRow('fracture_cases','expired').plaster_status,'Active');
 assert.equal(store.cacheGetRow('fracture_cases','other').plaster_status,'Active');
 assert.equal((await save({...plasterBill,service:'Dicogel 30g:1000'})).removedPlasters,0);
 store.cacheUpsertRow('fracture_cases',{...active,id:'new-cast'},'id');
 assert.equal((await save({...plasterBill,service:'Dicogel 30g:1000'})).removedPlasters,1);
 assert.equal(store.cacheGetRow('fracture_cases','new-cast').plaster_status,'Removed');
 console.log('PASS both removal products, patient identity with a shared mobile, active date window, retained history and failed bill rollback');
 store.close();fs.rmSync(testDir,{recursive:true,force:true});
})().catch(e=>{console.error(e);try{store.close()}catch{};fs.rmSync(testDir,{recursive:true,force:true});process.exitCode=1});
