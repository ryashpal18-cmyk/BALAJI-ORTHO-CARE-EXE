import { businessDate } from "@/lib/businessDate";
import { displayBillNumber } from "@/lib/invoiceNumber";
import { getDashModules } from "@/lib/appConfig";
import { CollectPayment } from '@/components/CollectPayment';
import { canonicalId, uniquePatientCount } from '@/lib/reportMetrics';
import { billDue, netBillAmount } from "@/lib/billAmounts";
import { normalizeIndianMobile } from "@/lib/mobile";
import { ClinicHologramIcon } from "@/components/ClinicHologramIcon";
import { useTheme } from "@/lib/themeContext";
import { DashboardLayout } from "@/components/DashboardLayout";
import { StatCard } from "@/components/StatCard";
import { Users, Calendar, Receipt, UserPlus, IndianRupee, MessageCircle, Pencil, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDashboardStats, useTodayBills, usePendingBills } from "@/hooks/useDatabase";
import { useNavigate } from "react-router-dom";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { OrthoPanel } from "@/components/ortho/OrthoPanel";
import logo from "@/assets/logo.png";
import { lazy, Suspense, useMemo, useState, type PointerEvent } from "react";
import { toast } from "@/hooks/use-toast";

const ClinicHologram = lazy(() => import("@/components/ClinicHologram").then(module => ({ default: module.ClinicHologram })));

const weekdayLabel = new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "Asia/Kolkata" });

function formatChartDay(date: string) {
  return weekdayLabel.format(new Date(`${date}T00:00:00+05:30`));
}

