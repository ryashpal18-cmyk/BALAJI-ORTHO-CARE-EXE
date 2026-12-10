import { billDue } from '@/lib/billAmounts';
import { cacheGetRow } from '@/lib/offlineDb';
import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { offlineUpdate } from "@/lib/offlineQuery";
import { paymentHistory } from "@/lib/paymentLedger";
import { printPaymentReceipt } from "./PaymentReceipts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";

export function CollectPayment({ bill, full = false, initiallyOpen = false, onClose }: { bill: any; full?: boolean; initiallyOpen?: boolean; onClose?: () => void }) {
  const due = Math.round(billDue(bill) * 100) / 100;
  const [open, setOpen] = useState(initiallyOpen);
  const [amount, setAmount] = useState(full ? String(due) : "");
  const [mode, setMode] = useState("Cash");
  const [cash,setCash]=useState("");
  const [payment, setPayment] = useState<{ bill: any; receiptIds: string[]; amount: number } | null>(null);
  const busy = useRef(false);
  const requestId=useRef(crypto.randomUUID());
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: async () => {
      if(mode==='Cash + UPI'){
        const finance=(window as any).electron?.finance;if(!finance)throw Error('नया Windows EXE चाहिए');
        const p=await finance.preview(bill.patient_id);const result=await finance.apply({requestId:requestId.current,patientId:bill.patient_id,billId:bill.id,action:'collect',amount:Number(amount),mode:'Cash',split:{cash:Number(cash)},fingerprint:p.fingerprint});
        return { bill: { ...await cacheGetRow('billing', bill.id), patients: bill.patients }, receiptIds: result.receipts.map((receipt: {id: string}) => receipt.id), amount: result.amount };
      }
      const receiptId = crypto.randomUUID();
      const saved = await offlineUpdate("billing", bill.id, { _collectAmount: Number(amount), _receiptId: receiptId,
        _expectedPaid: Number(bill.amount_paid || 0), _auditReason: "बकाया भुगतान प्राप्त", payment_mode: mode, updated_at: new Date().toISOString() });
      if (!paymentHistory(saved).some(r => r.id === receiptId)) throw new Error("भुगतान रसीद सेव नहीं हुई");
      return { bill: { ...saved, patients: saved.patients || bill.patients }, receiptIds: [receiptId], amount: Number(amount) };
    },
    onSuccess: value => { setPayment(value); setAmount(""); toast({ title: "भुगतान और रसीद डिवाइस पर सेव हैं" }); },
    onError: (error: Error) => toast({ title: error.message, variant: "destructive" }),
    onSettled: () => { busy.current = false; void qc.invalidateQueries(); },
  });
  const savedBill = payment?.bill;
  const newReceipts = payment ? paymentHistory(savedBill).filter(receipt => payment.receiptIds.includes(receipt.id)) : [];
  const balance = savedBill ? Math.round(billDue(savedBill) * 100) / 100 : due;
  return <>
    {!initiallyOpen && <Button type="button" size="sm" variant="outline" disabled={due <= 0} onClick={() => { requestId.current=crypto.randomUUID();setPayment(null); setAmount(full ? String(due) : ""); setMode("Cash"); setOpen(true); }}>{full ? "पूरा बकाया जमा" : "भुगतान जमा"}</Button>}
    <Dialog open={open} onOpenChange={value => { if (!save.isPending) { setOpen(value); if (!value) onClose?.(); } }}><DialogContent>
      <DialogHeader><DialogTitle>{bill.patients?.name || "मरीज"} — बकाया ₹{balance.toLocaleString("en-IN")}</DialogTitle></DialogHeader>
      {savedBill ? <div className="space-y-3">
        <p role="status">अभी जमा ₹{payment?.amount.toLocaleString("en-IN")} · अब बाकी ₹{balance.toLocaleString("en-IN")}</p>
        <div className="flex flex-wrap gap-2">
          {newReceipts.map(receipt => <Button key={receipt.id} variant="outline" onClick={() => printPaymentReceipt(savedBill, receipt)}>
            रसीद प्रिंट करें{newReceipts.length > 1 ? ` · ${receipt.payment_mode}` : ""}
          </Button>)}
          <Button onClick={() => { setOpen(false); onClose?.(); }}>बंद करें</Button>
        </div>
      </div> :
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (busy.current) return; busy.current = true; save.mutate(); }}>
        <div><Label htmlFor="collect-amount">आज जमा की गई राशि (₹)</Label><Input id="collect-amount" type="number" min="0.01" step="0.01" max={due} required value={amount} onChange={e => setAmount(e.target.value)} /></div>
        <div><Label htmlFor="collect-mode">भुगतान माध्यम</Label><select id="collect-mode" className="w-full rounded border bg-background p-2" value={mode} onChange={e => setMode(e.target.value)}>
          {["Cash", "UPI", "Card", "Bank Transfer", "Cash + UPI"].map(m => <option key={m}>{m}</option>)}</select></div>
        {mode==='Cash + UPI'&&<div><Label>इस भुगतान में Cash हिस्सा</Label><Input required type="number" min="0" max={Number(amount)||0} step="0.01" value={cash} onChange={e=>setCash(e.target.value)}/><p>UPI: ₹{Math.max(0,Number(amount)-Number(cash))}</p></div>}
        <p>जमा होने के बाद बकाया: ₹{Math.max(due - Number(amount || 0), 0).toLocaleString("en-IN")}</p>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? "सेव हो रहा है…" : "भुगतान और रसीद सेव करें"}</Button>
      </form>}
    </DialogContent></Dialog>
  </>;
}
