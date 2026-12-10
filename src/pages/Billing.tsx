import { CollectPayment } from "@/components/CollectPayment";
import paymentQrAsset from '@/assets/payment-qr.png';
import { readBillDrafts, saveBillDraft, changeBillDraft, draftKey, type BillDraft, type BillServiceDraft } from '@/lib/billDraft';
import invoiceBrand from '@/assets/invoice-brand.jpg';
import { invoiceTemplate } from '@/lib/invoiceTemplate';
import { billCareCategory, billServiceNames, buildBillWelcomeMessage } from "@/lib/billSmsMessage";
import { cashTallyForPeriod } from "@/lib/collectionReport";
import QRCode from "qrcode";
import { invoiceNumber, displayBillNumber, legacyInvoiceNumbers } from "@/lib/invoiceNumber";
import { billDue, netBillAmount } from "@/lib/billAmounts";
import { finishBillingRegistration, pendingBillingRegistration } from "@/lib/billingRegistration";
import type { DirectoryPatient } from "@/lib/patientDirectory";
import { safeReportHtml, writeReportDocument, escapeHtml } from "@/lib/safeReportHtml";
import { filterPatients, searchText } from "@/lib/patientDirectory";
import { businessDate } from "@/lib/businessDate";
import { DashboardLayout } from "@/components/DashboardLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Receipt,
  Plus,
  MessageCircle,
  Printer,
  Trash2,
  Pencil,
  Download,
  Send,
  Eye,
  CalendarDays,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useLocation, useNavigate } from "react-router-dom";
