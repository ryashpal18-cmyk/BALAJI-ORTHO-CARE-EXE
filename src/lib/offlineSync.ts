import { billDue } from "./billAmounts";
import { warmRegistrationNumbers, warmInvoiceNumbers } from "./patientRegistration";
import { normalizeBill } from "./paymentLedger";
import { smsCloudRow, SMS_REVIEW_STATUSES } from "./smsReview";
import { fetchCompleteTable, OPERATIONAL_TABLES, resetCloudSchemaBackoff } from "./completeFetch";
import { ensureCloudSession } from "./localSession";
// ─────────────────────────────────────────────────────────────────────────
// Network status + background sync engine
// ─────────────────────────────────────────────────────────────────────────

import { supabase, usesApiSync } from "@/integrations/supabase/client";
import { cLog } from "@/lib/clientLogger";
import { isValidMobile } from "@/lib/utils";
import { queryClient } from "@/lib/queryClient";
import { metaSet, commitMutation, queueGetAll, queueRemove, queueUpdate, queueRemapRowId, cacheReplaceRowKey, cacheDeleteRow, cacheReplaceTable, cacheUpsertRow, cacheGetRow, cacheGetAll, backupCacheToDisk, QueuedMutation, MAX_SYNC_RETRIES } from "./offlineDb";


declare global {
  interface Window {
    electron?: {
      isOnline?: () => Promise<{ online: boolean }>;
      writeLog?: (data: { fileName: string; line: string }) => Promise<void>;
      [key: string]: any;
    };
    __ELECTRON__?: boolean;
  }
}

let lastKnownOnline = typeof navigator !== "undefined" ? navigator.onLine : true;

export async function isOnline(): Promise<boolean> {
  try {
    if (window.electron?.isOnline) {
      const res = await window.electron.isOnline();
      return !!res?.online;
    }
  } catch {}
  return typeof navigator !== "undefined" ? navigator.onLine : true;
}

export function isOnlineSync(): boolean {
  return lastKnownOnline;
}

type NetListener = (online: boolean) => void;
const netListeners = new Set<NetListener>();

export function onNetworkChange(fn: NetListener) {
  netListeners.add(fn);
  return () => netListeners.delete(fn);
}

function emitNetworkChange(online: boolean) {
  lastKnownOnline = online;
  netListeners.forEach((fn) => fn(online));
}

if (typeof window !== "undefined") {
  window.addEventListener("online", async () => {
    const really = await isOnline();
    emitNetworkChange(really);
    if (really) {
      cLog.info("sync", "Internet aa gayi — sync + data download shuru");
      void runSync().catch(error => cLog.warn("sync", "Sync failed", error));
      void downloadAllDataToCache().catch(error => cLog.warn("sync", "Refresh delayed", error));
    }
  });
  window.addEventListener("offline", () => {
    cLog.warn("sync", "Internet chali gayi — offline mode");
    emitNetworkChange(false);
  });
}

// ─────────────────────────────────────────────────────────────────────────
// ✅ NAYA: Saara online data PC mein download karo
// Ye function internet aane pe aur app start pe chalega
// Patients, billing, appointments — sab kuch IndexedDB mein save ho jayega
// ─────────────────────────────────────────────────────────────────────────

let downloadPromise: Promise<void> | null = null;
let nextFullRefreshAt = 0;
const FULL_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const FAILED_REFRESH_RETRY_MS = 60 * 1000;

