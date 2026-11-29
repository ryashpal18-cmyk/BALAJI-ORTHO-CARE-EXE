import { businessDate } from "./businessDate";
import { paymentHistory } from "./paymentLedger";

export type DuePeriod = "month" | "six-months" | "custom" | "all";

export function duePeriodStart(today: string, period: "month" | "six-months") {
  const months = period === "month" ? 1 : 6;
  const [year, month, day] = today.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month - months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 - months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

export function dueCollectionHistory(bills: any[]) {
  return bills.flatMap(bill => {
    const receipts = paymentHistory(bill);
    const collections = new Set(receipts.filter(receipt =>
      !receipt.legacy && Number(receipt.amount) > 0 && receipt.payment_mode !== "Account Credit" &&
      !receipt.id.startsWith("reclass:") && (receipt.source === "due_collection" ||
        Date.parse(receipt.paid_at) > Date.parse(bill.created_at)),
    ).map(receipt => receipt.id));
    const adjustments = new Map<string, number>();
    for (const receipt of receipts) {
      if (receipt.corrects_receipt_id) {
        const earlier = adjustments.get(receipt.corrects_receipt_id) ?? 0;
        adjustments.set(receipt.corrects_receipt_id, earlier + Math.round(Number(receipt.amount) * 100));
      }
    }

    return receipts.filter(receipt => collections.has(receipt.id) ||
      (receipt.corrects_receipt_id && collections.has(receipt.corrects_receipt_id)),
    ).map(receipt => ({
      bill,
      receipt,
      date: businessDate(receipt.paid_at),
      amount: Number(receipt.amount),
      remaining: (Math.round(Number(receipt.amount) * 100) + (adjustments.get(receipt.id) ?? 0)) / 100,
    })).filter(row => row.date);
  }).sort((a, b) => Date.parse(b.receipt.paid_at) - Date.parse(a.receipt.paid_at));
}

export function clearedDueBills(bills: any[]) {
  return bills.flatMap(bill => {
    const total = Math.round(Number(bill.amount || 0) * 100) - Math.round(Number(bill.discount || 0) * 100);
    const paid = Math.round(Number(bill.amount_paid || 0) * 100);
    if (total <= 0 || paid < total || String(bill.status).toLowerCase() === "cancelled") return [];

    const receipts = paymentHistory(bill).filter(receipt => !receipt.id.startsWith("reclass:"));
    const adjustments = new Map<string, number>();
    for (const receipt of receipts) {
      if (receipt.corrects_receipt_id) {
        const amount = Math.round(Number(receipt.amount) * 100);
        adjustments.set(receipt.corrects_receipt_id, (adjustments.get(receipt.corrects_receipt_id) ?? 0) + amount);
      }
    }

    // Undo erroneous amounts at the original receipt when finding the real clearance date.
    // Ordinary refunds still affect the balance on the day they were recorded.
    let balance = 0;
    let closingReceipt: typeof receipts[number] | undefined;
    for (const receipt of receipts) {
      if (receipt.corrects_receipt_id) continue;
      const effective = Math.round(Number(receipt.amount) * 100) + (adjustments.get(receipt.id) ?? 0);
      const previous = balance;
      balance += effective;
      if (balance < total) closingReceipt = undefined;
      if (previous < total && balance >= total) closingReceipt = receipt;
    }
    if (!closingReceipt || closingReceipt.legacy ||
      (closingReceipt.source !== "due_collection" &&
        !(Date.parse(closingReceipt.paid_at) > Date.parse(bill.created_at)))) return [];

    const date = businessDate(closingReceipt.paid_at);
    if (!date) return [];
    const payment = closingReceipt;
    const group = payment.group_id
      ? receipts.filter(receipt => receipt.group_id === payment.group_id && Number(receipt.amount) > 0)
      : [payment];
    const amount = group.reduce((sum, receipt) =>
      sum + Math.round(Number(receipt.amount) * 100) + (adjustments.get(receipt.id) ?? 0), 0);
    return [{ bill, date, clearedAt: payment.paid_at, amount: amount / 100, paid: paid / 100 }];
  }).sort((a, b) => Date.parse(b.clearedAt) - Date.parse(a.clearedAt));
}
