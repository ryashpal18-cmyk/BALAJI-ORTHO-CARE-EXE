'use strict';
const assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm'),ts=require('typescript');
const root=path.resolve(__dirname,'..'),loaded=new Map();let passed=0;
function load(file){file=path.resolve(root,file);if(loaded.has(file))return loaded.get(file);const mod={exports:{}};loaded.set(file,mod.exports);const source=fs.readFileSync(file,'utf8');const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(js,{module:mod,exports:mod.exports,require:n=>load(path.resolve(path.dirname(file),n+'.ts')),Date,Intl,console});return mod.exports;}
const ledger=load('src/lib/paymentLedger.ts'),report=load('src/lib/collectionReport.ts'),{businessDate}=load('src/lib/businessDate.ts');
const oldBill={id:'old',amount:1000,discount:100,amount_paid:600,status:'Partial',created_at:'2026-10-01T06:00:00Z',payment_mode:'Cash',patients:{name:'Old <script>Patient</script>'},payment_history:[{id:'initial',amount:100,paid_at:'2026-10-01T06:00:00Z',payment_mode:'Cash'},{id:'part1',amount:200,paid_at:'2026-10-24T04:00:00Z',payment_mode:'UPI'},{id:'part2',amount:300,paid_at:'2026-10-24T05:00:00Z',payment_mode:'Cash'}]};
const newBill={id:'new',amount:500,discount:0,amount_paid:250,status:'Partial',created_at:'2026-10-24T06:00:00Z',payment_history:[{id:'new-pay',amount:250,paid_at:'2026-10-24T06:00:00Z',payment_mode:'Card'}]};
const bills=[oldBill,newBill],before=JSON.stringify(bills),today='2026-10-24';
function pass(name){passed++;console.log('PASS '+name);}
function source(file){return fs.readFileSync(path.join(root,file),'utf8');}
function find(file,predicate){const sf=ts.createSourceFile(file,source(file),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let text;function walk(n){if(predicate(n,sf))text=n.getText(sf);ts.forEachChild(n,walk);}walk(sf);assert.ok(text,file);return text;}
function expression(file,name){const sf=ts.createSourceFile(file,source(file),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let text;function walk(n){if(ts.isVariableDeclaration(n)&&n.name.getText(sf)===name)text=n.initializer.getText(sf);ts.forEachChild(n,walk);}walk(sf);return text;}
function evaluate(code,deps={}){const c={Date,Intl,console,useMemo:fn=>fn(),...deps};vm.runInNewContext(ts.transpileModule('globalThis.value=('+code+');',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,c);return c.value;}
(async()=>{
 const current=report.cashTallyForPeriod(bills,today,today);assert.equal(current.received,750);assert.equal(current.previousDueReceived,500);assert.equal(current.total,500);assert.equal(current.pending,250);pass('today combines new-bill receipt 250 plus two old-due receipts 200+300; bill totals and balances stay separate');
 const prior=report.cashTallyForPeriod(bills,'2026-10-01','2026-10-01');assert.equal(prior.received,100);assert.equal(prior.total,1000);assert.equal(prior.pending,300);assert.equal(JSON.stringify(bills),before);pass('old billing day keeps only its original received 100, not the later cumulative 600; reports do not mutate data');
 assert.equal(report.cashTallyForPeriod([oldBill],today,today).received,500);assert.equal(report.cashTallyForPeriod([oldBill],today,today).total,0);pass('old due collection is visible even when no new bill exists today');
 const full={...oldBill,...ledger.withPaymentHistory(oldBill,{amount_paid:900},'full','2026-10-25T06:00:00Z')};assert.equal(full.created_at,oldBill.created_at);assert.equal(report.cashTallyForPeriod([full],'2026-10-25','2026-10-25').received,300);assert.equal(report.cashTallyForPeriod([full],today,today).received,500);assert.equal(report.cashTallyForPeriod([full],'2026-10-01','2026-10-31').received,900);pass('full clearing counts only the new increment on that day and monthly total counts every receipt once');
 const midnight={...newBill,payment_history:[{id:'before',amount:25,paid_at:'2026-10-23T18:29:59Z',payment_mode:'Cash'},{id:'after',amount:75,paid_at:'2026-10-23T18:30:00Z',payment_mode:'UPI'}]};assert.equal(report.cashTallyForPeriod([midnight],today,today).received,75);assert.equal(report.cashTallyForPeriod([midnight],'2026-10-23','2026-10-23').received,25);pass('India midnight boundary uses receipt dates regardless of machine timezone');
 const refunded={...full,...ledger.withPaymentHistory(full,{amount_paid:850},'refund','2026-10-26T06:00:00Z')};assert.equal(report.cashTallyForPeriod([refunded],'2026-10-26','2026-10-26').received,-50);assert.equal(report.cashTallyForPeriod([refunded],today,today).received,500);pass('negative corrections/refunds affect their receipt day without moving prior receipts');
 const legacy={id:'legacy',amount:500,amount_paid:200,created_at:'2026-09-01T06:00:00Z'};assert.equal(report.cashTallyForPeriod([legacy],today,today).received,0);assert.equal(report.cashTallyForPeriod([legacy],'2026-09-01','2026-09-01').received,200);pass('legacy records keep the existing fallback; unknown historic payment dates are not fabricated as today');
 const dueHistory=load('src/lib/dueCollectionHistory.ts');
 const cleared={...oldBill,status:'Paid',amount_paid:900,payment_history:[...oldBill.payment_history,
   {id:'last',amount:300,paid_at:'2026-10-24T18:30:00Z',payment_mode:'UPI',source:'due_collection'}]};
 const adjusted={...cleared,status:'Partial',amount_paid:700,payment_history:[...cleared.payment_history,
   {id:'fix',amount:-200,paid_at:'2026-10-27T05:30:00Z',payment_mode:'UPI',corrects_receipt_id:'last'},
   {id:'reclass:out',amount:-100,paid_at:'2026-10-27T05:31:00Z',payment_mode:'Cash'},
   {id:'reclass:in',amount:100,paid_at:'2026-10-27T05:31:00Z',payment_mode:'UPI'}]};
 const dueRows=Array.from(dueHistory.dueCollectionHistory([cleared,newBill,legacy]),r=>[r.receipt.id,r.date]);
 assert.deepEqual(dueRows,[['last','2026-10-25'],['part2',today],['part1',today]]);
 const adjustedRows=dueHistory.dueCollectionHistory([adjusted]);
 assert.equal(adjustedRows.find(r=>r.receipt.id==='last').remaining,100);
 assert.equal(adjustedRows.find(r=>r.date==='2026-10-27').amount,-200);
 assert.equal(dueHistory.duePeriodStart('2026-08-31','six-months'),'2026-02-28');
 assert.equal(dueHistory.duePeriodStart('2028-03-31','month'),'2028-02-29');
 pass('due history includes fully cleared bills, uses IST dates and links corrections without counting invoice deposits or reclassifications');
 const clearedRows=dueHistory.clearedDueBills([cleared,adjusted,newBill,legacy]);
 assert.equal(clearedRows.length,1);
 assert.equal(clearedRows[0].date,'2026-10-25');
 assert.equal(clearedRows[0].amount,300);
 assert.equal(clearedRows[0].paid,900);
 const split={...adjusted,amount_paid:900,status:'Paid',payment_history:[...adjusted.payment_history,
   {id:'cash',amount:80,paid_at:'2026-10-29T08:00:00Z',payment_mode:'Cash',group_id:'split',source:'due_collection'},
   {id:'upi',amount:120,paid_at:'2026-10-29T08:00:00Z',payment_mode:'UPI',group_id:'split',source:'due_collection'}]};
 const closedAgain=dueHistory.clearedDueBills([split])[0];
 assert.equal(closedAgain.date,'2026-10-29');
 assert.equal(closedAgain.amount,200);
 assert.equal(closedAgain.paid,900);
 const reclassified={...cleared, payment_history:[...cleared.payment_history,
   {id:'reclass:cash:out',amount:-100,paid_at:'2026-10-26T05:00:00Z',payment_mode:'Cash'},
   {id:'reclass:upi:in',amount:100,paid_at:'2026-10-26T05:00:00Z',payment_mode:'UPI'}]};
 assert.equal(dueHistory.clearedDueBills([reclassified])[0].date,'2026-10-25');
 pass('Due Clear shows the final payment and bill total, drops reopened bills, and combines split payments on re-clearance');
 for(const [file,name] of [['src/pages/Billing.tsx','cashTally'],['src/pages/CashTally.tsx','tally']]){const value=evaluate(expression(file,name),{bills,patients:[],reportPatients:[],fromDate:today,toDate:today,cashTallyForPeriod:report.cashTallyForPeriod});assert.equal(value.received,750);assert.equal(value.previousDueReceived,500);}pass('actual Billing and Cash Tally expressions include the old bill today');
 const homeReceived=evaluate(expression('src/pages/Dashboard.tsx','todayTotalAmount'),{stats:{todayRevenue:750},todayBills:[newBill]});assert.equal(homeReceived,750);pass('home dashboard card reads actual received income, including old dues, rather than today invoice gross');
 const indiaDate=value=>value===undefined?today:businessDate(value);
 const stats=evaluate(expression('src/pages/RevenueDashboard.tsx','stats'),{bills,patients:[],today,serviceTotals:load('src/lib/reportMetrics.ts').serviceTotals,outstandingBills:load('src/lib/reportMetrics.ts').outstandingBills,useMemo:fn=>fn(),collectionRows:ledger.collectionRows,businessDate:indiaDate,getLast30Days:()=>['2026-10-01',today]});assert.equal(stats.todayRevenue,750);assert.equal(stats.monthRevenue,850);assert.equal(stats.dailyRevenue[0].revenue,100);assert.equal(stats.dailyRevenue[1].revenue,750);assert.equal(stats.outstanding,550);assert.equal(stats.paymentModes.find(x=>x.name==='UPI').value,200);pass('actual Revenue Dashboard daily/monthly charts, received total and receipt modes reconcile');
 const ast=ts.createSourceFile('analytics',source('src/pages/Analytics.tsx'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let fn;function visit(n){if(ts.isPropertyAssignment(n)&&n.name.getText(ast)==='queryFn')fn=n.initializer.getText(ast);ts.forEachChild(n,visit);}visit(ast);
 const fixedTime=Date.parse('2026-10-24T12:00:00Z');class FixedDate extends Date{constructor(...args){super(...(args.length?args:[fixedTime]));}static now(){return fixedTime;}}
 const analytics=await evaluate(fn,{Date:FixedDate,uniquePatientCount:items=>new Set(items.map(b=>b.patient_id)).size,businessDate:indiaDate,collectionRows:ledger.collectionRows,MONTHS:['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],readBranchTable:async table=>table==='billing'?[{...oldBill,id:'local_old',_pendingSync:true},newBill]:[]})();
 assert.equal(analytics.monthlyRevTotal,850);assert.equal(analytics.monthlyRevenue.find(x=>x.month==='Oct').revenue,850);assert.equal(analytics.pendingDues,550);pass('Analytics uses the complete local receipt ledger, including unsynced due collections');
 let html='';const printCode=find('src/pages/CashTally.tsx',n=>ts.isFunctionDeclaration(n)&&n.name?.getText()==='printDailyReport');const print=evaluate(printCode,{window:{open:()=>({document:{close(){}}})},businessDate,escapeHtml:s=>String(s??'').replaceAll('<','&lt;').replaceAll('>','&gt;'),writeReportDocument:(_w,text)=>html=text});print([newBill],report.periodCollections(bills,today,today),current,today,today);assert.ok(html.includes('Old &lt;script&gt;Patient&lt;/script&gt;'));assert.ok(html.includes('2026-10-01'));assert.ok(html.includes('₹750'));assert.ok(html.includes('₹250'));assert.equal(html.includes('<script>Patient</script>'),false);pass('printed Cash Tally shows old-bill receipt, both dates and a reconciled collection footer safely');
 console.log(passed+' due collection date checks passed; synthetic data only.');
})().catch(e=>{console.error(e);process.exitCode=1;});