export function downloadAllDataToCache(): Promise<void> {
  if (downloadPromise) return downloadPromise;
  const shared = Promise.resolve().then(async () => {
    if (!(await isOnline())) return;
    if (!(await ensureCloudSession())) return;
    // ensureCloudSession accepts the verified local owner API mode too.
    await warmInvoiceNumbers().catch(error=>cLog.warn("invoice",error.message));
    await warmRegistrationNumbers().catch(error => cLog.warn("registration", error.message));
    let refreshFailures = 0;
    for (const table of OPERATIONAL_TABLES) {
      try {
        const select = ["billing", "appointments", "prescriptions", "physiotherapy_sessions", "xray_reports", "fracture_cases", "insurance_claims", "beds"].includes(table) ? "*, patients(*)" : "*";
        const rows = await fetchCompleteTable(table, select);
        if (usesApiSync() && rows.length === 0 && (await cacheGetAll(table)).length > 0) {
          cLog.warn("sync", `${table}: API returned no visible rows; local cache preserved`);
          continue;
        }
        await cacheReplaceTable(table, rows);
      } catch (error:any) { refreshFailures++; if(!error.cachedSchemaFailure)cLog.warn("sync", `${table}: complete refresh failed; existing cache preserved`, error); }
    }
    nextFullRefreshAt = Date.now() + (refreshFailures ? FAILED_REFRESH_RETRY_MS : FULL_REFRESH_INTERVAL_MS);
    void queryClient.invalidateQueries();
  }).finally(() => {
    if (downloadPromise === shared) downloadPromise = null;
  });
  downloadPromise = shared;
  return shared;
}

// ─── Sync engine ───

type SyncListener = (status: { syncing: boolean; pending: number; lastError?: string }) => void;
const syncListeners = new Set<SyncListener>();
let syncing = false;

export function onSyncStatus(fn: SyncListener) {
  syncListeners.add(fn);
  return () => syncListeners.delete(fn);
}

function emitSyncStatus(pending: number, lastError?: string) {
  syncListeners.forEach((fn) => fn({ syncing, pending, lastError }));
}

// 🚨 FIX: MAX_RETRIES ab offlineDb.ts se aata hai (MAX_SYNC_RETRIES) taaki
// "pending" count aur "sync stop karo" ki limit hamesha SAME number use
// karein — pehle dono jagah alag-alag hardcoded the, mismatch ka risk tha.
const MAX_RETRIES = MAX_SYNC_RETRIES;

// SMS jiska delivery outcome pata nahi (timeout/5xx) "parked" hota hai: gateway dobara call
// nahi hota, ERROR log/retry-loop nahi chalta, aur ye cloud-sync pending count ko nahi rokta.
// Staff SMS Logs page se gateway check karke "Dobara bhejein" ya "Hataein" chunta hai.
const isParkedSms = (m: QueuedMutation) => m.op === "sms" && m.payload?.deliveryState === "unconfirmed";
const pendingCount = async () => (await queueGetAll()).filter(m => !isParkedSms(m)).length;

// 🚨 FIX: pehle sirf row ki apni "id" se "local_" prefix hataya jaata tha.
// Lekin agar offline mein naya patient banao aur turant uski billing bhi
// banao, to billing.patient_id = "local_<uuid>" hi rehta tha — Supabase
// isse "invalid input syntax for type uuid" bolke reject kar deta tha
// (dekha gaya: diagnostic report mein "table: billing" wali error).
// Fix: kisi bhi "*_id" field mein agar "local_" prefix mile, use bhi hatao —
// kyunki wahi UUID hi (prefix hata ke) parent record ka final Supabase id
// banega (upsert-based insert ki wajah se id badalta nahi hai).
function stripLocalPrefixes(payload: Record<string, any>) {
  const out = { ...payload };
  for (const key of Object.keys(out)) {
    if (key.endsWith("_id") && typeof out[key] === "string" && out[key].startsWith("local_")) {
      out[key] = out[key].slice("local_".length);
    }
  }
  return out;
}

