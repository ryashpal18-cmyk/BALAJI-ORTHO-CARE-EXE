import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PaymentReceipts, printPaymentReceipt } from "@/components/PaymentReceipts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/hooks/use-toast";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { billDue } from "@/lib/billAmounts";
import { businessDate } from "@/lib/businessDate";
import { clearedDueBills, dueCollectionHistory, duePeriodStart, type DuePeriod } from "@/lib/dueCollectionHistory";
import { displayBillNumber } from "@/lib/invoiceNumber";
import { runSync } from "@/lib/offlineSync";

type Collection = ReturnType<typeof dueCollectionHistory>[number];
const money = (amount: number) => `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const dateTime = new Intl.DateTimeFormat("hi-IN", {
  timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "medium",
});

export function DueCollectionHistory({ bills, isLoading, cleared = false }: { bills: any[]; isLoading: boolean; cleared?: boolean }) {
  const [period, setPeriod] = useState<DuePeriod>("month");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [search, setSearch] = useState("");
  const [target, setTarget] = useState<Collection | null>(null);
  const [corrected, setCorrected] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const request = useRef<{ id: string; saving: boolean } | null>(null);
  const queryClient = useQueryClient();
  const finance = (window as any).electron?.finance;
  const { isAdmin } = useIsAdmin();
  const canCorrect = finance && isAdmin;

  const today = businessDate();
  const from = period === "custom" ? customFrom : period === "all" ? "" : duePeriodStart(today, period);
  const to = period === "custom" ? customTo : period === "all" ? "9999-12-31" : today;
  const validRange = period !== "custom" || (!!from && !!to && from <= to);
  const history = useMemo(() => cleared ? [] : dueCollectionHistory(bills), [bills, cleared]);
  const clearedBills = useMemo(() => cleared ? clearedDueBills(bills) : [], [bills, cleared]);
  const query = search.trim().toLowerCase();
  const matches = ({ bill, date }: { bill: any; date: string }) => validRange &&
    date >= from && date <= to && [bill.patients?.name, bill.patients?.mobile, displayBillNumber(bill)]
      .some(value => String(value || "").toLowerCase().includes(query));
  const rows = history.filter(matches);
  const clearedRows = clearedBills.filter(matches);
  const clearedPatients = new Set(clearedRows.map(({ bill }) =>
    String(bill.patient_id || bill.patients?.id || bill.id).replace(/^local_/, ""),
  )).size;
  let collected = 0;
  let adjustments = 0;
  for (const row of rows) {
    if (row.amount > 0) collected += Math.round(row.amount * 100);
    else adjustments -= Math.round(row.amount * 100);
  }

  function openCorrection(row: Collection) {
    request.current = { id: crypto.randomUUID(), saving: false };
    setCorrected(String(row.remaining));
    setReason("");
    setError("");
    setTarget(row);
  }

  const reduction = target ? Math.round(target.remaining * 100) - Math.round(Number(corrected) * 100) : 0;

  async function saveCorrection() {
    const pending = request.current;
    if (!target || !pending || pending.saving) return;
    if (!corrected.trim() || !Number.isFinite(Number(corrected)) || Number(corrected) < 0 || reduction <= 0 || !reason.trim()) {
      setError("सही जमा राशि पहले से कम रखें और सुधार का कारण लिखें।");
      return;
    }
    pending.saving = true;
    setSaving(true);
    setError("");
    try {
      const { bill, receipt } = target;
      const preview = await finance.preview(bill.patient_id);
      const result = await finance.apply({
        requestId: pending.id, patientId: bill.patient_id, billId: bill.id, receiptId: receipt.id,
        action: "correct-receipt", amount: reduction / 100, reason: reason.trim(),
        expectedReceiptAmount: target.remaining, expectedBillPaid: Number(bill.amount_paid),
        fingerprint: preview.fingerprint,
      });
      setTarget(null);
      toast({ title: `${money(result.amount)} बकाये में वापस जुड़ गए` });
      void queryClient.invalidateQueries();
      void runSync().catch(() => {});
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      void queryClient.invalidateQueries({ queryKey: ["billing"] });
    } finally {
      pending.saving = false;
      setSaving(false);
    }
  }

  return <section className="space-y-4" aria-label={cleared ? "पूरे चुकाए गए बकाया बिल" : "बकाया जमा इतिहास"}>
    <div className="flex flex-wrap items-end gap-3">
      <div>
        <Label htmlFor="due-history-period">{cleared ? "बकाया क्लियर होने की अवधि" : "जमा अवधि"}</Label>
        <select id="due-history-period" className="mt-1 block h-10 rounded border bg-background px-3" value={period}
          onChange={event => setPeriod(event.target.value as DuePeriod)}>
          <option value="month">पिछला 1 महीना</option>
          <option value="six-months">पिछले 6 महीने</option>
          <option value="custom">अपनी तारीख चुनें</option>
          <option value="all">सभी तारीखें</option>
        </select>
      </div>
      {period === "custom" && <>
        <div><Label htmlFor="due-history-from">इस तारीख से</Label>
          <Input id="due-history-from" type="date" value={customFrom} onChange={event => setCustomFrom(event.target.value)} /></div>
        <div><Label htmlFor="due-history-to">इस तारीख तक</Label>
          <Input id="due-history-to" type="date" min={customFrom || undefined} value={customTo} onChange={event => setCustomTo(event.target.value)} /></div>
      </>}
      <div><Label htmlFor="due-history-search">मरीज या बिल खोजें</Label>
        <Input id="due-history-search" placeholder="नाम, मोबाइल या बिल नंबर" value={search} onChange={event => setSearch(event.target.value)} /></div>
    </div>
    {validRange && !isLoading && !cleared && <>
      <dl className="flex flex-wrap gap-x-8 gap-y-2 rounded-lg border bg-card p-4">
        <div><dt>कुल बकाया जमा</dt><dd className="font-semibold">{money(collected / 100)}</dd></div>
        <div><dt>सुधार में घटाई राशि</dt><dd className="font-semibold">{money(adjustments / 100)}</dd></div>
        <div><dt>शुद्ध जमा</dt><dd className="font-semibold">{money((collected - adjustments) / 100)}</dd></div>
      </dl>
      <p className="text-xs text-muted-foreground">समय भारतीय समय (IST) में है। सुधार की रकम उसकी दर्ज तारीख पर शुद्ध जमा से घटती है। पुराने बिलों का संयुक्त जमा, जिसकी अलग रसीद उपलब्ध नहीं है, बिल के रसीद इतिहास में देखें।</p>
    </>}
    {isLoading && <p>जमा इतिहास खुल रहा है…</p>}
    {!isLoading && !validRange && <p>सही शुरुआत और समाप्ति तारीख चुनें।</p>}
    {!isLoading && validRange && !cleared && !rows.length && <p>इस अवधि में कोई बकाया जमा या सुधार दर्ज नहीं है।</p>}
    {!isLoading && validRange && cleared && <>
      <dl className="flex flex-wrap gap-x-8 gap-y-2 rounded-lg border bg-card p-4">
        <div><dt>बकाया क्लियर हुए मरीज</dt><dd className="font-semibold">{clearedPatients}</dd></div>
        <div><dt>पूरे चुकाए गए बकाया बिल</dt><dd className="font-semibold">{clearedRows.length}</dd></div>
      </dl>
      {clearedRows.length === 0 ? <p>इस अवधि में पूरी तरह चुकाया गया कोई बकाया बिल नहीं मिला।</p> :
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left">
              <tr>{["मरीज और बिल", "क्लियर होने की तारीख और समय (IST)", "अंतिम भुगतान", "बिल पर कुल जमा", "रसीदें"].map(title =>
                <th key={title} scope="col" className="px-3 py-2">{title}</th>,
              )}</tr>
            </thead>
            <tbody>{clearedRows.map(({ bill, clearedAt, amount, paid }) => <tr key={bill.id} className="border-t">
              <td className="px-3 py-2">{bill.patients?.name || bill.workflow_data?.patient_snapshot?.name || "मरीज"}<br />
                <span className="text-muted-foreground">{displayBillNumber(bill)}</span></td>
              <td className="whitespace-nowrap px-3 py-2">{dateTime.format(new Date(clearedAt))}</td>
              <td className="px-3 py-2">{money(amount)}</td>
              <td className="px-3 py-2">{money(paid)}</td>
              <td className="px-3 py-2"><PaymentReceipts bill={bill} /></td>
            </tr>)}</tbody>
          </table>
        </div>}
      <p className="text-xs text-muted-foreground">सूची में वे बिल हैं जिनके बकाया क्लियर करने वाले भुगतान की तारीख उपलब्ध है।</p>
    </>}
    {!!rows.length && <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead className="bg-muted text-left">
          <tr>{["मरीज और बिल", "तारीख और समय", "राशि", "मौजूदा बकाया", "कार्रवाई"].map(title =>
            <th key={title} scope="col" className="px-3 py-2">{title}</th>,
          )}</tr>
        </thead>
        <tbody>{rows.map(row => {
          const { bill, receipt, amount, remaining } = row;
          return <tr key={`${bill.id}:${receipt.id}`} className="border-t align-top">
            <td className="px-3 py-2">{bill.patients?.name || bill.workflow_data?.patient_snapshot?.name || "मरीज"}<br />
              <span className="text-muted-foreground">{displayBillNumber(bill)}</span>{bill._pendingSync && <div className="text-xs">Cloud sync बाकी</div>}</td>
            <td className="whitespace-nowrap px-3 py-2">{dateTime.format(new Date(receipt.paid_at))}</td>
            <td className="px-3 py-2">
              <div className="whitespace-nowrap">{amount < 0 ? "−" : ""}{money(Math.abs(amount))} · {receipt.payment_mode}</div>
              {receipt.corrects_receipt_id && <div className="text-xs text-muted-foreground">सुधार · {receipt.reason}</div>}
              {amount > 0 && remaining !== amount && <div className="whitespace-nowrap text-xs">सुधार के बाद {money(remaining)}</div>}
            </td>
            <td className="px-3 py-2">{money(billDue(bill))}</td>
            <td className="px-3 py-2"><div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => printPaymentReceipt(bill, receipt)}>रसीद</Button>
              {canCorrect && remaining > 0 && bill.status !== "Cancelled" &&
                <Button size="sm" variant="outline" onClick={() => openCorrection(row)}>जमा सुधारें</Button>}
            </div></td>
          </tr>;
        })}</tbody>
      </table>
    </div>}
    <Dialog open={!!target} onOpenChange={open => { if (!open && !saving) setTarget(null); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>जमा राशि सुधारें</DialogTitle></DialogHeader>
        {target && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void saveCorrection(); }}>
          <p>{target.bill.patients?.name} · {displayBillNumber(target.bill)}</p>
          <p>इस रसीद की मौजूदा जमा {money(target.remaining)}</p>
          <div><Label htmlFor="due-correct-amount">सही जमा राशि (₹)</Label>
            <Input id="due-correct-amount" type="number" min="0" max={target.remaining} step="0.01" disabled={saving} required value={corrected} onChange={event => setCorrected(event.target.value)} /></div>
          <div><Label htmlFor="due-correct-reason">सुधार का कारण</Label>
            <Input id="due-correct-reason" disabled={saving} required value={reason} onChange={event => setReason(event.target.value)} /></div>
          <p>बकाये में वापस {money(Math.max(reduction, 0) / 100)} · नया बकाया {money(billDue(target.bill) + Math.max(reduction, 0) / 100)}</p>
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <Button type="submit" disabled={saving || reduction <= 0}>{saving ? "सेव हो रहा है…" : "सुधार सेव करें"}</Button>
        </form>}
      </DialogContent>
    </Dialog>
  </section>;
}
