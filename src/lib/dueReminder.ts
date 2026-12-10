import { billDue, netBillAmount } from "./billAmounts";
import { normalizeIndianMobile } from "./mobile";
import { cacheGetRow, commitBatch, queueGetAll, tempId } from "./offlineDb";
import { runSync } from "./offlineSync";
import { canonicalId } from "./reportMetrics";
import { isValidMobile } from "./utils";

export function getDueMessage(patientName: string, total: number, paid: number, due: number) {
  return `नमस्ते ${patientName} जी 🙏\n\nBalaji Ortho Care Center की ओर से सूचना।\n\n💰 कुल राशि: ₹${total}\n✅ जमा: ₹${paid}\n❗ बकाया राशि: ₹${due}\n\nकृपया ₹${due} जल्द जमा करवाएं।\n\n📞 +91 8005707783\nधन्यवाद 🙏`;
}

export async function queueDueReminder(billId: string) {
  const bill = await cacheGetRow("billing", billId);
  if (!bill || billDue(bill) <= 0) throw new Error("इस बिल पर बकाया नहीं है।");
  const patient = await cacheGetRow("patients", bill.patient_id);
  if (!patient || !isValidMobile(patient.mobile || "")) throw new Error("मरीज का सही मोबाइल नंबर दर्ज करें।");
  if (patient.workflow_data?.sms === false) throw new Error("इस मरीज के लिए SMS बंद है।");

  const mobile = normalizeIndianMobile(patient.mobile);
  const due = Math.round(billDue(bill) * 100) / 100;
  const message = getDueMessage(patient.name || "मरीज", netBillAmount(bill), Number(bill.amount_paid || 0), due);
  const hasPending = async () => (await queueGetAll()).some(item => item.op === "sms"
    && item.payload?.smsType === "due_reminder"
    && canonicalId(item.payload.billing_id) === canonicalId(bill.id)
    && item.payload.mobile === mobile && item.payload.message === message);
  if (await hasPending()) return "already-queued";

  const now = new Date().toISOString();
  const messageId = crypto.randomUUID();
  const changes = { workflow_data: { ...bill.workflow_data, last_reminder: now } };
  const expectedBill = Object.fromEntries(["amount", "discount", "amount_paid", "status", "patient_id"].map(key => [key, bill[key] ?? null]));
  const sms = { id: messageId, patient_name: patient.name, mobile, message, status: "pending", sms_type: "due_reminder", sent_at: now };
  const audit = {
    id: tempId(), created_at: now, actor_name: localStorage.getItem("userName") || "Admin",
    actor_role: localStorage.getItem("bocc_user_role") || "admin", module: "billing",
    action: "update", record_id: bill.id, description: "Due SMS queued",
  };
  try {
    await commitBatch([
      { mutation: { table: "billing", op: "update", rowId: bill.id, payload: changes, expectedBill, expectedWorkflow: bill.workflow_data || {} }, row: changes },
      { mutation: { table: "sms_logs", op: "sms", payload: { messageId, mobile, message, patientName: patient.name, smsType: "due_reminder", billing_id: bill.id, expectedDue: due } }, row: sms },
      { mutation: { table: "audit_logs", op: "insert", tempId: audit.id, payload: audit }, row: audit },
    ]);
  } catch (error) {
    if (await hasPending()) return "already-queued";
    throw error;
  }
  void runSync().catch(() => {});
  return "queued";
}