// 🚨 FIX: kabhi kabhi UI convenience ke liye payload mein ek "relation"
// object bhi attach kar diya jaata hai (jaise billing.patients = {name,
// mobile}) — taaki local cache mein patient ka naam turant dikhe. Lekin
// Supabase ke asli table mein aisa koi column nahi hota (billing mein sirf
// patient_id hai, "patients" nahi) — isliye sync fail ho jaata tha:
// "Could not find the 'patients' column of 'billing' in the schema cache".
// Ye function aise embedded objects ko sync se pehle hata deta hai — sirf
// genuinely allowed JSONB columns (jaise record_data) ko chhodta hai.
const ALLOWED_OBJECT_FIELDS = new Set(["record_data", "workflow_data"]);
function stripEmbeddedRelations(payload: Record<string, any>) {
  const out = { ...payload };
  for (const key of Object.keys(out)) {
    const val = out[key];
    if (val && typeof val === "object" && !Array.isArray(val) && !ALLOWED_OBJECT_FIELDS.has(key)) {
      delete out[key];
    }
  }
  return out;
}

const stable=(x:any):string=>JSON.stringify(x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,JSON.parse(stable(x[k]??null))])):Array.isArray(x)?x.map(v=>JSON.parse(stable(v))):x);
function touches(q:any,table:string,id:string){const norm=(v:any)=>String(v||'').replace(/^local_/,'');return q.op==='clinic_finance'?q.payload.items.some((i:any)=>i.mutation.table===table&&norm(i.mutation.rowId||i.mutation.tempId)===norm(id)):q.table===table&&[q.rowId,q.tempId,q.payload?.id].some(v=>v&&norm(v)===norm(id));}
async function applyMutation(m: QueuedMutation): Promise<void> {
  const table = m.table as any;
  const latestQueue = await queueGetAll();
  const parents = (m.op === "sms" ? [] : Object.entries(m.payload || {})).filter(([key, value]) =>
    (key.endsWith("_id") || key === "caseId" || key === "patientId") && typeof value === "string" && value.startsWith("local_"));
  if (parents.some(([, value]) => latestQueue.some(q => q.op === "insert" && q.tempId === value && q.id !== m.id)))
    throw new Error("PENDING_PARENT_INSERT");
  if (m.rowId?.startsWith("local_")) {
    if (latestQueue.some(q => q.table === table && q.op === "insert" && q.tempId === m.rowId)) throw new Error("PENDING_PARENT_INSERT");
    m = { ...m, rowId: m.rowId.slice(6) };
  }


  if(m.op==='clinic_finance') {
    const items=m.payload.items.map((item:any)=>({...item,mutation:{...item.mutation,rowId:item.mutation.rowId?.replace(/^local_/,''),tempId:item.mutation.tempId?.replace(/^local_/,''),expectedBill:item.mutation.expectedBill ? stripLocalPrefixes(item.mutation.expectedBill) : undefined,expectedPatient:item.mutation.expectedPatient?.replace(/^local_/,''),payload:stripEmbeddedRelations(stripLocalPrefixes(item.mutation.payload))},row:undefined}));
    // A bundle waits for preceding ordinary inserts/updates of any of its records.
    if(latestQueue.some(q=>q.id!==m.id && Number(q.id)<Number(m.id) && items.some((i:any)=>i.mutation.table===q.table && [q.rowId,q.tempId].some(id=>id&&id.replace(/^local_/,'')===(i.mutation.rowId||i.mutation.tempId)))))throw Error('PENDING_PARENT_INSERT');
    const {data,error}=await supabase.rpc('save_clinic_finance' as any,{p_request:m.payload.requestId,p_items:items} as any);
    if(error)throw error;if(data!==true)throw Error('Finance transaction not acknowledged');
    for(const item of m.payload.items){
      const id=item.mutation.rowId||item.mutation.tempId;
      const later=(await queueGetAll()).some(q=>Number(q.id)>Number(m.id) && touches(q,item.mutation.table,id));
      const ack=(window as any).electron?.offline?.ackFinance;
      if(ack){await ack({table:item.mutation.table,id,queueId:m.id});continue;}
      if(!later){const row=await cacheGetRow(item.mutation.table,id);if(row)await cacheUpsertRow(item.mutation.table,{...row,_pendingSync:false});await metaSet("cloud:verified:"+item.mutation.table+":"+String(id).replace(/^local_/,""),new Date().toISOString());}
    }
    return;
  }
  if (m.table === "audit_logs" && m.op === "insert") {
    const { data, error } = await supabase.rpc("append_audit_event" as any, {
      p_id: (m.tempId || m.payload.id).replace(/^local_/, ""), p_event: stripLocalPrefixes(m.payload),
    } as any);
    if (error) throw error;
    if (data !== true) throw new Error("Audit event not acknowledged");
    return;
  }
  if (m.op === "insert") {
    let payload = table === "billing" ? normalizeBill(m.payload) : { ...m.payload };
    // ✅ tempId ab "local_<real-uuid>" hai — prefix hata ke wahi UUID
    // Supabase pe bhi id ke roop mein use karo (naya generate mat karo).
    if (m.tempId) {
      const realId = m.tempId.startsWith("local_") ? m.tempId.slice("local_".length) : m.tempId;
      payload.id = realId;
    }
    payload = stripLocalPrefixes(payload);
    payload = stripEmbeddedRelations(payload);
    if (table === "sms_logs") {
      payload = await smsCloudRow(payload);
      if (payload.status !== m.payload.status && m.id !== undefined)
        await queueUpdate(m.id, { payload: { ...m.payload, status: payload.status } });
    }
    // ✅ FIX: Local-only fields Supabase ko mat bhejo — schema mein nahi hain
    delete payload._pendingSync;
    delete payload._localOnly;
    // Old databases can keep syncing patient/bill records before registration SQL is installed.
    // Omitting a missing number also lets the upgraded database trigger assign it centrally.
    if(table==="billing" && payload.invoice_number==null) delete payload.invoice_number;
    if (table === "patients" && payload.registration_number == null) delete payload.registration_number;
    // ✅ upsert use karo (insert nahi) — agar retry ho (network drop mid-sync
    // ke baad), to same id pe dobara likhega, duplicate row nahi banega.
    const { data, error } = table === "cash_book_days"
      ? await supabase.rpc("save_cash_day" as any, { p_id: payload.id, p_event: payload } as any)
      : await (async () => {
          const inserted = await supabase.from(table).upsert(payload, { onConflict: 'id', ignoreDuplicates: true }).select().maybeSingle();
          if (inserted.error || inserted.data) return inserted;
          return supabase.from(table).select('*').eq('id', payload.id).single();
        })();
    if (error) { console.error(`Insert failed — table: ${table}`); throw error; }
    if (table === "patients" && m.payload?.registration_number && (data as any)?.registration_number && m.payload.registration_number !== (data as any).registration_number)
      throw new Error("इस मरीज का local और cloud Registration Number अलग है। रिकॉर्ड सुरक्षित है; numbering की जाँच जरूरी है।");
    if (m.tempId && data) {
      const remaining = (await queueGetAll()).filter(q => q.id !== m.id && q.table === table && (q.rowId === m.tempId || q.rowId === (data as any).id));
      const local = (await cacheGetAll(table)).find(r => r.id === m.tempId);
      if (remaining.some(q => q.op === "delete")) { await cacheDeleteRow(table, m.tempId); await cacheDeleteRow(table, (data as any).id); }
      else {
        const merged = remaining.length && local ? { ...(data as any), ...local, id: (data as any).id, _pendingSync: true } : data;
        if (table === "patients" && (data as any).registration_number) (merged as any).registration_number = (data as any).registration_number;
        await cacheReplaceRowKey(table, m.tempId, merged, "id");
      }
      // ✅ Isi row par pehle se pending koi update/delete mutation ho to
      // uska rowId bhi purane temp id se naye asli id par shift kar do —
      // warna wo mutation hamesha "PENDING_PARENT_INSERT" bol ke atka rahega.
      await queueRemapRowId(table, m.tempId, (data as any).id);
    }
    await metaSet("cloud:verified:"+table+":"+String((data as any)?.id||m.tempId).replace(/^local_/,""),new Date().toISOString());
    console.info(`Insert sync OK — table: ${table}`);
    return;
  }

  if (m.op === "update") {
    if (!m.rowId) throw new Error("update mutation missing rowId");
    if (m.rowId.startsWith("local_")) throw new Error("PENDING_PARENT_INSERT");
    const cachedBill = table === "billing" ? (await cacheGetAll(table)).find(r => r.id === m.rowId) : null;
    let updatePayload = stripLocalPrefixes(table === "billing" ? normalizeBill(m.payload, cachedBill || {}) : { ...m.payload });
    updatePayload = stripEmbeddedRelations(updatePayload);
    if (table === "sms_logs") {
      updatePayload = await smsCloudRow({ ...updatePayload, id: m.rowId });
      if (updatePayload.status !== m.payload.status && m.id !== undefined)
        await queueUpdate(m.id, { payload: { ...m.payload, status: updatePayload.status } });
    }
    const expectedPaid=m.payload?._syncExpectedPaid,expectedWorkflow=m.payload?._syncExpectedWorkflow,expectedBill=m.payload?._syncExpectedBill;
    delete updatePayload._syncExpectedBill;
    delete updatePayload._syncExpectedPaid;delete updatePayload._syncExpectedWorkflow;
    delete updatePayload.id; // The mutation rowId owns identity; stale local IDs must not update the PK.
    delete updatePayload._pendingSync;
    delete updatePayload._localOnly;
    let request=supabase.from(table).update(updatePayload).eq("id", m.rowId);
    if(expectedPaid!==undefined)request=request.eq('amount_paid',expectedPaid);
    if(expectedBill)for(const [k,v]of Object.entries(stripLocalPrefixes(expectedBill))) request=v==null?request.is(k,null):request.eq(k,typeof v==='object'?JSON.stringify(v):v);
    if(expectedWorkflow!==undefined)request=request.eq('workflow_data',JSON.stringify(expectedWorkflow));
    let {data:serverRow,error}=await request.select().single();
    if(error && (expectedPaid!==undefined||expectedWorkflow!==undefined||expectedBill!==undefined)){
      const current=await supabase.from(table).select('*').eq('id',m.rowId).single();
      if(!current.error && Object.keys(updatePayload).filter(k=>k!=='updated_at').every(k=>stable((current.data as any)?.[k])===stable(updatePayload[k]))){serverRow=current.data;error=null;}
      else throw Error('SYNC-CONFLICT: Cloud पर हिसाब बदल गया। PC की entry सुरक्षित है; मिलान करके निर्णय लें।');
    }
    if(error)throw error;
    // 🚨 FIX: Update sync ho jaane ke baad local cache row abhi bhi
    // "_pendingSync: true" flagged reh jaata tha — isse wo row hamesha ke
    // liye background server-refresh se "protected" (excluded) reh jaata,
    // aur kabhi bhi fresh nahi hota. Ab sync confirm hote hi flag hata dete
    // hain, taaki row wapas normal (non-pending) ban jaaye.
    const cachedRow = (await cacheGetAll(table)).find((r: any) => r.id === m.rowId);
    const later = (await queueGetAll()).some(q => q.id !== m.id && touches(q,table,m.rowId!));
    if (!later && cachedRow && cachedRow._pendingSync) {
      const cleaned = { ...cachedRow, ...(serverRow as any) };
      delete cleaned._pendingSync;
      await cacheUpsertRow(table, cleaned, "id");
    }
    await metaSet("cloud:verified:"+table+":"+m.rowId,new Date().toISOString());
    console.info(`Update sync OK — table: ${table}`);
    return;
  }

  if (m.op === "delete") {
    if (!m.rowId) throw new Error("delete mutation missing rowId");

    const { data, error } = await supabase.rpc("delete_record_authorized" as any, {
      p_table: table,
      p_id: m.rowId,
      p_expected_updated_at: m.payload?.expectedUpdatedAt ?? null,
      p_expected_row: m.payload?.expectedRow ?? null,
    } as any);
    if (error) throw error;
    if (data !== true) throw new Error("Delete was not acknowledged by the server");
    return;
  }

  if (m.op === "sms") {
    const { mobile, message, patientName, smsType } = m.payload;

    const bill=m.payload.billing_id?await cacheGetRow('billing',m.payload.billing_id):null;
    const person=bill?await cacheGetRow('patients',bill.patient_id):null;
    if(person?.workflow_data?.sms===false){
      const id=m.payload.messageId||crypto.randomUUID();const row={id,patient_name:patientName||'',mobile,message,status:'failed',sms_type:smsType||'bill_saved',sent_at:m.createdAt};
      await commitMutation({table:'sms_logs',op:'insert',tempId:id,payload:row},row);cLog.info('sync','SMS cancelled by patient preference');return;
    }
    const staleDueReminder = bill && smsType === "due_reminder" && m.payload.expectedDue !== undefined
      && Math.round(billDue(bill) * 100) / 100 !== m.payload.expectedDue;
    const cancelledBill = (smsType === "bill_saved" || smsType === "due_reminder") && String(bill?.status).toLowerCase() === "cancelled";
    const differentMobile = String(person?.mobile || "").replace(/\D/g, "").slice(-10) !== String(mobile || "").replace(/\D/g, "").slice(-10);
    if (m.payload.billing_id && (!bill || !person || cancelledBill || staleDueReminder || differentMobile)) {
      const id=m.payload.messageId||crypto.randomUUID();
      const row={id,patient_name:patientName||'',mobile,message,status:'failed',sms_type:smsType||'bill_saved',sent_at:m.createdAt};
      await commitMutation({table:'sms_logs',op:'insert',tempId:id,payload:row},row);
      await metaSet('sms:cancelled:'+id,'मरीज, नंबर या बकाया बदला, या बिल रद्द हुआ। पुराना संदेश नहीं भेजा गया।');return;
    }
    // Invalid legacy entries must stay reviewable, never be acknowledged as sent.
    if (!isValidMobile(mobile)) throw new Error("Invalid SMS recipient; correct or cancel this queued message");

    cLog.info("sync", `SMS dispatch started — type: ${smsType}`);

    // Upgrade legacy queued messages in place; preserve their recipient/content.
    const messageId = m.payload.messageId || crypto.randomUUID();
    if (!m.payload.messageId) await queueUpdate(m.id!, { payload: { ...m.payload, messageId } });
    const electron = (window as any).electron;
    if (!electron?.sendSMS) throw new Error("Electron SMS handler unavailable");
    const result = await electron.sendSMS({ requestId: messageId, mobile, message });
    if (!result?.ok) {
      if (result?.uncertain) {
        await queueUpdate(m.id!, { payload: { ...m.payload, messageId, deliveryState: "unconfirmed" }, lastError: "" });
        throw new Error("SMS_UNCONFIRMED");
      }
      throw new Error(result?.error || "SMS gateway fail");
    }
    // Gateway acceptance is journaled by main before returning. Log persistence/retries never resend it.
    const row = { id: messageId, patient_name: patientName, mobile, message,
      status: "sent", sms_type: smsType, sent_at: result.acceptedAt || new Date().toISOString() };
    await commitMutation({ table: "sms_logs", op: "insert", tempId: messageId, payload: row }, row);
    return;
  }

  if (m.op === "stock_adjust") {
    const payload = stripLocalPrefixes(m.payload);
    const id = (m.tempId || payload.id).replace(/^local_/, "");
    const { data, error } = await supabase.rpc("adjust_stock_atomic" as any, {
      p_id: id, p_medicine: payload.medicine_id, p_qty: payload.change_qty,
      p_reason: payload.reason, p_note: payload.note, p_actor: payload.created_by,
    } as any);
    if (error) throw error;
    await cacheReplaceRowKey("stock_movements", m.tempId!, { ...payload, id, _pendingSync: false });
    const other = (await queueGetAll()).some(q => q.id !== m.id && q.op === "stock_adjust" && q.payload?.medicine_id === m.payload.medicine_id);
    if (!other && data) await cacheUpsertRow("medicines", data, "id");
    return;
  }
  if (m.op === "xray_upload") {
    const { fileName, fileBase64, mimeType } = m.payload;
    const caseId = (m.payload.caseId || "reports").replace(/^local_/, "");
    const patientId = m.payload.patientId.replace(/^local_/, "");
    let uploadId = m.payload.uploadId;
    if (!uploadId) { uploadId = crypto.randomUUID(); await queueUpdate(m.id!, { payload: { ...m.payload, uploadId } }); }
    const bytes = Uint8Array.from(atob(fileBase64), c => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: mimeType || "image/jpeg" });
    const ext = (fileName || "jpg").split(".").pop().replace(/[^a-zA-Z0-9]/g, "") || "jpg";
    const path = `${patientId}/${caseId}/${uploadId}.${ext}`;
    const { error: upErr } = await supabase.storage.from("xray-files").upload(path, blob, { upsert: true });
    if (upErr) throw upErr;
    const { data: signed, error: signErr } = await supabase.storage.from("xray-files").createSignedUrl(path, 60 * 60 * 24 * 365);
    if (signErr) throw signErr;
    const row = { id: uploadId, ...(m.table === 'fracture_xrays' ? { fracture_case_id: caseId, ...(m.payload.imageDate ? { image_date: m.payload.imageDate } : {}) } : { report_type: m.payload.reportType || 'X-Ray' }), patient_id: patientId, file_url: signed!.signedUrl, ...(m.payload.created_at ? { created_at: m.payload.created_at } : {}) };
    const { error } = await supabase.from(m.table as any).upsert(row as any, { onConflict: "id" });
    if (error) throw error;
    const existing = (await cacheGetAll(m.table)).find(r => r.id === uploadId);
    await cacheUpsertRow(m.table, { ...row, ...(existing?._localFileUrl ? { _localFileUrl: existing._localFileUrl } : {}) });
    return;
  }
}

