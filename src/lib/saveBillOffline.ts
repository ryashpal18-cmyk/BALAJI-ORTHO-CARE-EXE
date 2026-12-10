import { cacheGetAll, cacheGetRow, commitBatch, tempId } from './offlineDb';
import { normalizeBill, withPaymentHistory } from './paymentLedger';
import { normalizeIndianMobile } from './mobile';
import { isValidMobile } from './utils';
import { invoiceNumber } from './invoiceNumber';
import { runSync } from './offlineSync';
import { buildBillSmsMessage, hasPlasterRemovalProduct } from './billSmsMessage';
import { businessDate } from './businessDate';
import { isPlasterActive } from './plasterActive';
import { normId } from './doctors';

// The bill, its SMS and any plaster removals commit together on this PC.
export async function saveBillOffline(input: any) {
  const patient = await cacheGetRow('patients', input.patient_id);
  if (!patient) throw new Error('Patient PC par nahi mila. Patient list dobara kholein.');
  const id = input.id || tempId();
  const created_at = input.created_at || new Date().toISOString();
  const branch_id = input.branch_id || patient.branch_id || localStorage.getItem('bocc_selected_branch') ||
    (await cacheGetAll('branches')).filter(b => b.is_active).find((_, i, rows) => rows.length === 1)?.id;
  if (!branch_id) throw new Error('Select a branch before saving this bill');
  const { service_items, ...billInput } = input;
  const bill = withPaymentHistory({ id, amount_paid: 0 }, {
    ...normalizeBill(billInput), id, created_at, branch_id, patient_id: patient.id,
    workflow_data:{...input.workflow_data,...(service_items ? { service_items } : {}),patient_snapshot:{name:patient.name,mobile:patient.mobile,age:patient.age,gender:patient.gender,address:patient.address,registration_number:patient.registration_number}},
    patients: { name: patient.name || '', mobile: patient.mobile || '', address: patient.address || '' }, _pendingSync: true,
  }, crypto.randomUUID(), created_at);
  const items: any[] = [{ mutation: { table: 'billing', op: 'insert', tempId: id, payload: bill }, row: bill }];
  let removedPlasters = 0;
  let plasterCheckUnavailable = false;
  if (bill.status !== 'Cancelled' && hasPlasterRemovalProduct(bill.service)) {
    const date = businessDate(created_at);
    const cases = await cacheGetAll('fracture_cases').catch((error: Error) => {
      if (!/Access denied for fracture_cases/i.test(error.message)) throw error;
      plasterCheckUnavailable = true;
      return [];
    });
    for (const item of cases) {
      if (normId(item.patient_id) !== normId(patient.id) || !isPlasterActive(item, date)) continue;
      const changes = {
        plaster_status: 'Removed',
        updated_at: created_at,
        workflow_data: { ...item.workflow_data, removed_on: date },
      };
      items.push({
        mutation: {
          table: 'fracture_cases', op: 'update', rowId: item.id, payload: changes,
          expectedBill: { patient_id: item.patient_id, plaster_status: 'Active', plaster_date: item.plaster_date ?? null },
          ...(item.workflow_data ? { expectedWorkflow: item.workflow_data } : {}),
        },
        row: changes,
      });
      removedPlasters++;
    }
  }
  const smsQueued = patient.workflow_data?.sms !== false && isValidMobile(patient.mobile || '');
  if (smsQueued) {
    const messageId = crypto.randomUUID();
    const mobile = normalizeIndianMobile(patient.mobile);
    const net = Math.max(Number(bill.amount) - Number(bill.discount || 0), 0);
    const due = Math.max(net - Number(bill.amount_paid || 0), 0);
    const message = buildBillSmsMessage({ patientName: patient.name, invoice: invoiceNumber(id), date: new Date(created_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }), service: bill.service, total: Number(bill.amount), discount: Number(bill.discount || 0), paid: Number(bill.amount_paid || 0), due });
    const row = { id: messageId, patient_name: patient.name, mobile, message, status: 'pending', sms_type: 'bill_saved', sent_at: created_at, _pendingSync: true };
    items.push({ mutation: { table: 'sms_logs', op: 'sms', payload: { messageId, mobile, message, patientName: patient.name, smsType: 'bill_saved', billing_id: id } }, row });
  }
  const saved = await commitBatch(items);
  void runSync().catch(() => {});
  return { ...saved[0], smsQueued, removedPlasters, plasterCheckUnavailable };
}