import {
  useBills,
  useAddBill,
  usePatients,
  useUpdateBill,
  useDeleteBill,
} from "@/hooks/useDatabase";
import { useState, useCallback, useMemo, useRef, useEffect } from "react";
import { toast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { isOnline } from "@/lib/offlineSync";
import { cLog } from "@/lib/clientLogger";
import * as XLSX from "xlsx";
// html2pdf: dynamic import only when needed (top-level import causes Electron crash)
import { openWhatsAppWeb } from "@/pages/WhatsApp";
import { useIsAdmin } from "@/hooks/useIsAdmin";

import { getServiceCatalog, learnServiceItems, serviceSearchKey } from "@/lib/appConfig";
import { useAddFractureCase } from "@/hooks/useOrtho";
import { useDoctors } from "@/hooks/useDoctors";
import {
  DEFAULT_COMMISSION_PERCENT, DEFAULT_DOCTOR_NAME, DEFAULT_DOCTOR_VALUE,
  isXrayService, normId,
} from "@/lib/doctors";

// ✅ Safe date helper - "Invalid time value" crash se bachao
const safeDate = (val: any): string => {
  if (!val) return "—";
  const d = new Date(val);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" });
};

const statusStyle: Record<string, string> = {
  Paid: "bg-success/10 text-success",
  Pending: "bg-warning/10 text-warning",
  Partial: "bg-info/10 text-info",
};

const toLocalDateInput = (date: Date) => businessDate(date);

const getMonthStart = (date: Date) =>
  toLocalDateInput(new Date(date.getFullYear(), date.getMonth(), 1));
const getMonthEnd = (date: Date) =>
  toLocalDateInput(new Date(date.getFullYear(), date.getMonth() + 1, 0));
const billDate = (createdAt: string) => {
  if (!createdAt) return toLocalDateInput(new Date());
  const d = new Date(createdAt);
  if (isNaN(d.getTime())) return toLocalDateInput(new Date());
  return toLocalDateInput(d);
};

type ServiceItem = BillServiceDraft;

const lineTotal = (item: ServiceItem) => Math.round(Number(item.amount) * Number(item.quantity ?? 1) * 100) / 100;
const validQuantity = (item: ServiceItem) => Number.isSafeInteger(Number(item.quantity ?? 1)) && Number(item.quantity ?? 1) > 0;
const serviceDetails = (items: ServiceItem[]) => items.map(item => ({
  name: item.name.trim(), quantity: Number(item.quantity ?? 1), rate: Number(item.amount),
}));
const billServiceString = (items: ServiceItem[]) => items.map(item => `${item.name.trim()}:${lineTotal(item)}`).join("|");

function billEditServices(bill: any): ServiceItem[] {
  if (Array.isArray(bill.workflow_data?.service_items) && bill.workflow_data.service_items.length) {
    return bill.workflow_data.service_items.map((item: { name: string; quantity: number; rate: number }) => ({
      name: item.name, amount: String(item.rate), quantity: String(item.quantity),
    }));
  }
  return String(bill.service || "").split("|").map(item => {
    const [name, amount] = item.trim().split(":");
    return { name: name.trim(), amount: amount?.trim() || String(bill.amount) };
  });
}

function billingPatientLabel(patient: DirectoryPatient) {
  return `${patient.name} (${patient.mobile || "No mobile"})${patient.address ? ` • ${patient.address}` : ""}`;
}

function getWhatsAppBillMessage(
  patient: string,
  amount: number,
  paid: number,
  billNo: string,
  date: string,
  pdfUrl?: string | null,
) {
  const message = buildBillWelcomeMessage(patient, !!pdfUrl);
  return pdfUrl ? `${message}\n\n${pdfUrl}` : message;
}

function getWhatsAppReminderMessage(patient: string, total: number, paid: number, due: number) {
  return `नमस्ते ${patient} जी 🙏
Balaji Ortho Care Center की सूचना।

आपका बिल विवरण:
💰 कुल बिल: ₹${total}
✅ जमा राशि: ₹${paid}
❗ बकाया राशि: ₹${due}

कृपया ₹${due} जल्द जमा करवाएं।

धन्यवाद 🙏
Balaji Ortho Care Center`;
}

function buildInvoiceHTML(bill: any, logoUrl: string = "/images/logo.png") {
  bill={...bill,patients:bill.workflow_data?.patient_snapshot||bill.patients};
  const patientName = escapeHtml((bill.patients as any)?.name || "Patient");
  const patientAge = (bill.patients as any)?.age ?? "—";
  const patientGender = (bill.patients as any)?.gender || "—";
  const invoiceNo = displayBillNumber(bill);
  const _dateObj = bill.created_at ? new Date(bill.created_at) : new Date();
  const date = (!bill.created_at || isNaN(_dateObj.getTime()) ? new Date() : _dateObj).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

  const services = billEditServices(bill).map(item => ({
    name: Number(item.quantity ?? 1) > 1 ? `${item.name} (${item.quantity} × ₹${Number(item.amount).toLocaleString("en-IN")})` : item.name,
    amount: lineTotal(item),
  }));
  const totalAmount = Number(bill.amount || 0);
  const amountPaid = Number((bill as any).amount_paid || 0);
  const discountAmt = Number((bill as any).discount || 0);
  const dueAmount = Math.max(totalAmount - discountAmt - amountPaid, 0);
  const finalTotal = totalAmount - discountAmt;
  const paymentMode = (bill as any).payment_mode || "—";

  const serviceRows = services
    .map(
      (s: any, i: number) => `
    <tr>
      <td style="padding:4px 8px;color:#1e293b;font-size:10.5px;font-weight:500;">${i + 1}</td>
      <td style="padding:4px 8px;color:#1e293b;font-size:10.5px;font-weight:500;">${escapeHtml(s.name)}</td>
      <td style="padding:4px 8px;text-align:right;color:#1e293b;font-size:10.5px;font-weight:600;">₹${Number(s.amount).toLocaleString()}</td>
    </tr>
  `,
    )
    .join("");

  const discountRow = discountAmt > 0 ? `
    <tr style="background:#fef9c3;">
      <td colspan="2" style="padding:4px 8px;font-size:10px;color:#854d0e;font-weight:700;">
        🎁 Special Discount
      </td>
      <td style="padding:4px 8px;text-align:right;font-size:10px;color:#854d0e;font-weight:700;">
        − ₹${discountAmt.toLocaleString()}
      </td>
    </tr>
  ` : "";

  const statusColor = bill.status === "Paid" ? "#16a34a" : bill.status === "Pending" ? "#dc2626" : "#0891b2";
  const statusBg = bill.status === "Paid" ? "#f0fdf4" : bill.status === "Pending" ? "#fef2f2" : "#f0f9ff";

  return `
    <div style="
      width: 210mm;
      min-height: 140mm;
      box-sizing: border-box;
      position: relative;
      overflow: hidden;
      border: 2px solid #cbd5e1;
      border-radius: 10px;
      background: #ffffff;
      font-family: 'Inter', 'Segoe UI', Arial, sans-serif;
      page-break-inside: avoid;
    ">
      <!-- Top gradient background strip -->
      <div style="position:absolute;top:0;left:0;right:0;height:48px;background:linear-gradient(135deg,#1e3a5f 0%,#0891b2 60%,#06b6d4 100%);z-index:0;"></div>
      <!-- Decorative corner arc bottom-right -->
      <svg style="position:absolute;bottom:0;right:0;width:120px;height:70px;z-index:0;" viewBox="0 0 150 90" fill="none">
        <path d="M150 90 H0 C50 65 100 30 150 0 Z" fill="#0891b2" opacity="0.08"/>
        <path d="M150 90 H40 C75 68 115 38 150 12 Z" fill="#1e3a5f" opacity="0.07"/>
      </svg>

      <!-- HEADER -->
      <div style="position:relative;z-index:1;padding:8px 14px 6px;display:flex;justify-content:space-between;align-items:center;">
        <div style="display:flex;align-items:center;gap:10px;">
          <img src="${logoUrl}" style="width:36px;height:36px;object-fit:contain;border-radius:6px;background:#fff;padding:2px;" alt="Logo" crossorigin="anonymous" />
          <div>
            <div style="font-size:14px;font-weight:800;color:#ffffff;letter-spacing:0.3px;">Balaji Ortho Care Center</div>
            <div style="font-size:8px;color:#bae6fd;margin-top:1px;">Dr. S. S. Rathore (DMRT | BPT) &nbsp;|&nbsp; Khinwara, Raj. – 306502</div>
          </div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:18px;font-weight:900;color:#ffffff;letter-spacing:2px;line-height:1;">INVOICE</div>
          <div style="font-size:8px;color:#bae6fd;margin-top:2px;">${invoiceNo} &nbsp;|&nbsp; ${date}</div>
        </div>
      </div>

      <!-- BODY -->
      <div style="padding:8px 14px 8px;">

        <!-- Patient + Status row -->
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:7px;">
          <div>
            <div style="font-size:8px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.8px;font-weight:600;">Patient</div>
            <div style="font-size:13px;font-weight:800;color:#1e3a5f;margin-top:1px;">${patientName}</div>
            <div style="font-size:9px;color:#475569;font-weight:500;">Age: ${patientAge} &nbsp;|&nbsp; ${patientGender}</div>
          </div>
          <div style="background:${statusBg};border:1.5px solid ${statusColor};border-radius:6px;padding:4px 10px;text-align:center;">
            <div style="font-size:8px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.8px;">Status</div>
            <div style="font-size:12px;font-weight:800;color:${statusColor};">${bill.status}</div>
          </div>
        </div>

        <!-- Services Table -->
        <table style="width:100%;border-collapse:collapse;margin-bottom:5px;">
          <thead>
            <tr style="background:#f8fafc;border-top:2px solid #0891b2;border-bottom:1.5px solid #e2e8f0;">
              <th style="text-align:left;padding:4px 8px;color:#1e3a5f;font-weight:700;font-size:9px;width:24px;">#</th>
              <th style="text-align:left;padding:4px 8px;color:#1e3a5f;font-weight:700;font-size:9px;">Service / Description</th>
              <th style="text-align:right;padding:4px 8px;color:#1e3a5f;font-weight:700;font-size:9px;">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${serviceRows}
          </tbody>
          <tfoot>
            ${discountRow}
            <tr style="border-top:2px solid #0891b2;background:#f0f9ff;">
              <td colspan="2" style="padding:5px 8px;font-weight:800;color:#1e3a5f;font-size:11px;">Grand Total</td>
              <td style="padding:5px 8px;text-align:right;font-weight:900;color:#0891b2;font-size:13px;">₹${finalTotal.toLocaleString()}</td>
            </tr>
            <tr style="border-bottom:1px solid #e2e8f0;">
              <td colspan="2" style="padding:3px 8px;font-size:9.5px;color:#475569;">Paid &nbsp;<span style="color:#94a3b8;">(${paymentMode})</span></td>
              <td style="padding:3px 8px;text-align:right;font-size:9.5px;color:#16a34a;font-weight:700;">₹${amountPaid.toLocaleString()}</td>
            </tr>
            <tr>
              <td colspan="2" style="padding:3px 8px;font-size:9.5px;color:#dc2626;font-weight:700;">Due Amount</td>
              <td style="padding:3px 8px;text-align:right;font-size:10px;color:#dc2626;font-weight:800;">₹${dueAmount.toLocaleString()}</td>
            </tr>
          </tfoot>
        </table>

        ${bill.familyQr ? `<div style="display:flex;align-items:center;gap:10px;padding:6px 0"><img src="${bill.familyQr}" alt="Family Profile QR" style="width:96px;height:96px"/><div style="font-size:9px">Clinic Family Profile<br>Login required</div></div>` : ""}
        <!-- Footer -->
        <div style="display:flex;justify-content:space-between;align-items:center;border-top:1px solid #e2e8f0;padding-top:4px;margin-top:2px;">
          <span style="font-size:7.5px;color:#94a3b8;">📞 +91 8005707783 &nbsp;|&nbsp; Opp Govt Hospital, Bay Pass Road, Khinwara</span>
          <span style="font-size:7.5px;color:#0891b2;font-weight:600;">Thank you for your trust 🙏</span>
        </div>
      </div>
    </div>
  `;
}

async function printInvoice(bill: any) {
  const logoUrl = window.location.origin + "/images/logo.png";
  const win = window.open("", "_blank", "width=900,height=700");
  if (!win) return;
  try { bill = {...bill, familyQr:await QRCode.toDataURL("balajiclinic://family/"+String(bill.patient_id).replace(/^local_/,""),{width:180,margin:4})}; } catch {win.close();toast({title:"QR नहीं बना; दोबारा कोशिश करें",variant:"destructive"});return;}
  const invoiceHTML = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Invoice – ${(bill.patients as any)?.name || "Patient"}</title>
    <style>
      @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800;900&display=swap');
      * { margin: 0; padding: 0; box-sizing: border-box; }
      body { font-family: 'Inter', sans-serif; background: #f8fafc; }
      @page { size: A4 landscape; margin: 8mm; }
      @media print {
        body { -webkit-print-color-adjust: exact; print-color-adjust: exact; background: #fff; }
        .no-print { display: none; }
      }
      .page {
        width: 277mm;
        display: flex;
        flex-direction: row;
        gap: 6mm;
        padding: 0;
        margin: 0 auto;
      }
      .invoice-wrap { flex: 1; }
      .divider {
        width: 1px;
        background: repeating-linear-gradient(to bottom, #cbd5e1 0, #cbd5e1 5px, transparent 5px, transparent 10px);
        flex-shrink: 0;
      }
      .print-btn {
        display: block;
        margin: 8px auto 0;
        padding: 6px 18px;
        background: #0891b2;
        color: #fff;
        border: none;
        border-radius: 6px;
        font-size: 13px;
        font-weight: 700;
        cursor: pointer;
      }
    </style></head><body>
    <div class="no-print" style="text-align:center;padding:6px;">
      <button class="print-btn" onclick="window.print()">🖨️ Print A4 (2 Copies)</button>
      <span style="font-size:11px;color:#64748b;margin-left:10px;">A4 Landscape → 2 Patient Copies</span>
    </div>
    <div class="page">
      <div class="invoice-wrap">${buildInvoiceHTML(bill, logoUrl)}</div>
      <div class="divider"></div>
      <div class="invoice-wrap">${buildInvoiceHTML(bill, logoUrl)}</div>
    </div>
    <script>window.onload = function() { window.print(); };</script></body></html>`;
  writeReportDocument(win, invoiceHTML);
  win.document.close();
}

async function previewInvoice(bill: any) {
  const win=window.open('', '_blank', 'width=900,height=900');if(!win)return;
  try {
    const qr=await QRCode.toDataURL('balajiclinic://family/'+String(bill.patient_id).replace(/^local_/,''),{width:256,margin:4});
    writeReportDocument(win,invoiceTemplate(bill,bill.patients || {},{brandImage:invoiceBrand,qr,paymentQr:await getBase64Image(paymentQrAsset)}));win.document.close();
  }catch{win.close();toast({title:'PDF preview नहीं बना; फिर कोशिश करें',variant:'destructive'});}
}

async function getBase64Image(url: string): Promise<string> {
  const res = await fetch(url);
  const blob = await res.blob();
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });
}

async function generateAndUploadPDF(bill: any): Promise<string | null> { return null; /* PDFs remain on this PC. */ }

function BillingContent() {
  const location = useLocation();
  const navigate = useNavigate();
  const registeredPatient = location.state?.registeredPatient as DirectoryPatient | undefined;
  const { data: bills, isLoading } = useBills();
  const { data: patients } = usePatients();
  const { data: reportPatients } = usePatients(true);
  const { data: doctors = [] } = useDoctors();
  const addBill = useAddBill();
  const addFractureCase = useAddFractureCase();
  const updateBill = useUpdateBill();
  const deleteBill = useDeleteBill();
  const deleteBillAsync = deleteBill.mutateAsync;
  const updateBillStatus = updateBill.mutate;
  const { isAdmin } = useIsAdmin();
  const [drafts, setDrafts] = useState(readBillDrafts);
  const [activeDraft, setActiveDraft] = useState<{ key: string; id: string }>(() => ({ key: draftKey(), id: crypto.randomUUID() }));
  const [open, setOpen] = useState(() => location.state?.createBill === true);
  const [editOpen, setEditOpen] = useState(false);
  const [editingBill, setEditingBill] = useState<any>(null);

  const [selectedPatient, setSelectedPatient] = useState("");
  const [patientSearch, setPatientSearch] = useState("");
  const [services, setServices] = useState<ServiceItem[]>([{ name: "", amount: "" }]);
  const [amountPaid, setAmountPaid] = useState("");
  const [discountAmount, setDiscountAmount] = useState("");
  const [paymentMode, setPaymentMode] = useState("");
  // Doctor: default hamesha Dr. S. S. Rathore. Dusra doctor chune par hi bill par doctor fields jaate hain.
  const [doctorChoice, setDoctorChoice] = useState(DEFAULT_DOCTOR_VALUE);
  const [isSending, setIsSending] = useState(false);
  const creatingBill = useRef(false);
  const [billPage, setBillPage] = useState(1);
  const [collectTarget,setCollectTarget]=useState<any>(null);
  const BILLS_PER_PAGE = 50;
  const [rangeMode, setRangeMode] = useState("today");
  const [fromDate, setFromDate] = useState(toLocalDateInput(new Date()));
  const [toDate, setToDate] = useState(toLocalDateInput(new Date()));
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const navPatientConsumedRef = useRef<string>();
  const [draftError, setDraftError] = useState("");
  const [showDeleted, setShowDeleted] = useState(false);
  const currentDraftKey = draftKey();
  useEffect(() => { setDrafts(readBillDrafts(currentDraftKey)); }, [currentDraftKey]);
  useEffect(() => {
    if (!open || editingBill || !services.some(item => item.name.trim() || item.amount.trim())) return;
    try {
      saveBillDraft(activeDraft.key, { id: activeDraft.id, selectedPatient, patientSearch, services, amountPaid, discountAmount, paymentMode, doctorChoice });
      setDraftError("");
    } catch {
      setDraftError("अधूरा बिल सुरक्षित नहीं हो पाया। ऐप बंद करने से पहले बिल सेव करें।");
    }
  }, [open, activeDraft, editingBill, selectedPatient, patientSearch, services, amountPaid, discountAmount, paymentMode, doctorChoice]);

  const changeDraft = (draft: BillDraft, action: "delete" | "restore") => {
    try { setDrafts(changeBillDraft(draftKey(), draft.id, action)); }
    catch { setDraftError("Draft बदलना संभव नहीं हुआ।"); }
  };

  const restoreDraft = (draft: BillDraft) => {
    setActiveDraft({ key: draftKey(), id: draft.id });
    setSelectedPatient(draft.selectedPatient || "");
    setPatientSearch(draft.patientSearch || "");
    setServices(draft.services);
    setAmountPaid(draft.amountPaid || "");
    setDiscountAmount(draft.discountAmount || "");
    setPaymentMode(draft.paymentMode || "");
    setDoctorChoice(draft.doctorChoice || DEFAULT_DOCTOR_VALUE);
    setOpen(true);
  };

  useEffect(() => {
    if (!registeredPatient?.id || navPatientConsumedRef.current === location.key) return;
    navPatientConsumedRef.current = location.key;
    setActiveDraft({ key: draftKey(), id: crypto.randomUUID() });
    setSelectedPatient(registeredPatient.id);
    setPatientSearch("");
    setServices([{ name: "", amount: "" }]);
    setAmountPaid("");
    setDiscountAmount("");
    setPaymentMode("");
    setDoctorChoice(DEFAULT_DOCTOR_VALUE);
    setOpen(true);
  }, [location.key, registeredPatient]);


  const applyRangeMode = (mode: string) => {
    const today = new Date();
    setRangeMode(mode);
    if (mode === "today") {
      const iso = toLocalDateInput(today);
      setFromDate(iso);
      setToDate(iso);
    }
    if (mode === "month") {
      setFromDate(getMonthStart(today));
      setToDate(getMonthEnd(today));
    }
  };

  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [serviceFilter, setServiceFilter] = useState("");
  const editFromDashboard = new URLSearchParams(location.search).get("edit");
  const globalBillSearch = searchText(invoiceSearch);
  const serviceOptions = useMemo(() => [...new Set((bills || []).flatMap(bill => billServiceNames(bill.service)))].sort(), [bills]);
  const filteredBills = useMemo(() => (bills || []).filter((bill) => {
    const date = billDate(bill.created_at);
    const identifiers = [displayBillNumber(bill), ...legacyInvoiceNumbers(bill.id),
      bill.invoice_number ? `BILL-${String(bill.invoice_number).padStart(6, "0")}` : ""];
    return (globalBillSearch ? identifiers.some(id => searchText(id).includes(globalBillSearch)) : date >= fromDate && date <= toDate)
      && (!serviceFilter || billServiceNames(bill.service).includes(serviceFilter));
  }).slice().sort((a, b) => {
    const ta = a.created_at && !isNaN(new Date(a.created_at).getTime()) ? new Date(a.created_at).getTime() : 0;
    const tb = b.created_at && !isNaN(new Date(b.created_at).getTime()) ? new Date(b.created_at).getTime() : 0;
    return tb - ta;
  }), [bills, fromDate, toDate, globalBillSearch, serviceFilter]);

  const cashTally = useMemo(() => cashTallyForPeriod(bills || [], fromDate, toDate,reportPatients || []), [bills, reportPatients, fromDate, toDate]);
  const pageCount = Math.max(1, Math.ceil(filteredBills.length / BILLS_PER_PAGE));
  const currentPage = Math.min(billPage, pageCount);
  const visibleBills = useMemo(() => filteredBills.slice((currentPage - 1) * BILLS_PER_PAGE, currentPage * BILLS_PER_PAGE), [filteredBills, currentPage]);
  useEffect(() => { setBillPage(1); }, [fromDate, toDate, globalBillSearch, serviceFilter]);
  
  // Sort patient data once; searching or typing amounts must not repeatedly sort.
  const sortedPatients = useMemo(() => {
    const timestamp = (p: any) => Date.parse(p.created_at || "") || 0;
    return [...(patients || [])].sort((a, b) => timestamp(b) - timestamp(a));
  }, [patients]);
  useEffect(() => {
    if (!open || selectedPatient || patientSearch) return;
    const pendingId = pendingBillingRegistration();
    if (!pendingId) return;
    const patient = sortedPatients.find(p => normId(p.id) === pendingId);
    if (patient) setSelectedPatient(patient.id);
  }, [open, selectedPatient, patientSearch, sortedPatients]);

  const selectedOption = useMemo(() => {
    if (!selectedPatient) return undefined;
    const id = normId(selectedPatient);
    return sortedPatients.find(p => normId(p.id) === id) ??
      (id === normId(registeredPatient?.id) ? registeredPatient : undefined);
  }, [sortedPatients, selectedPatient, registeredPatient]);
  const filteredPatients = useMemo(() => {
    if (!patientSearch.trim()) return sortedPatients;
    const matching = new Set(filterPatients(sortedPatients, patientSearch, "", null).map(patient => patient.id));
    return sortedPatients.filter(patient => matching.has(patient.id));
  }, [sortedPatients, patientSearch]);
  const patientOptions = useMemo(() => {
    if (!selectedOption) return filteredPatients.slice(0, 50);
    return [selectedOption, ...filteredPatients.filter(p => normId(p.id) !== normId(selectedOption.id)).slice(0, 49)];
  }, [filteredPatients, selectedOption]);

  const olderDue = useMemo(() => {
    if (!selectedPatient) return 0;
    return (bills || []).filter(bill => normId(bill.patient_id) === normId(selectedPatient))
      .reduce((sum, bill) => sum + Math.round(billDue(bill) * 100), 0) / 100;
  }, [bills, selectedPatient]);

  const addServiceRow = () => setServices((prev) => [...prev, { name: "", amount: "" }]);
  const removeServiceRow = (idx: number) => setServices((prev) => prev.filter((_, i) => i !== idx));
  const updateService = (idx: number, field: keyof ServiceItem, value: string) => {
    // "name" field free-text hai ab — | aur : characters allow nahi karte kyunki
    // bill ka service string isi format me save hota hai: "naam:amount|naam:amount".
    const safeValue = field === "name" ? value.replace(/[|:]/g, "") : value;
    setServices((prev) => prev.map((s, i) => (i === idx ? { ...s, [field]: safeValue } : s)));
  };

  const totalAmount = Math.round(services.filter(s => s.name.trim() && s.amount.trim()).reduce((sum, s) => sum + lineTotal(s), 0) * 100) / 100;
  const xrayTotal = services
    .filter(s => s.name.trim() && s.amount.trim() && isXrayService(s.name))
    .reduce((sum, s) => sum + (lineTotal(s) || 0), 0);
  const selectedDoctor = doctorChoice === DEFAULT_DOCTOR_VALUE
    ? null
    : doctors.find((d) => normId(d.id) === doctorChoice) || null;
  const doctorOptions = doctors.filter((d) => d.is_active || normId(d.id) === doctorChoice);
  const paidNum = parseFloat(amountPaid) || 0;
  const discountNum = Number(discountAmount);
  const discountError = !Number.isFinite(discountNum) || discountNum < 0
    ? "सही डिस्काउंट राशि भरें।"
    : discountNum > totalAmount
      ? `डिस्काउंट कुल बिल ₹${totalAmount.toLocaleString("en-IN")} से ज़्यादा है।`
      : "";
  const dueAmount = Math.max(totalAmount - discountNum - paidNum, 0);

  const computeStatus = () => {
    if (paidNum >= (totalAmount - discountNum)) return "Paid";
    if (paidNum <= 0) return "Pending";
    return "Partial";
  };

  const handleDeleteBill = useCallback(
    async (bill: any) => {
      try {
        // Persist the delete locally first. Keep existing PDFs for audit/recovery;
        // network/storage cleanup must never precede the durable local commit.
        await deleteBillAsync({ id: bill.id, logData: bill });

        const { dismiss } = toast({
          title: "🗑️ Bill Deleted",
          description: (
            <div className="flex items-center gap-2">
              <span>Invoice deleted successfully</span>
            </div>
          ),
          duration: 10000,
        });
      } catch (err: any) {
        toast({ title: "Error", description: err.message, variant: "destructive" });
      }
    },
    [deleteBillAsync],
  );

  const handleNewBillOpenChange = (value: boolean) => {
    setOpen(value);
    if (value) {
      setActiveDraft({ key: draftKey(), id: crypto.randomUUID() });
      return;
    }
    setDrafts(readBillDrafts());
    setServices([{ name: "", amount: "" }]);
    setAmountPaid("");
    setDiscountAmount("");
    setSelectedPatient("");
    setSuggestions([]);
    setSugForRow(-1);
    setPaymentMode("");
    setPatientSearch("");
    setDoctorChoice(DEFAULT_DOCTOR_VALUE);
  };

  const [duplicateBill, setDuplicateBill] = useState<any>(null);
  const handleAdd = async (e?: React.FormEvent, allowDuplicate = false) => {
    e?.preventDefault();
    if (discountError) return;
    if (services.some(s => (s.name.trim() || s.amount.trim()) && (!s.name.trim() || !s.amount.trim()))) {
      toast({ title: 'हर service का नाम और रकम भरें', variant: 'destructive' }); return;
    }
    const validServices = services.filter((s) => s.name.trim() && s.amount.trim());
    if (validServices.some(s => !Number.isFinite(Number(s.amount)) || Number(s.amount) < 0 || !validQuantity(s) || !Number.isFinite(lineTotal(s))) || paidNum < 0) {
      toast({ title: 'रकम और discount जाँचें', variant: 'destructive' }); return;
    }
    const patientId = selectedOption?.id || selectedPatient;
    if (!patientId || validServices.length === 0) {
      toast({
        title: "Error",
        description: "Patient और कम से कम एक service ज़रूरी है",
        variant: "destructive",
      });
      return;
    }
    if (creatingBill.current) return;
    creatingBill.current = true;
    setIsSending(true);
    try {
      const serviceStr = billServiceString(validServices);
      const createdAt = new Date().toISOString();
      if (!allowDuplicate) {
        const { cacheGetAll } = await import("@/lib/offlineDb");
        const localBills = await cacheGetAll("billing");
        const signature = (service: string) => service.split("|").map(item => {
          const separator = item.lastIndexOf(":");
          if (separator < 0) return searchText(item);
          const rate = item.slice(separator + 1).trim();
          return searchText(item.slice(0, separator)) + ":" + (rate && Number.isFinite(Number(rate)) ? Number(rate) : rate);
        }).sort().join("|");
        const wanted = signature(serviceStr);
        const match = [...localBills, ...(bills || [])].find(bill => bill.status !== "Cancelled"
          && normId(bill.patient_id) === normId(patientId)
          && businessDate(bill.created_at) === businessDate(createdAt)
          && Number(bill.amount) === totalAmount && signature(bill.service || "") === wanted);
        if (match) {
          setDuplicateBill(match);
          return;
        }
      }
      const status = computeStatus();
      const result = await addBill.mutateAsync({
        patient_id: patientId,
        service: serviceStr,
        service_items: serviceDetails(validServices),
        amount: totalAmount,
        status,
        amount_paid: paidNum,
        payment_mode: paymentMode || null,
        discount: discountNum,
        // Doctor fields sirf dusre registered doctor par jaate hain (default doctor = koi change nahi).
        ...(selectedDoctor ? {
          doctor_id: selectedDoctor.id,
          doctor_name: selectedDoctor.name,
          doctor_commission_percent: Number(selectedDoctor.commission_percent ?? DEFAULT_COMMISSION_PERCENT),
        } : {}),
        // 🔒 FIX: created_at yahin lock karo — offline din/din-raat use hone
        // par bill agle din sync ho to bhi Supabase apna "now()" laga ke
        // aaj ki date na de de, isliye asli banaye jaane ka time bhejte hain.
        created_at: createdAt,
      } as any);

      toast({ title: "✅ Bill Saved", description: result.smsQueued ? "Bill aur SMS queue PC par save ho gaye" : "Bill saved. Valid mobile nahi hai, isliye SMS queue nahi hua." });
      if (result.removedPlasters) {
        toast({ title: "प्लास्टर Removed", description: "मरीज का प्लास्टर Active List से हट गया है। केस हिस्ट्री में है।" });
      } else if (result.plasterCheckUnavailable) {
        toast({ title: "बिल सेव है", description: "इस लॉगिन में Ortho Panel की अनुमति नहीं है। प्लास्टर की स्थिति Ortho Panel में जाँचें।" });
      }

      // Jo bhi items type kiye the, unhe catalog mein yaad kar lo
      try {
        learnServiceItems(validServices.map((s) => ({ name: s.name, amount: Number(s.amount) })));
      } catch {
        toast({ title: "बिल सेव है; सेवा रेट-लिस्ट सेव नहीं हो पाई", variant: "destructive" });
      }

      // ── Auto OrthoPanel: bill mein plaster ho to fracture case auto-add ──
      const plasterService = validServices.find(s => ['cast', 'slab'].includes(billCareCategory(s.name)));
      if (plasterService && !result.removedPlasters) {
        try {
          const { cacheGetAll } = await import("@/lib/offlineDb");
          const existingCases = await cacheGetAll("fracture_cases");
          const alreadyExists = existingCases.some(
            (c: any) => normId(c.patient_id) === normId(patientId) && c.plaster_status === "Active"
          );
          if (!alreadyExists) {
            const today = businessDate();
            const nextFollowup = businessDate(Date.now() + 7 * 24 * 60 * 60 * 1000);
            await addFractureCase.mutateAsync({
              patient_id: patientId,
              patient_type: "fracture",
              body_part: "Unknown",
              side: null,
              fracture_type: "Unknown",
              plaster_type: plasterService.name,
              plaster_date: today,
              followup_days: 7,
              next_followup_date: nextFollowup,
              plaster_status: "Active",
              doctor_notes: `Auto-added from billing: ${plasterService.name}`,
            } as any);
            toast({
              title: "🦴 OrthoPanel mein add ho gaya",
              description: `${plasterService.name} — patient ka active case ban gaya`,
              duration: 4000,
            });
          }
        } catch (e: any) {
          // silently fail — billing save to ho gayi
        }
      }

      // ✅ FIX: PDF auto-generate nahi karo — white screen aati thi
      // PDF sirf tab generate hogi jab user manually PDF/WhatsApp button dabaye

      finishBillingRegistration(patientId);
      setSelectedPatient("");
      try {
        setDrafts(changeBillDraft(activeDraft.key, activeDraft.id, "complete"));
      } catch {
        toast({ title: "बिल सेव है। Draft सूची को अपडेट नहीं कर पाए।", variant: "destructive" });
      }
      setServices([{ name: "", amount: "" }]);
      setAmountPaid("");
      setDiscountAmount("");
      setPaymentMode("");
      setDoctorChoice(DEFAULT_DOCTOR_VALUE);
      setOpen(false);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      creatingBill.current = false;
      setIsSending(false);
    }
  };

  const handleResendWhatsApp = useCallback(async (bill: any) => {
    const desktop = (window as any).electron?.whatsapp;
    if (desktop) {
      try {await desktop.enqueue(bill.id);toast({title:"QR वाला bill PDF WhatsApp queue में सेव है",description:"WhatsApp page में QR scan करके जोड़ें।"});}
      catch(e:any){toast({title:"WhatsApp queue",description:e.message,variant:"destructive"});}
      return;
    }
    const patient = bill.patients as any;
    const mobile = patient?.mobile || "";
    const patientName = patient?.name || "Patient";
    if (!mobile) {
      toast({
        title: "Error",
        description: "Patient का mobile number नहीं है",
        variant: "destructive",
      });
      return;
    }

    toast({ title: "WhatsApp खोल रहे हैं", description: "PDF cloud पर upload नहीं होगी" });
    const freshPdfUrl = await generateAndUploadPDF(bill);
    const msg = getWhatsAppBillMessage(
      patientName,
      netBillAmount(bill),
      Number((bill as any).amount_paid || 0),
      invoiceNumber(bill.id),
      safeDate(bill.created_at),
      freshPdfUrl || null,
    );
    openWhatsAppWeb(mobile, msg);
  }, []);

  const handleEdit = useCallback((bill: any) => {
    setEditingBill(bill);
    setServices(billEditServices(bill));
    setAmountPaid(String((bill as any).amount_paid || 0));
    setDiscountAmount(String((bill as any).discount || ""));
    setPaymentMode((bill as any).payment_mode || "");
    setDoctorChoice(bill.doctor_id ? normId(bill.doctor_id) : DEFAULT_DOCTOR_VALUE);
    setEditOpen(true);
  }, []);

  useEffect(() => {
    if (!editFromDashboard) return;
    const bill = bills?.find(item => normId(item.id) === normId(editFromDashboard));
    if (bill) {
      handleEdit(bill);
      navigate("/billing", { replace: true });
    }
  }, [editFromDashboard, bills, handleEdit, navigate]);

  const [editReason, setEditReason] = useState("");
  const handleEditSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBill || discountError) return;
    if (!editReason.trim()) { toast({ title: "बिल बदलने का कारण लिखें", variant: "destructive" }); return; }
    if (services.some(s => (s.name.trim() || s.amount.trim()) && (!s.name.trim() || !s.amount.trim()))) {
      toast({ title: 'हर service का नाम और रकम भरें', variant: 'destructive' }); return;
    }
    const validServices = services.filter((s) => s.name.trim() && s.amount.trim());
    if (validServices.some(s => !Number.isFinite(Number(s.amount)) || Number(s.amount) < 0 || !validQuantity(s) || !Number.isFinite(lineTotal(s))) || paidNum < 0) {
      toast({ title: 'रकम और discount जाँचें', variant: 'destructive' }); return;
    }
    if (validServices.length === 0) {
      toast({
        title: "Error",
        description: "कम से कम एक service ज़रूरी है",
        variant: "destructive",
      });
      return;
    }
    setIsSending(true);
    try {
      const serviceStr = billServiceString(validServices);
      const status = computeStatus();
      await updateBill.mutateAsync({
        id: editingBill.id,
        expected_paid: Number(editingBill.amount_paid || 0),
        audit_reason: editReason.trim(),
        service: serviceStr,
        service_items: serviceDetails(validServices),
        amount: totalAmount,
        status,
        amount_paid: paidNum,
        payment_mode: paymentMode || null,
        discount: discountNum,
        ...(doctorChoice !== (editingBill.doctor_id ? normId(editingBill.doctor_id) : DEFAULT_DOCTOR_VALUE)
          ? (selectedDoctor
              ? {
                  doctor_id: selectedDoctor.id,
                  doctor_name: selectedDoctor.name,
                  doctor_commission_percent: Number(selectedDoctor.commission_percent ?? DEFAULT_COMMISSION_PERCENT),
                }
              : { doctor_id: null, doctor_name: null, doctor_commission_percent: null })
          : {}),
      } as any);

      const updatedBill = {
        ...editingBill,
        service: serviceStr,
        amount: totalAmount,
        status,
        amount_paid: paidNum,
        payment_mode: paymentMode,
        discount: discountNum,
      };
      // ✅ FIX: Edit save pe bhi PDF auto-generate nahi — white screen aati thi
      // PDF sirf manual button se generate hogi

      const patient = editingBill.patients as any;
      const mobile = patient?.mobile || "";
      const patientName = patient?.name || "Patient";

      let whatsappQueued = false;
      const desktopWhatsApp = (window as any).electron?.whatsapp;
      if (mobile && desktopWhatsApp) {
        try {await desktopWhatsApp.enqueue(editingBill.id);whatsappQueued=true;}
        catch(e:any){toast({title:"बिल सेव है; WhatsApp queue जाँचें",description:e.message,variant:"destructive"});}
      } else if (mobile) {
        const msg = getWhatsAppBillMessage(
          patientName,
          Math.max(totalAmount - discountNum, 0),
          paidNum,
          invoiceNumber(editingBill.id),
          safeDate(editingBill.created_at),
          (updatedBill as any).invoice_pdf_url || null,
        );
        openWhatsAppWeb(mobile, msg);
      }

      toast({ title: "Bill updated", description: whatsappQueued ? "QR वाला PDF WhatsApp queue में सेव है।" : "Bill सेव है। WhatsApp स्थिति अलग से जाँचें।" });
      setEditOpen(false);
      setEditingBill(null);
      setEditReason("");
      setServices([{ name: "", amount: "" }]);
      setAmountPaid("");
      setDiscountAmount("");
      setPaymentMode("");
      setDoctorChoice(DEFAULT_DOCTOR_VALUE);
    } catch (err: any) {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    } finally {
      setIsSending(false);
    }
  };

  const exportToExcel = () => {
    if (filteredBills.length === 0) {
      toast({
        title: "No data",
        description: "कोई bill data नहीं है export करने के लिए",
        variant: "destructive",
      });
      return;
    }
    const data = filteredBills.map((bill) => {
      const patient = bill.patients as any;
      const displayService = bill.service.includes("|")
        ? bill.service
            .split("|")
            .map((s: string) => s.split(":")[0].trim())
            .join(", ")
        : bill.service;
      return {
        "Patient Name": patient?.name || "",
        Mobile: patient?.mobile || "",
        "Village/Address": patient?.address || "",
        Service: displayService,
        "Invoice Number": displayBillNumber(bill),
        "Amount (₹)": Number(bill.amount),
        "Discount (₹)": Number(bill.discount || 0),
        "Net Amount (₹)": netBillAmount(bill),
        "Paid (₹)": Number((bill as any).amount_paid || 0),
        "Due (₹)": Math.max(netBillAmount(bill) - Number((bill as any).amount_paid || 0), 0),
        "Payment Mode": (bill as any).payment_mode || "",
        Status: bill.status,
        Date: safeDate(bill.created_at),
      };
    });
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Patient Bills");
    XLSX.writeFile(wb, `Patient_Bills_${businessDate()}.xlsx`);
    toast({ title: "Exported!", description: "Excel file download हो गई" });
  };

  const paidInputRef = useRef<HTMLInputElement | null>(null);
  const serviceNameRefs = useRef<(HTMLInputElement | null)[]>([]);
  const serviceAmountRefs = useRef<(HTMLInputElement | null)[]>([]);
  const billFormRef = useRef<HTMLFormElement | null>(null);

  const focusServiceName = (idx: number) => {
    requestAnimationFrame(() => serviceNameRefs.current[idx]?.focus());
  };

  // ── Service catalog autocomplete state ──
  const [suggestions, setSuggestions] = useState<{ name: string; rate: number }[]>([]);
  const [activeSugIdx, setActiveSugIdx] = useState(-1);
  const [sugForRow, setSugForRow] = useState<number>(-1);

  // The catalog only changes between bill dialogs, not on every keystroke.
  const serviceCatalog = useMemo(() => (open || editOpen)
    ? getServiceCatalog().map(item => ({ ...item, searchKey: serviceSearchKey(item.name) }))
    : [], [open, editOpen]);

  const showSuggestions = (query: string, idx: number) => {
    if (!query.trim()) { setSuggestions([]); setSugForRow(-1); return; }
    const q = serviceSearchKey(query);
    const matched = serviceCatalog
      .filter((c) => c.searchKey.includes(q))
      .sort((a, b) => a.searchKey.indexOf(q) - b.searchKey.indexOf(q))
      .slice(0, 6);
    setSuggestions(matched);
    setSugForRow(idx);
    setActiveSugIdx(matched.length > 0 ? 0 : -1);
  };

  const applySuggestion = (item: { name: string; rate: number }, idx: number) => {
    updateService(idx, "name", item.name);
    updateService(idx, "amount", String(item.rate));
    setSuggestions([]); setSugForRow(-1); setActiveSugIdx(-1);
    // Choosing a saved product fills its price and moves straight to the next product.
    if (idx === services.length - 1) addServiceRow();
    focusServiceName(idx + 1);
  };

  const handleServiceNameKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, idx: number) => {
    if (e.nativeEvent.isComposing) return;
    // Agar suggestions khule hain to arrow/enter unhe handle kare
    if (suggestions.length > 0 && sugForRow === idx) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveSugIdx((p) => Math.min(p + 1, suggestions.length - 1));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveSugIdx((p) => Math.max(p - 1, 0));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const pick = activeSugIdx >= 0 ? suggestions[activeSugIdx] : suggestions[0];
        if (pick) { applySuggestion(pick, idx); return; }
      }
      if (e.key === "Escape") {
        setSuggestions([]); setSugForRow(-1); return;
      }
    }
    // No suggestions — Enter moves to amount
    if (e.key === "Enter") {
      e.preventDefault();
      setSuggestions([]); setSugForRow(-1);
      if (!services[idx].name.trim() && !services[idx].amount.trim()) {
        paidInputRef.current?.focus();
      } else {
        serviceAmountRefs.current[idx]?.focus();
      }
    }
  };

  const handleServiceAmountKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, idx: number) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const isLastRow = idx === services.length - 1;
    const current = services[idx];
    if (isLastRow) {
      if (!current.name && !current.amount) {
        paidInputRef.current?.focus();
        return;
      }
      if (!current.name.trim() || !current.amount.trim() || !Number.isFinite(Number(current.amount)) || Number(current.amount) < 0) return;
      addServiceRow();
      focusServiceName(idx + 1);
    } else {
      serviceNameRefs.current[idx + 1]?.focus();
    }
  };

  const renderDoctorSelect = () => (
    <div className="space-y-1">
      <Label className="text-xs">👨‍⚕️ Doctor</Label>
      <Select value={doctorChoice} onValueChange={setDoctorChoice}>
        <SelectTrigger className="h-9">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_DOCTOR_VALUE}>{DEFAULT_DOCTOR_NAME} (Default)</SelectItem>
          {doctorOptions.map((d) => (
            <SelectItem key={d.id} value={normId(d.id)}>
              {d.name} — X-Ray {d.commission_percent}%
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {selectedDoctor && (
        <p className="text-[11px] text-muted-foreground">
          {xrayTotal > 0
            ? `X-Ray ₹${xrayTotal.toLocaleString()} → ${selectedDoctor.name} का commission ₹${(Math.round(xrayTotal * Number(selectedDoctor.commission_percent ?? DEFAULT_COMMISSION_PERCENT)) / 100).toLocaleString()}`
            : "Bill में X-Ray service जुड़ने पर commission बनेगा"}
        </p>
      )}
    </div>
  );

  const renderServiceForm = () => (
    <div className="space-y-2">
      <Label>Services / Products</Label>
      <p className="text-xs text-muted-foreground">नाम लिखें → ↑↓ से चुनें → Enter से रेट भरें और अगली सेवा जोड़ें। खाली सेवा पर Enter से Payment पर जाएँ।</p>
      <div className="space-y-2 max-h-48 overflow-y-auto">
        {services.map((s, idx) => (
          <div key={idx} className="flex gap-2 items-start">
            <div className="relative flex-1">
              <Input
                ref={(el) => (serviceNameRefs.current[idx] = el)}
                placeholder="Item/Service type karo..."
                className="h-9 w-full"
                value={s.name}
                aria-label={`Service ${idx + 1} name`}
                autoComplete="off"
                onChange={(e) => {
                  updateService(idx, "name", e.target.value);
                  showSuggestions(e.target.value, idx);
                }}
                onKeyDown={(e) => handleServiceNameKeyDown(e, idx)}
                onFocus={() => showSuggestions(s.name, idx)}
                onBlur={() => { setSuggestions([]); setSugForRow(-1); }}
              />
              {/* Suggestion dropdown */}
              {sugForRow === idx && suggestions.length > 0 && (
                <div style={{
                  position: "relative", zIndex: 10,
                  background: "#fff", border: "1.5px solid #1e57b0",
                  borderRadius: "8px", boxShadow: "0 4px 16px rgba(30,87,176,0.12)",
                  marginTop: "2px", overflow: "hidden",
                }}>
                  {suggestions.map((sug, si) => (
                    <div
                      key={sug.name}
                      onMouseDown={(e) => { e.preventDefault(); applySuggestion(sug, idx); }}
                      style={{
                        padding: "8px 12px",
                        cursor: "pointer",
                        display: "flex", justifyContent: "space-between", alignItems: "center",
                        background: si === activeSugIdx ? "#e8f0fe" : "transparent",
                        fontSize: "13px",
                      }}
                      onMouseEnter={() => setActiveSugIdx(si)}
                    >
                      <span style={{ color: "#1a2a4a", fontWeight: si === activeSugIdx ? 600 : 400 }}>
                        {sug.name}
                      </span>
                      <span style={{ color: "#1e57b0", fontWeight: 700, fontSize: "12px" }}>
                        ₹{sug.rate}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <Input
              type="number" min="1" step="1"
              aria-label={`Service ${idx + 1} quantity`}
              title="मात्रा"
              className="w-16 h-9"
              value={s.quantity ?? "1"}
              onChange={e => updateService(idx, "quantity", e.target.value)}
            />
            <Input
              ref={(el) => (serviceAmountRefs.current[idx] = el)}
              type="number" min="0" step="0.01"
              aria-label={`Service ${idx + 1} rate`}
              placeholder="₹"
              className="w-24 h-9"
              value={s.amount}
              onChange={(e) => updateService(idx, "amount", e.target.value)}
              onKeyDown={(e) => handleServiceAmountKeyDown(e, idx)}
            />
            <span className="min-w-16 pt-2 text-right text-xs">₹{(lineTotal(s) || 0).toLocaleString("en-IN")}</span>
            {services.length > 1 && (
              <Button type="button" variant="ghost" size="icon"
                className="h-8 w-8 text-destructive mt-0.5"
                onClick={() => removeServiceRow(idx)}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            )}
          </div>
        ))}
      </div>
      <Button type="button" variant="outline" size="sm"
        onClick={() => { addServiceRow(); focusServiceName(services.length); }}
        className="h-7 text-xs gap-1 w-full"
      >
        <Plus className="h-3 w-3" /> Add Service
      </Button>
    </div>
  );

  const renderPaymentSection = () => (
    <div className="space-y-3">
      <div className="flex justify-between items-center p-3 bg-muted/50 rounded-lg">
        <span className="text-sm font-medium">Total Amount</span>
        <span className="text-lg font-bold text-primary">₹{totalAmount.toLocaleString()}</span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label className="text-xs">Payment Mode</Label>
          <Select value={paymentMode} onValueChange={setPaymentMode}>
            <SelectTrigger className="h-9">
              <SelectValue placeholder="Select" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Cash">Cash</SelectItem>
              <SelectItem value="UPI">UPI</SelectItem>
              <SelectItem value="Card">Card</SelectItem>
              <SelectItem value="Online">Online</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Amount Paid (₹)</Label>
          <Input
            type="number"
            placeholder="0"
            className="h-9"
            ref={paidInputRef}
            min="0" step="0.01"
            value={amountPaid}
            onChange={(e) => setAmountPaid(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="bill-discount" className="text-xs">🎁 Discount (₹)</Label>
          <Input
            id="bill-discount"
            type="number"
            placeholder="0"
            className="h-9 border-yellow-400 focus:ring-yellow-400"
            min="0" step="0.01"
            max={Number.isFinite(totalAmount) ? Math.max(totalAmount, 0) : undefined}
            aria-invalid={!!discountError}
            aria-describedby={discountError ? "bill-discount-error" : undefined}
            value={discountAmount}
            onChange={(e) => setDiscountAmount(e.target.value)}
          />
          {discountError && <p id="bill-discount-error" role="alert" className="text-xs text-destructive">{discountError}</p>}
        </div>
      </div>
      <div className="flex justify-between text-sm"><span>छूट के बाद देय राशि</span><strong>{discountError ? "—" : `₹${Math.max(totalAmount - discountNum, 0).toLocaleString("en-IN")}`}</strong></div>
      <div className="flex justify-between items-center p-2 rounded-lg border border-dashed">
        <span className="text-xs font-medium text-muted-foreground">Due Amount</span>
        <span
          className={cn("text-sm font-bold", dueAmount > 0 ? "text-destructive" : "text-success")}
        >
          {discountError ? "—" : `₹${dueAmount.toLocaleString("en-IN")}`}
        </span>
      </div>
    </div>
  );

  // A draft edit must not rebuild every row's Select/Dialog/action controls.
  const billRows = useMemo(() => {
    return visibleBills.map((bill) => {
                      const patient = bill.patients as any;
                      const displayService = bill.service.includes("|")
                        ? bill.service
                            .split("|")
                            .map((s: string) => s.split(":")[0].trim())
                            .join(", ")
                        : bill.service;
                      const paid = Number((bill as any).amount_paid || 0);
                      const due = Math.max(netBillAmount(bill) - paid, 0);
                      return (
                        <tr key={bill.id} className="border-b last:border-0 hover:bg-muted/30">
                          <td className="py-3 font-medium">
                            {patient?.name}
                            {/* 🆕 FIX: list me bhi pata chale ki bill edit hua hai ya nahi — */}
                            {(bill as any).updated_at && (bill as any).updated_at !== bill.created_at && (
                              <span className="block text-[10px] font-normal text-muted-foreground">
                                Edited: {safeDate((bill as any).updated_at)}
                              </span>
                            )}
                          </td>
                          <td className="py-3 hidden sm:table-cell text-muted-foreground text-xs">
                            {displayService}
                          </td>
                          <td className="py-3 text-right font-medium">
                            ₹{Number(bill.amount).toLocaleString()}
                          </td>
                          <td className="py-3 text-right hidden sm:table-cell text-success font-medium">
                            ₹{paid.toLocaleString()}
                          </td>
                          <td className="py-3 text-right hidden sm:table-cell text-destructive font-medium">
                            {due > 0 ? `₹${due.toLocaleString()}` : "—"}
                          </td>
                          <td className="py-3 text-center">
                            <span className={cn("rounded px-2 py-1 text-xs",statusStyle[bill.status]||"")}>{bill.status}</span>
                            {due>0 && <Button type="button" size="sm" variant="outline" onClick={()=>setCollectTarget(bill)}>भुगतान जमा</Button>}

                          </td>
                          <td className="py-3 text-right">
                            <div className="flex justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={() => {const bridge=(window as any).electron?.whatsapp;if(bridge)void bridge.pdf(bill.id,false).catch((e:any)=>toast({title:e.message,variant:"destructive"}));else void previewInvoice(bill);}}
                                title="Preview Invoice"
                              >
                                <Eye className="h-3 w-3" />
                              </Button>
                              {(window as any).electron?.whatsapp && <Button variant="ghost" size="icon" className="h-7 w-7" title="Download QR Bill PDF" onClick={() => void (window as any).electron.whatsapp.pdf(bill.id,true).catch((e:any)=>toast({title:e.message,variant:"destructive"}))}><Download className="h-3 w-3"/></Button>}
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={() => handleEdit(bill)}
                                title="Edit Bill"
                              >
                                <Pencil className="h-3 w-3" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={() => printInvoice(bill)}
                                title="Print"
                              >
                                <Printer className="h-3 w-3" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-success"
                                onClick={() => handleResendWhatsApp(bill)}
                                title="Resend WhatsApp"
                              >
                                <MessageCircle className="h-3 w-3" />
                              </Button>
                              {bill.status !== "Paid" && patient?.mobile && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7 text-warning"
                                  title="Payment Reminder"
                                  onClick={() => {
                                    const due = Math.max(netBillAmount(bill) - paid, 0);
                                    const msg = getWhatsAppReminderMessage(
                                      patient?.name || "",
                                      netBillAmount(bill),
                                      paid,
                                      due,
                                    );
                                    openWhatsAppWeb(patient?.mobile || "", msg);
                                  }}
                                >
                                  <Send className="h-3 w-3" />
                                </Button>
                              )}
                              {isAdmin && (
                                <AlertDialog>
                                  <AlertDialogTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="h-7 w-7 text-destructive"
                                      title="Delete Bill"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </Button>
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>
                                        Are you sure you want to delete this invoice?
                                      </AlertDialogTitle>
                                      <AlertDialogDescription>
                                        {patient?.name} का invoice (₹
                                        {Number(bill.amount).toLocaleString()}) हटाया जाएगा। जमा इतिहास वाले bill को Refund / Cancel करें। PDF सुरक्षित रहेगी।
                                      </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                                      <AlertDialogAction
                                        onClick={() => handleDeleteBill(bill)}
                                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                      >
                                        Delete Invoice
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    });
  }, [visibleBills, isAdmin, updateBillStatus, handleEdit, handleDeleteBill, handleResendWhatsApp]);

  return (
      <div className="space-y-6 page-enter">
        {collectTarget && <CollectPayment bill={collectTarget} initiallyOpen onClose={()=>setCollectTarget(null)}/>}
        {drafts.length > 0 && <div className="space-y-2 rounded border p-3">
          <p className="font-medium">अधूरे बिल</p>
          {drafts.filter(draft => !draft.deletedAt || showDeleted).map(draft => <div key={draft.id} className="flex flex-wrap items-center gap-2">
            <span className="text-sm">{sortedPatients.find(patient => normId(patient.id) === normId(draft.selectedPatient))?.name || draft.patientSearch || "मरीज चुना नहीं"} · {safeDate(draft.savedAt)}</span>
            {draft.deletedAt
              ? <Button variant="outline" size="sm" onClick={() => changeDraft(draft, "restore")}>वापस लाएँ</Button>
              : <><Button variant="outline" size="sm" onClick={() => restoreDraft(draft)}>Draft खोलें</Button>
                <Button variant="ghost" size="sm" onClick={() => changeDraft(draft, "delete")}>Draft हटाएँ</Button></>}
          </div>)}
          {drafts.some(draft => draft.deletedAt) && <Button variant="ghost" size="sm" onClick={() => setShowDeleted(value => !value)}>{showDeleted ? "हटाए Draft छिपाएँ" : "हाल में हटाए गए Drafts"}</Button>}
        </div>}
        {draftError && <p role="alert">{draftError}</p>}
        <AlertDialog open={!!duplicateBill} onOpenChange={value => { if (!value) setDuplicateBill(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>ऐसा बिल आज पहले से बना है</AlertDialogTitle>
              <AlertDialogDescription>{duplicateBill && `${displayBillNumber(duplicateBill)} · ${safeDate(duplicateBill.created_at)} · ₹${Number(duplicateBill.amount).toLocaleString("en-IN")}`}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>बिल पर लौटें</AlertDialogCancel>
              <Button variant="outline" onClick={() => {
                setInvoiceSearch(displayBillNumber(duplicateBill));
                setServiceFilter("");
                setDuplicateBill(null);
                handleNewBillOpenChange(false);
              }}>पुराना बिल देखें</Button>
              <AlertDialogAction onClick={() => void handleAdd(undefined, true)}>फिर भी नया बिल बनाएँ</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div style={{
            background: "linear-gradient(135deg, #0d2351 0%, #1e57b0 55%, #0e7c4a 100%)",
            borderRadius: "18px", padding: "22px 24px",
            display: "flex", alignItems: "center", gap: "16px",
            boxShadow: "0 8px 32px rgba(13,35,81,0.28)",
            flex: 1,
          }}>
            <div style={{
              width: "54px", height: "54px", borderRadius: "14px",
              background: "rgba(255,255,255,0.18)", backdropFilter: "blur(8px)",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: "28px", flexShrink: 0,
            }}>💰</div>
            <div>
              <h1 style={{ fontSize: "22px", fontWeight: 800, color: "white", margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif" }}>Billing</h1>
              <p style={{ fontSize: "13px", color: "rgba(255,255,255,0.75)", margin: 0 }}>Patient billing, payments and receipts</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" className="gap-2" onClick={exportToExcel}>
              <Download className="h-4 w-4" /> Excel Export
            </Button>
            <Dialog
              open={open}
              onOpenChange={handleNewBillOpenChange}
            >
              <DialogTrigger asChild>
                <Button className="gap-2">
                  <Plus className="h-4 w-4" />
                  New Bill
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-lg">
                <DialogHeader>
                  <DialogTitle className="font-heading">New Bill</DialogTitle>
                </DialogHeader>
                <form ref={billFormRef} onSubmit={handleAdd} className="space-y-4">
                  <div className="space-y-2">
                    <Label>Patient (नाम, मोबाइल या BAOR नंबर)</Label>
                    <Input
                      placeholder="🔍 Type name or mobile number..."
                      value={patientSearch}
                      aria-label="मरीज का नाम, मोबाइल या BAOR नंबर"
                      onChange={e => {
                        setPatientSearch(e.target.value);
                        if (e.target.value.trim() && selectedOption && !filterPatients([selectedOption], e.target.value, "", null).length) setSelectedPatient("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const top = patientSearch.trim()
                            ? filteredPatients.find(p => p.id === selectedOption?.id) || filteredPatients[0]
                            : patientOptions[0];
                          if (top) {
                            setSelectedPatient(top.id);
                            focusServiceName(0);
                          }
                        }
                      }}
                      className="mb-2"
                    />
                    <Select value={normId(selectedPatient)} onValueChange={value => { if (value) setSelectedPatient(value); }}>
                      <SelectTrigger>
                        <SelectValue placeholder="Select patient">{selectedOption ? billingPatientLabel(selectedOption) : "Select patient"}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {patientOptions.map((p) => (
                          <SelectItem key={p.id} value={normId(p.id)}>
                            {billingPatientLabel(p)}
                          </SelectItem>
                        ))}
                        {patientOptions.length === 0 && (
                          <div className="px-3 py-2 text-xs text-muted-foreground">
                            No patients found
                          </div>
                        )}
                      </SelectContent>
                    </Select>
                    {filteredPatients.length > 50 && <p className="text-xs text-muted-foreground">{filteredPatients.length} मरीज मिले। पहले 50 दिख रहे हैं; सही मरीज के लिए नाम या मोबाइल लिखें।</p>}
                  </div>
                  {olderDue > 0 && <div className="flex items-center justify-between gap-2 rounded border border-warning/40 p-2 text-sm">
                    <span>पुराना बकाया ₹{olderDue.toLocaleString("en-IN")}</span>
                    <Button type="button" size="sm" variant="outline" onClick={() => navigate("/due-amount?patient=" + encodeURIComponent(normId(selectedPatient)))}>बकाया देखें</Button>
                  </div>}
                  {renderDoctorSelect()}
                  {renderServiceForm()}
                  {renderPaymentSection()}
                  <Button
                    type="submit"
                    data-diagnostic-action="save-bill"
                    className="w-full"
                    disabled={addBill.isPending || isSending || !!discountError}
                  >
                    {isSending
                      ? "Saving..."
                      : addBill.isPending
                        ? "Creating..."
                        : "💾 Save Bill"}
                  </Button>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        <Card className="border-primary/20">
          <CardHeader className="pb-3">
            <CardTitle className="font-heading text-base flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-primary" />
              Cash Tally / Date Wise Billing
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid md:grid-cols-4 gap-3 items-end">
              <div className="space-y-1">
                <Label className="text-xs">Filter</Label>
                <Select value={rangeMode} onValueChange={applyRangeMode}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="today">Aaj ki date</SelectItem>
                    <SelectItem value="month">Is month</SelectItem>
                    <SelectItem value="custom">Custom date</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">From Date</Label>
                <Input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setRangeMode("custom");
                    setFromDate(e.target.value);
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">To Date</Label>
                <Input
                  type="date"
                  value={toDate}
                  onChange={(e) => {
                    setRangeMode("custom");
                    setToDate(e.target.value);
                  }}
                />
              </div>
              <div className="rounded-lg bg-muted/40 p-3 text-sm">
                <p className="text-xs text-muted-foreground">Bills count</p>
                <p className="font-bold text-primary">{filteredBills.length}</p>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-lg bg-primary/10 p-3">
                <p className="text-xs text-muted-foreground">Total Amount</p>
                <b className="text-primary">₹{cashTally.total.toLocaleString()}</b><p>छूट ₹{cashTally.discount.toLocaleString()} · Net ₹{cashTally.net.toLocaleString()}</p>
              </div>
              <div className="rounded-lg bg-success/10 p-3">
                <p className="text-xs text-muted-foreground">इस अवधि में जमा / Received</p>
                <b className="text-success">₹{cashTally.received.toLocaleString()}</b>
                <p className="text-xs text-muted-foreground">पुराने बिलों का जमा बकाया शामिल: ₹{cashTally.previousDueReceived.toLocaleString()}</p>
              </div>
              <div className="rounded-lg bg-warning/10 p-3">
                <p className="text-xs text-muted-foreground">Baki / Due</p>
                <b className="text-warning">₹{cashTally.pending.toLocaleString()}</b>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Edit Bill Dialog */}
        <Dialog
          open={editOpen}
          onOpenChange={(v) => {
            setEditOpen(v);
            if (!v) {
              setEditingBill(null);
              setEditReason("");
              setServices([{ name: "", amount: "" }]);
              setAmountPaid("");
              setPaymentMode("");
              setDoctorChoice(DEFAULT_DOCTOR_VALUE);
            }
          }}
        >
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle className="font-heading">Edit Bill</DialogTitle>
              {/* 🆕 FIX: pehle edit hone ka pata hi nahi chalta tha. billing
                  table me updated_at column pehle se hai (DB trigger khud
                  update karta hai) — bas UI me dikha nahi rahe the. */}
              {editingBill && (editingBill as any).updated_at && (editingBill as any).updated_at !== editingBill.created_at && (
                <p className="text-xs text-muted-foreground -mt-1">
                  Last edited: {safeDate((editingBill as any).updated_at)}
                </p>
              )}
            </DialogHeader>
            <form ref={billFormRef} onSubmit={handleEditSave} className="space-y-4">
              <div className="p-3 bg-muted/50 rounded-lg">
                <p className="text-sm font-medium">
                  Patient:{" "}
                  <span className="text-primary">{(editingBill?.patients as any)?.name}</span>
                </p>
              </div>
              {renderDoctorSelect()}
              {renderServiceForm()}<div className="space-y-1"><Label htmlFor="bill-edit-reason">बिल बदलने का कारण *</Label><Input id="bill-edit-reason" value={editReason} onChange={e => setEditReason(e.target.value)} required placeholder="जैसे गलत रेट सुधारना" /></div>
              {renderPaymentSection()}
              {editingBill && <table className="w-full text-sm">
                <caption className="text-left font-medium">सेव करने से पहले बदलाव</caption>
                <thead><tr><th scope="col">रकम</th><th scope="col">पहले</th><th scope="col">अब</th></tr></thead>
                <tbody>{[
                  ["बिल राशि", Number(editingBill.amount), totalAmount],
                  ["छूट", Number(editingBill.discount || 0), discountNum],
                  ["जमा", Number(editingBill.amount_paid || 0), paidNum],
                  ["बकाया", billDue(editingBill), dueAmount],
                ].map(([label, before, after]) => <tr key={label} className="border-t text-center">
                  <th scope="row" className="text-left font-normal">{label}</th>
                  <td>₹{Number(before).toLocaleString("en-IN")}</td>
                  <td>₹{Number(after).toLocaleString("en-IN")}</td>
                </tr>)}</tbody>
              </table>}
              <Button data-diagnostic-action="update-bill" type="submit" className="w-full" disabled={updateBill.isPending || isSending || !!discountError}>
                {isSending
                  ? "Saving & sending..."
                  : updateBill.isPending
                    ? "Saving..."
                    : "💾 Save Changes & Send WhatsApp"}
              </Button>
            </form>
          </DialogContent>
        </Dialog>

        <Card>
          <CardHeader>
            <CardTitle className="font-heading text-base flex items-center gap-2">
              <Receipt className="h-4 w-4 text-primary" />
              {globalBillSearch ? "Invoice Search" : `Date Wise Bills (${fromDate} to ${toDate})`}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="mb-3 flex flex-wrap gap-3">
              <Input className="max-w-xs" placeholder="इनवॉइस नंबर जैसे BILL-000123" aria-label="इनवॉइस नंबर" value={invoiceSearch} onChange={event => setInvoiceSearch(event.target.value)} />
              <select className="rounded border bg-background px-3" aria-label="सेवा फ़िल्टर" value={serviceFilter} onChange={event => setServiceFilter(event.target.value)}>
                <option value="">सभी सेवाएँ</option>
                {serviceOptions.map(service => <option key={service} value={service}>{service}</option>)}
              </select>
              {globalBillSearch && <span className="self-center text-xs text-muted-foreground">सभी तारीखों में इनवॉइस खोज</span>}
            </div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
              <p role="status" aria-label="Bill list page">कुल {filteredBills.length} बिल • पेज {currentPage} / {pageCount}</p>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={currentPage <= 1} onClick={() => setBillPage(currentPage - 1)}>पिछला पेज</Button>
                <Button variant="outline" size="sm" disabled={currentPage >= pageCount} onClick={() => setBillPage(currentPage + 1)}>अगला पेज</Button>
              </div>
            </div>
            {isLoading ? (
              <p className="text-muted-foreground text-sm">Loading...</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-muted-foreground text-xs">
                      <th className="text-left py-2 font-medium">Patient</th>
                      <th className="text-left py-2 font-medium hidden sm:table-cell">Service</th>
                      <th className="text-right py-2 font-medium">Amount</th>
                      <th className="text-right py-2 font-medium hidden sm:table-cell">Paid</th>
                      <th className="text-right py-2 font-medium hidden sm:table-cell">Due</th>
                      <th className="text-center py-2 font-medium">Status</th>
                      <th className="text-right py-2 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredBills.length === 0 && (
                      <tr>
                        <td colSpan={7} className="py-6 text-center text-muted-foreground">
                          इन फ़िल्टर में कोई बिल नहीं मिला।
                        </td>
                      </tr>
                    )}
                    {billRows}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
  );
}

// Keep sidebar/navigation outside the draft's state updates.
export default function Billing() {
  return <DashboardLayout><BillingContent /></DashboardLayout>;
}