function showClickRing(event: PointerEvent<HTMLButtonElement>) {
  if (event.button !== 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const button = event.currentTarget;
  const bounds = button.getBoundingClientRect();
  const ring = document.createElement("span");
  ring.className = "clinic-click-ring";
  ring.style.left = `${event.clientX - bounds.left}px`;
  ring.style.top = `${event.clientY - bounds.top}px`;
  button.appendChild(ring);
  const animation = ring.animate([
    { transform: "translate(-50%, -50%) scale(.55)", opacity: 1 },
    { transform: "translate(-50%, -50%) scale(5)", opacity: 0 },
  ], { duration: 420, easing: "ease-out" });
  animation.onfinish = animation.oncancel = () => ring.remove();
}

function CommandStat({ title, value, icon, violet = false }: {
  title: string;
  value: string | number;
  icon: "patients" | "calendar" | "bill" | "collection";
  violet?: boolean;
}) {
  return (
    <div className="clinic-command-stat" data-tone={violet ? "violet" : "teal"}>
      <ClinicHologramIcon kind={icon} />
      <div className="clinic-command-stat-copy">
        <p>{title}</p>
        <strong>{value}</strong>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const navigate = useNavigate();
  const { mode } = useTheme();
  const scifi = mode === "scifi";
  const { data: stats } = useDashboardStats();
  const { data: todayBills } = useTodayBills();
  const { data: pendingBills } = usePendingBills();
  const modules = getDashModules();

  // ── Quick Pay popup state ──
  const [qpBill, setQpBill] = useState<any>(null);

  const [selectedDuePatient, setSelectedDuePatient] = useState<string | null>(null);
  const todayTotalAmount = Number(stats?.todayRevenue || 0);
  const pendingTotal = (pendingBills || []).reduce((sum, bill) => sum + Math.round(billDue(bill) * 100), 0) / 100;
  const dueGroups = useMemo(() => {
    const groups = new Map<string, NonNullable<typeof pendingBills>>();
    for (const bill of pendingBills || []) {
      const key = canonicalId(bill.patient_id) || bill.id;
      const group = groups.get(key);
      if (group) group.push(bill);
      else groups.set(key, [bill]);
    }
    return groups;
  }, [pendingBills]);
  const selectedDueBills = dueGroups.get(selectedDuePatient || "") || [];

  // ── WhatsApp Reminder ──
  const buildDueReminder = (patient: any, total: number, paid: number, due: number) =>
    `नमस्ते ${patient?.name || "Patient"} जी 🙏\nBalaji Ortho Care Center की सूचना।\n\nआपका बिल विवरण:\n💰 कुल बिल: ₹${total}\n✅ जमा राशि: ₹${paid}\n❗ बकाया राशि: ₹${due}\n\nकृपया ₹${due} जल्द जमा करवाएं।\n\nधन्यवाद 🙏\nBalaji Ortho Care Center`;

  const openReminder = (patient: any, total: number, paid: number, due: number) => {
    let digits: string;
    try { digits = normalizeIndianMobile(patient?.mobile || ""); } catch { toast({ title: "Invalid mobile number", variant: "destructive" }); return; }
    if (!digits) return;
    window.open(`https://wa.me/${digits}?text=${encodeURIComponent(buildDueReminder(patient, total, paid, due))}`, "_blank");
  };

  // ── Quick Pay: sirf payment update ──
  const openQuickPay = (bill: any) => {
    setQpBill(bill);
  };



  return (
    <DashboardLayout>
      <div className={scifi ? "clinic-command-dashboard" : "space-y-6"}>
        {scifi ? (
          <div className="clinic-dashboard-top">
            <section className="clinic-dashboard-work" aria-label="Clinic dashboard">
              <h1 className="clinic-dashboard-title">Clinic Dashboard</h1>
              <div className="clinic-dashboard-actions">
                <Button className="clinic-action" data-tone="cyan" onPointerDown={showClickRing} onClick={() => navigate("/opd")}>
                  <ClinicHologramIcon kind="patient" /> <span>New Patient</span>
                </Button>
                <Button className="clinic-action" data-tone="teal" onPointerDown={showClickRing} onClick={() => navigate("/billing", { state: { createBill: true } })}>
                  <ClinicHologramIcon kind="bill" /> <span>Create Bill</span>
                </Button>
                <Button className="clinic-action" onPointerDown={showClickRing} data-tone="violet" onClick={() => navigate("/appointments", { state: { createAppointment: true } })}>
                  <ClinicHologramIcon kind="calendar" /> <span>Book Appointment</span>
                </Button>
              </div>
              {modules.statCards && <div className="clinic-command-stats">
                <CommandStat title="Patients Today" value={uniquePatientCount(todayBills || [])} icon="patients" />
                <CommandStat title="Appointments" value={stats?.todayAppointments ?? 0} icon="calendar" violet />
                <CommandStat title="Bills Today" value={todayBills?.length ?? 0} icon="bill" />
                <CommandStat title="Today's Collection" value={`₹${todayTotalAmount.toLocaleString("en-IN")}`} icon="collection" violet />
              </div>}
            </section>
            <Suspense fallback={<div className="clinic-anatomy-panel" aria-hidden="true" />}>
              <ClinicHologram />
            </Suspense>
          </div>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
              <div style={{
                width: "58px", height: "58px", borderRadius: "16px",
                background: "linear-gradient(135deg, rgba(13,35,81,0.12), rgba(30,87,176,0.10))",
                border: "2px solid rgba(30,87,176,0.20)",
                display: "flex", alignItems: "center", justifyContent: "center",
                overflow: "hidden",
              }}>
                <img src={logo} alt="Balaji Ortho Care Center" style={{ height: "48px", width: "48px", objectFit: "contain" }} />
              </div>
              <div>
                <h1 className="module-header">🏥 Dashboard</h1>
                <p className="text-muted-foreground text-sm mt-1">
                  Welcome back, Dr. Rathore · {new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button className="emergency-btn gap-2 w-fit zoom-hover" onClick={() => navigate("/opd")}>
                <UserPlus className="h-4 w-4" />
                New Patient Admission
              </Button>
              <Button variant="outline" className="gap-2 w-fit zoom-hover" onClick={() => navigate("/daily-cash-book")}>
                <Wallet className="h-4 w-4" />
                Daily Cash Book
              </Button>
            </div>
          </div>
        )}

        {!scifi && modules.statCards && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 dash-animate dash-animate-1">
            <StatCard title="Today's Patients" value={uniquePatientCount(todayBills || [])} icon={Users} variant="primary" />
            <StatCard title="Appointments" value={stats?.todayAppointments ?? 0} icon={Calendar} variant="secondary" />
            <StatCard title="Pending Payments" value={`₹${pendingTotal.toLocaleString()}`} icon={Receipt} variant="warning" />
            <StatCard title="आज प्राप्त / Collected" value={`₹${todayTotalAmount.toLocaleString()}`} icon={IndianRupee} variant="success" />
          </div>
        )}

        <div className={scifi ? "clinic-dashboard-detail" : undefined}>
          {scifi && (
            <Card className="dash-card clinic-command-panel">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Weekly Activity</CardTitle>
              </CardHeader>
              <CardContent>
                {stats?.weeklyBills ? (
                  <div role="img" aria-label={stats.weeklyBills.map(({ date, count }) => `${formatChartDay(date)}: ${count} bills`).join(", ")}>
                    <ResponsiveContainer width="100%" height={215} minWidth={0}>
                      <AreaChart data={stats.weeklyBills} margin={{ top: 8, right: 20, bottom: 0, left: 0 }}>
                        <defs>
                          <linearGradient id="weekly-bills-fill" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="#43e3ee" stopOpacity={0.55} />
                            <stop offset="100%" stopColor="#43e3ee" stopOpacity={0.04} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid stroke="#244555" strokeOpacity={0.75} />
                        <XAxis dataKey="date" tickFormatter={formatChartDay} stroke="#a8c5cf" tickLine={false} />
                        <YAxis allowDecimals={false} domain={[0, dataMax => Math.max(1, dataMax)]} width={32} stroke="#a8c5cf" tickLine={false} />
                        <Tooltip labelFormatter={formatChartDay} contentStyle={{ background: "#101e2a", borderColor: "#3d727e" }} labelStyle={{ color: "#e8f7fc" }} />
                        <Area dataKey="count" name="Bills" type="monotone" stroke="#54edff" dot={{ r: 3.2, fill: "#ddfcff", stroke: "#54edff" }} fill="url(#weekly-bills-fill)" strokeWidth={2} isAnimationActive={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                ) : <p className="text-sm text-muted-foreground">Weekly billing data is unavailable.</p>}
              </CardContent>
            </Card>
          )}
          {/* Today's Patients */}
          {modules.todayPatients && <Card className={scifi ? "dash-card clinic-command-panel" : "dash-card dash-animate dash-animate-2"}>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-heading flex items-center gap-2">
                  {!scifi && <Receipt className="h-4 w-4 text-primary" />}
                  {scifi ? "Recent Entries" : "Today's Patients"}
                </CardTitle>
                <Button variant="ghost" size="sm" className="text-primary text-xs" onClick={() => navigate("/billing")}>View All</Button>
              </div>
            </CardHeader>
            <CardContent>
              {scifi ? (
                <div className="clinic-recent-entries">
                  <table>
                    <thead><tr><th>Patient</th><th>Service</th><th>Amount</th><th>Status</th></tr></thead>
                    <tbody>
                      {!todayBills?.length && <tr><td colSpan={4}>No bills today</td></tr>}
                      {todayBills?.slice(0, 8).map(bill => (
                        <tr key={bill.id}>
                          <td>{(bill.patients as any)?.name || "—"}</td>
                          <td>{bill.service.split("|").map(service => service.split(":")[0].trim()).join(", ")}</td>
                          <td>₹{Number(bill.amount).toLocaleString("en-IN")}</td>
                          <td><span className="clinic-entry-status" data-paid={bill.status === "Paid"}>{bill.status}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <>
                  <div className="space-y-3">
                    {!todayBills?.length && <p className="text-sm text-muted-foreground text-center py-4">No bills today</p>}
                    {todayBills?.slice(0, 8).map((bill) => {
                      const displayService = bill.service.includes("|")
                        ? bill.service.split("|").map((s: string) => s.split(":")[0].trim()).join(", ")
                        : bill.service;
                      return (
                        <div key={bill.id} className="flex items-center justify-between py-2 border-b last:border-0">
                          <div>
                            <p className="text-sm font-medium">{(bill.patients as any)?.name}</p>
                            <p className="text-xs text-muted-foreground truncate max-w-[180px]">{displayService}</p>
                          </div>
                          <div className="text-right">
                            <p className="text-sm font-bold text-primary">₹{Number(bill.amount).toLocaleString()}</p>
                            <Badge variant="secondary" className={`text-[10px] border-0 ${bill.status === "Paid" ? "bg-success/10 text-success" : "bg-warning/10 text-warning"}`}>
                              {bill.status}
                            </Badge>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {todayBills && todayBills.length > 0 && (
                    <div className="mt-4 p-3 bg-primary/10 rounded-lg flex justify-between items-center">
                      <span className="text-sm font-medium">Total ({todayBills.length} patients)</span>
                      <span className="text-lg font-bold text-primary">₹{todayTotalAmount.toLocaleString()}</span>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>}
        </div>

        {/* Pending Dues */}
        {modules.pendingDues && pendingBills && pendingBills.length > 0 && (
          <Card className="border-warning/30 dash-card dash-animate dash-animate-3">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base font-heading flex items-center gap-2 text-warning">
                  <Receipt className="h-4 w-4" />
                  Pending Dues ({dueGroups.size} मरीज · {pendingBills.length} बकाया बिल) · ₹{pendingTotal.toLocaleString("en-IN")}
                </CardTitle>
                <Button variant="ghost" size="sm" className="text-primary text-xs" onClick={() => navigate("/due-amount")}>View All</Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b text-muted-foreground">
                    <th scope="col" className="py-2 text-left">मरीज</th>
                    <th scope="col" className="py-2 text-center">बकाया बिल</th>
                    <th scope="col" className="py-2 text-right">कुल बकाया</th>
                    <th scope="col"><span className="sr-only">बिल खोलें</span></th>
                  </tr></thead>
                  <tbody>
                    {[...dueGroups.entries()].slice(0, 12).map(([id, patientBills]) => {
                      const total = patientBills.reduce((sum, bill) => sum + Math.round(billDue(bill) * 100), 0) / 100;
                      return <tr key={id} className="border-b">
                        <td className="py-2 font-medium">{patientBills[0].patients?.name || "मरीज"}{patientBills[0].patients?.address && <span className="block text-xs text-muted-foreground">{patientBills[0].patients.address}</span>}</td>
                        <td className="text-center">{patientBills.length}</td>
                        <td className="text-right font-semibold text-destructive">₹{total.toLocaleString("en-IN")}</td>
                        <td className="py-2 pl-3 text-right"><Button size="sm" variant="outline" onClick={() => setSelectedDuePatient(id)}>View Billing</Button></td>
                      </tr>;
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        )}

        <Dialog open={selectedDuePatient !== null} onOpenChange={open => { if (!open) setSelectedDuePatient(null); }}>
          <DialogContent className="max-w-4xl">
            <DialogHeader><DialogTitle>{selectedDueBills[0]?.patients?.name || "मरीज"} के बकाया बिल</DialogTitle></DialogHeader>
            <div className="max-h-[65vh] overflow-auto">
              {!selectedDueBills.length ? <p>इस मरीज का बाकी बकाया शून्य है।</p> : <table className="w-full text-sm">
                <thead><tr className="border-b text-left">
                  {["तारीख", "बिल", "बिल राशि", "छूट", "जमा", "बाकी", "कार्रवाई"].map(title => <th scope="col" key={title} className="p-2">{title}</th>)}
                </tr></thead>
                <tbody>{[...selectedDueBills].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map(bill => <tr key={bill.id} className="border-b">
                  <td className="p-2 whitespace-nowrap">{businessDate(bill.created_at) || "—"}</td>
                  <td className="p-2">{displayBillNumber(bill)}</td>
                  <td className="p-2">₹{Number(bill.amount).toLocaleString("en-IN")}</td>
                  <td className="p-2">₹{Number(bill.discount || 0).toLocaleString("en-IN")}</td>
                  <td className="p-2">₹{Number(bill.amount_paid || 0).toLocaleString("en-IN")}</td>
                  <td className="p-2 font-semibold">₹{billDue(bill).toLocaleString("en-IN")}</td>
                  <td className="p-2"><div className="flex gap-1">
                    <Button variant="outline" size="sm" onClick={() => {setSelectedDuePatient(null); openQuickPay(bill);}}>भुगतान</Button>
                    <Button variant="ghost" size="icon" title="Bill Edit" onClick={() => navigate("/billing?edit=" + encodeURIComponent(bill.id))}><Pencil className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" title="WhatsApp reminder" disabled={!bill.patients?.mobile} onClick={() => openReminder(bill.patients, netBillAmount(bill), Number(bill.amount_paid || 0), billDue(bill))}><MessageCircle className="h-4 w-4" /></Button>
                  </div></td>
                </tr>)}</tbody>
                <tfoot><tr><th scope="row" colSpan={5} className="p-2 text-right">कुल बकाया</th><td className="p-2 font-semibold">₹{(selectedDueBills.reduce((sum, bill) => sum + Math.round(billDue(bill) * 100), 0) / 100).toLocaleString("en-IN")}</td></tr></tfoot>
              </table>}
            </div>
          </DialogContent>
        </Dialog>

        {/* ── Quick Pay Dialog ── */}
        {qpBill && <CollectPayment bill={qpBill} initiallyOpen onClose={() => setQpBill(null)} />}


        {modules.orthoPanel && <OrthoPanel />}
      </div>
    </DashboardLayout>
  );
}
