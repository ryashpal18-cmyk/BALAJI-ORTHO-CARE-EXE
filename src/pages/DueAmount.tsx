import { DueCollectionHistory } from "@/components/DueCollectionHistory";
import { DuePromise } from '@/components/DuePromise';
import { canonicalId, dueAge } from '@/lib/reportMetrics';
import { PatientStatement } from '@/components/PatientStatement';
import { CollectPayment } from "@/components/CollectPayment";
import { PaymentReceipts } from "@/components/PaymentReceipts";
import { businessDate } from "@/lib/businessDate";
import { normalizeIndianMobile } from "@/lib/mobile";
import { useState, useMemo } from "react";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  IndianRupee, Search, Phone, MessageCircle, MessageSquare, CalendarDays,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useBills } from "@/hooks/useDatabase";
import { toast } from "@/hooks/use-toast";
import { getDueMessage, queueDueReminder } from "@/lib/dueReminder";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { displayBillNumber } from "@/lib/invoiceNumber";

// ── WhatsApp helper (mobile-friendly — wa.me khol deta hai, Electron me bhi chalta hai) ──
function openWhatsAppDue(mobile: string, message: string) {
  const cleanMobile = (mobile || "").replace(/\D/g, "");
  if (!cleanMobile) return;
  let num: string;
  try { num = normalizeIndianMobile(cleanMobile); } catch { toast({ title: "Invalid mobile number", variant: "destructive" }); return; }
  const url = `https://wa.me/${num}?text=${encodeURIComponent(message)}`;
  if ((window as any).electron?.openWhatsApp) {
    (window as any).electron.openWhatsApp(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export default function DueAmount() {
  const { data: bills = [], isLoading } = useBills();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const patientId = canonicalId(params.get("patient"));
  const [age,setAge]=useState("all"),[oldest,setOldest]=useState(false);

  const [search, setSearch] = useState("");
  const [showByDate, setShowByDate] = useState(false);
  const [payTarget, setPayTarget] = useState<any>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);

  // ── Sirf due wale bills, date-wise (naye pehle) ──
  const dueBills = useMemo(() => {
    return bills
      .map((bill: any) => {
        const total = Math.max(Number(bill.amount || 0) - Number(bill.discount || 0), 0);
        const paid = Number(bill.amount_paid) || 0;
        const due = Math.max(Math.round((total - paid) * 100), 0) / 100;
        return { ...bill, _total: total, _paid: paid, _due: due };
      })
      .filter((b: any) => b.status!=="Cancelled" && b._due > 0)
      .sort((a: any, b: any) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }, [bills]);

  const filtered = dueBills.filter(bill => !patientId || (canonicalId(bill.patient_id) || bill.id) === patientId).filter((b:any)=>{const days=dueAge(b,businessDate());return age==="all" || days!==null && (age==="0"?days<=7:age==="1"?days>=8&&days<=30:age==="2"?days>=31&&days<=90:days>90);}).filter((b: any) => {
    const name = b.patients?.name?.toLowerCase() || "";
    const mobile = b.patients?.mobile || "";
    const q = search.trim().toLowerCase();
    const digits = search.replace(/\D/g, "");
    return name.includes(q) || (digits.length > 0 && mobile.replace(/\D/g, "").includes(digits));
  });

  // ── Date-wise grouping (bill ki date ke hisaab se) ──
  const grouped = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const b of filtered) {
      const dateKey = b.date || businessDate(b.created_at || "") || "Unknown";
      if (!map.has(dateKey)) map.set(dateKey, []);
      map.get(dateKey)!.push(b);
    }
    return Array.from(map.entries()).sort((a, b) => (a[0] < b[0] ? 1 : -1) * (oldest?-1:1));
  }, [filtered,oldest]);

  const patientGroups = new Map<string, typeof filtered>();
  for (const bill of filtered) {
    const key = canonicalId(bill.patient_id) || bill.id;
    const group = patientGroups.get(key);
    if (group) group.push(bill);
    else patientGroups.set(key, [bill]);
  }
  const amountDue = (rows: typeof filtered) => rows.reduce((sum, bill) => sum + Math.round(bill._due * 100), 0) / 100;
  const totalDue = amountDue(filtered);

  const formatDate = (d: string) => {
    if (!d || d === "Unknown") return "Date N/A";
    try {
      return new Date(d).toLocaleDateString("hi-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
    } catch {
      return d;
    }
  };

  const handleSendSMS = async (bill: any) => {
    setSendingId(bill.id + "_sms");
    try {
      const result = await queueDueReminder(bill.id);
      toast({ title: result === "already-queued" ? "यह Reminder पहले से कतार में है।" : "Reminder SMS कतार में सेव है।" });
      void qc.invalidateQueries({ queryKey: ["billing"] });
    } catch (error) {
      toast({ title: "Reminder कतार में नहीं जुड़ा", description: error instanceof Error ? error.message : undefined, variant: "destructive" });
    } finally {
      setSendingId(null);
    }
  };

  const handleSendWhatsApp = (bill: any) => {
    const mobile = bill.patients?.mobile;
    if (!mobile) {
      toast({ title: "Mobile number nahi hai", variant: "destructive" });
      return;
    }
    const msg = getDueMessage(bill.patients?.name || "Patient", bill._total, bill._paid, bill._due);
    openWhatsAppDue(mobile, msg);
  };

  const handleCall = (mobile: string) => {
    if (!mobile) {
      toast({ title: "Mobile number nahi hai", variant: "destructive" });
      return;
    }
    window.location.href = `tel:${mobile}`;
  };

  return (
    <DashboardLayout>
      <div className="space-y-5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="module-header flex items-center gap-2">
              <IndianRupee className="h-6 w-6" /> Due Amount
            </h1>
            <p className="text-sm text-muted-foreground">
              बकाया बिल, भुगतान और जमा का रिकॉर्ड
            </p>
          </div>
        </div>
        <Tabs defaultValue="pending">
          <TabsList>
            <TabsTrigger value="pending">बाकी बकाया</TabsTrigger>
            <TabsTrigger value="history">जमा इतिहास</TabsTrigger>
            <TabsTrigger value="cleared">Due Clear</TabsTrigger>
          </TabsList>
          <TabsContent value="history">
            <DueCollectionHistory bills={bills} isLoading={isLoading} />
          </TabsContent>
          <TabsContent value="cleared">
            <DueCollectionHistory bills={bills} isLoading={isLoading} cleared />
          </TabsContent>
          <TabsContent value="pending" className="space-y-5">
            <Card className="w-fit px-4 py-2">
              <div className="text-xs text-muted-foreground">Total Due</div>
              <div className="text-xl font-bold text-destructive">₹{totalDue.toLocaleString("en-IN")}</div>
              <div className="text-xs text-muted-foreground">{patientGroups.size} मरीज · {filtered.length} बिल</div>
            </Card>
            {patientId && <div className="flex flex-wrap items-center gap-2 text-sm">
              <strong>{bills.find(bill => (canonicalId(bill.patient_id) || bill.id) === patientId)?.patients?.name || "चुना हुआ मरीज"}</strong>
              <Button variant="outline" size="sm" onClick={() => setParams({})}>सभी मरीज देखें</Button>
            </div>}
            <div className="relative max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Naam ya mobile se search karo..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>

            <div className="flex gap-3"><select aria-label="बकाया की उम्र" value={age} onChange={e=>setAge(e.target.value)} className="rounded border p-2 bg-background"><option value="all">सभी बकाया</option><option value="0">0–7 दिन</option><option value="1">8–30 दिन</option><option value="2">31–90 दिन</option><option value="3">90 दिन से पुराने</option></select><Button variant="outline" onClick={()=>setOldest(!oldest)}>{oldest?'पुराने पहले':'नए पहले'}</Button></div>
            {!patientId && <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={showByDate ? "outline" : "default"} onClick={() => setShowByDate(false)}>मरीज के हिसाब से</Button>
              <Button size="sm" variant={showByDate ? "default" : "outline"} onClick={() => setShowByDate(true)}>तारीख के हिसाब से</Button>
            </div>}
            {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}

            {!isLoading && grouped.length === 0 && (
              <Card>
                <CardContent className="py-10 text-center text-muted-foreground">
                  {search.trim() || age !== "all" || patientId
                    ? <><p>इस फ़िल्टर में कोई बकाया बिल नहीं मिला।</p><Button variant="outline" onClick={() => { setSearch(""); setAge("all"); setParams({}); }}>फ़िल्टर हटाएँ</Button></>
                    : "कोई बकाया बिल बाकी नहीं है।"}
                </CardContent>
              </Card>
            )}

            {!patientId && !showByDate && [...patientGroups.entries()]
              .sort(([, a], [, b]) => oldest ? String(a.at(-1)?.created_at || "").localeCompare(String(b.at(-1)?.created_at || "")) : String(b[0].created_at || "").localeCompare(String(a[0].created_at || "")))
              .map(([id, rows]) => (
                <Card key={id}>
                  <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div>
                      <div className="font-semibold">{rows[0].patients?.name || "मरीज"}</div>
                      <div className="text-xs text-muted-foreground">{[rows[0].patients?.address, rows[0].patients?.mobile].filter(Boolean).join(" · ")}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{rows.length} बिल</Badge>
                      <Badge variant="destructive">₹{amountDue(rows).toLocaleString("en-IN")} बाकी</Badge>
                      <Button size="sm" variant="outline" onClick={() => { setAge("all"); setSearch(""); setParams({ patient: id }); }}>View Billing</Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            {(patientId || showByDate) && grouped.map(([dateKey, billsOnDate]) => (
              <div key={dateKey} className="space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-muted-foreground sticky top-0 bg-background/95 backdrop-blur py-1">
                  <CalendarDays className="h-4 w-4" />
                  {formatDate(dateKey)}
                  <Badge variant="outline" className="ml-1">{billsOnDate.length} बिल</Badge>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {billsOnDate.map((bill: any) => (
                    <Card key={bill.id} className="border-l-4 border-l-destructive">
                      <CardContent className="pt-4 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-semibold">{bill.patients?.name || "Unknown"}</div>
                            <div className="text-xs text-muted-foreground">
                              {bill.patients?.mobile || "No mobile"} · {displayBillNumber(bill)}
                            </div>
                          </div>
                          <Badge variant="destructive">₹{bill._due.toLocaleString()} due</Badge>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div>
                            <span className="text-muted-foreground">बिल राशि: </span>
                            <span className="font-medium">₹{Number(bill.amount).toLocaleString("en-IN")}</span>
                            {!!bill.discount && <span className="block text-muted-foreground">छूट ₹{Number(bill.discount).toLocaleString("en-IN")}</span>}
                          </div>
                          <div>
                            <span className="text-muted-foreground">Paid: </span>
                            <span className="font-medium text-success">₹{bill._paid.toLocaleString()}</span>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-2 pt-1">
                          <Button size="sm" variant="outline" onClick={() => setPayTarget({bill, full:false})}>भुगतान जमा</Button>
                          <Button size="sm" variant="outline" onClick={() => setPayTarget({bill, full:true})}>पूरा बकाया जमा</Button>
                          <PaymentReceipts bill={bill} /><PatientStatement patientId={bill.patient_id} /><DuePromise bill={bill} />
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-blue-600"
                            disabled={sendingId === bill.id + "_sms"}
                            onClick={() => handleSendSMS(bill)}
                          >
                            <MessageSquare className="h-3.5 w-3.5 mr-1" />
                            {sendingId === bill.id + "_sms" ? "Bhej rahe..." : "SMS"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-green-600"
                            onClick={() => handleSendWhatsApp(bill)}
                          >
                            <MessageCircle className="h-3.5 w-3.5 mr-1" /> WhatsApp
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-orange-600"
                            onClick={() => handleCall(bill.patients?.mobile)}
                          >
                            <Phone className="h-3.5 w-3.5 mr-1" /> Call
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </div>
            ))}
          </TabsContent>
        </Tabs>
      </div>

      {payTarget && <CollectPayment key={payTarget.bill.id} bill={payTarget.bill} full={payTarget.full} initiallyOpen onClose={() => setPayTarget(null)} />}
    </DashboardLayout>
  );
}