export async function runSync(options:{retrySchema?:boolean}={}): Promise<{ synced: number; pending: number }> {
  if ((window as any).electron?.checkAuth && !(await (window as any).electron.checkAuth()).valid) return { synced: 0, pending: 0 };
  if (syncing) return { synced: 0, pending: await pendingCount() };

  const online = typeof navigator !== "undefined" ? navigator.onLine : true;
  if (!online) return { synced: 0, pending: await pendingCount() };

  syncing = true;
  let synced = 0;
  let lastError: string | undefined;

  try {
    if(options.retrySchema)resetCloudSchemaBackoff();
    emitSyncStatus(await pendingCount());
    const drain = async (sms: boolean) => {
    const blocked = new Set<string>();
    let queue = await queueGetAll();
    queue = queue.sort((a, b) => (a.id || 0) - (b.id || 0));

    if (queue.length > 0) console.info(`Sync shuru — ${queue.length} items pending`);

    for (const snapshotItem of queue) {
      const m = (await queueGetAll()).find(q => q.id === snapshotItem.id);
      if (!m || (m.op === "sms") !== sms) continue;
      if (m.op === "xray_upload") continue; // Preserve existing local files; cloud media transfer disabled.
      if (isParkedSms(m)) continue; // manual check pending — never auto-resend, never an error
      const key = `${m.table}::${(m.rowId || m.tempId || String(m.id)).replace(/^local_/, "")}`;
      const keys=m.op==='clinic_finance'?m.payload.items.map((i:any)=>i.mutation.table+'::'+String(i.mutation.rowId||i.mutation.tempId).replace(/^local_/,'')):[key];
      if (keys.some((k:string)=>blocked.has(k))) continue;
      // Never abandon durable work after a fixed number of failed requests.
      // Backoff is persisted, so restarting the app doesn't hammer the server.
      const schemaBlocked=/schema cache|could not find the function|relation .*does not exist|violates check constraint/i.test(m.lastError||"");
      const repairableSms = m.table === "sms_logs" && ["insert", "update"].includes(m.op) && SMS_REVIEW_STATUSES.includes(m.payload?.status);
      const retryDelay = schemaBlocked?30*60*1000:Math.min(30000 * 2 ** Math.min(Math.max((m.retries || 0) - 1, 0), 4), 300000);
      if (!repairableSms && !(options.retrySchema&&schemaBlocked) && m.lastAttemptAt && Date.now() - m.lastAttemptAt < retryDelay) { keys.forEach((k:string)=>blocked.add(k)); continue; }

      try {
        await applyMutation(m);
        if (!sms) await metaSet("last-cloud-sync-at", new Date().toISOString());
        if (m.id !== undefined) await queueRemove(m.id);
        synced++;
      } catch (err: any) {
        keys.forEach((k:string)=>blocked.add(k));
        const msg = err?.message || String(err);
        if (msg === "PENDING_PARENT_INSERT") continue;
        if (msg === "SMS_UNCONFIRMED") {
          cLog.warn("sync", "SMS delivery unconfirmed — SMS Logs me manual check ke liye park kiya (auto-resend nahi)");
          continue;
        }
        cLog.error("sync", "Mutation fail — op: " + m.op + ", table: " + m.table + ", msg: " + msg);
        if (m.id !== undefined) {
          const retries = (m.retries || 0) + 1;
          await queueUpdate(m.id, { retries, lastError: msg, lastAttemptAt: Date.now() });

        }
        lastError = msg;
      }
    }

    };
    const outcomes = await Promise.allSettled([
      drain(true),
      (async () => {
        if (!(await ensureCloudSession())) { lastError = "Settings → Cloud Sync में cloud connection जोड़ें; pending data PC पर सुरक्षित है"; return; }
        await drain(false);
      })(),
    ]);

    const failed = outcomes.find(o => o.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;

    if (synced > 0) {
      console.info(`✅ Sync complete — ${synced} items upload ho gaye`);
      // ✅ Sync ke baad fresh data download karo
      void downloadAllDataToCache().catch(error => cLog.warn("sync", "Refresh delayed", error));
    }
  } finally {
    syncing = false;
    const pending = await pendingCount();
    emitSyncStatus(pending, lastError);
  }

  return { synced, pending: await pendingCount() };
}

let autoSyncStarted = false;

export function startAutoSync() {
  if (autoSyncStarted) return;
  autoSyncStarted = true;
  cLog.info("sync", "Auto-sync engine start");

  const background = async () => {
    try {
      if ((window as any).electron?.checkAuth && !(await (window as any).electron.checkAuth()).valid) return;
      const online = await isOnline();
      if (online !== lastKnownOnline) emitNetworkChange(online);
      if (online) {
        await runSync();
        if (!nextFullRefreshAt || Date.now() >= nextFullRefreshAt)
          void downloadAllDataToCache().catch(error => cLog.warn("sync", "Refresh delayed", error));
      }
    } catch (error) { cLog.warn("sync", "Background cycle delayed; local data retained", error); }
  };
  setTimeout(() => { void background(); void backupCacheToDisk(); }, 3000);
  setInterval(background, 30000);
  setInterval(() => { void backupCacheToDisk(); }, 3 * 60 * 1000);
  if (typeof window !== "undefined") window.addEventListener("beforeunload", () => { void backupCacheToDisk(); });
}
