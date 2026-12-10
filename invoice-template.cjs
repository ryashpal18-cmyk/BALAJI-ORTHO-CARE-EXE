"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.INVOICE_TEMPLATE_VERSION = void 0;
exports.invoiceTemplate = invoiceTemplate;
/** Shared by the desktop WhatsApp PDF renderer and the browser invoice preview. */
exports.INVOICE_TEMPLATE_VERSION = 'balaji-brand-2026-10-v2';
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function invoiceTemplate(bill, patient, options) {
    patient = bill.workflow_data?.patient_snapshot || patient;
    const values = [bill.amount, bill.discount ?? 0, bill.amount_paid ?? 0].map(Number);
    if (!values.every(n => Number.isFinite(n) && n >= 0) || values[1] > values[0])
        throw Error('Bill amounts need correction');
    if (!/^data:image\/jpeg;base64,[\w+/=]+$/.test(options.brandImage))
        throw Error('Invoice brand image unavailable');
    if (options.qr && !/^data:image\/png;base64,[\w+/=]+$/.test(options.qr))
        throw Error('QR image unavailable');
    if (options.paymentQr && !/^data:image\/png;base64,[\w+/=]+$/.test(options.paymentQr))
        throw Error('Payment QR image unavailable');
    const [gross, discount, paid] = values, net = gross - discount, due = bill.status === 'Cancelled' ? 0 : Math.max(net - paid, 0), credit = Math.max(paid - net, 0);
    const money = (n) => '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    const id = String(bill.id || '').replace(/^local_/, '').toUpperCase();
    const date = new Date(bill.created_at), dateText = Number.isFinite(date.getTime()) ? date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—';
    const items = bill.workflow_data?.service_items;
    const services = Array.isArray(items) && items.length ? items.map(item => ({
        name: item.name,
        rate: Number(item.quantity) > 1 ? `${item.quantity} × ${money(Number(item.rate))}` : money(Number(item.rate)),
        amount: money(Math.round(Number(item.rate) * Number(item.quantity) * 100) / 100),
    })) : String(bill.service || 'Service').split('|').map(s => {
        const parts = s.trim().split(':'), amount = Number(parts.at(-1));
        const formatted = parts.length > 1 && Number.isFinite(amount) && amount >= 0 ? money(amount) : '—';
        return { name: parts.length > 1 ? parts.slice(0, -1).join(':') : s, rate: formatted, amount: formatted };
    });
    const pages = [];
    for (let i = 0; i < services.length; i += 6)
        pages.push(services.slice(i, i + 6));
    const info = (label, value) => `<div class="field"><span>${esc(label)}</span><b>${esc(value || '—')}</b></div>`;
    const art = `<img src="${options.brandImage}" alt="Balaji clinic letterhead">`;
    const qr = options.qr ? `<div class="qr-panel"><img src="${options.qr}" alt="Clinic family profile QR"><div><b>Family Profile QR</b><small>Clinic software में login के बाद खोलें।</small><small>इस QR से records सार्वजनिक नहीं होते।</small></div></div>` : '';
    const paymentPage = options.paymentQr && due > 0 ? `<section class="invoice-page" style="align-items:center;text-align:center;justify-content:center"><h1>Balaji Digital X-Ray &amp; Ortho Care Center</h1><h2>Payment on QR · यहाँ भुगतान करें</h2><p>मरीज: ${esc(patient.name)} · बकाया ${money(due)}</p><img src="${options.paymentQr}" style="width:105mm;height:auto" alt="Balaji Clinic Google Pay payment QR"><p>यह QR भुगतान के लिए है। Family Profile QR अलग है।</p><p>भुगतान के बाद क्लिनिक से रसीद लें।</p></section>` : '';
    return `<!doctype html><html><head><meta charset="utf-8"><title>Patient Invoice - ${esc(patient.name)}</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>
@page{size:A4;margin:8mm}*{box-sizing:border-box}html,body{margin:0;color:#17283c;font:10.5pt 'Segoe UI','Nirmala UI','Mangal',Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}.invoice-page{height:281mm;width:194mm;display:flex;flex-direction:column;position:relative;break-after:page;overflow:hidden}.invoice-page:last-child{break-after:auto}.brand{height:48mm;overflow:hidden;flex-shrink:0}.brand img{display:block;width:100%;height:auto}.title{display:flex;justify-content:space-between;align-items:center;margin:2mm 0 3mm;border-radius:3mm 3mm 0 0;overflow:hidden;border-bottom:1px solid #116ab3}.title strong{background:linear-gradient(100deg,#074c96,#3186bc);color:white;padding:2.4mm 4mm;font-size:18pt;letter-spacing:.4px}.title span{font-weight:700;font-size:10pt;padding-right:2mm}.patient-info{padding:3mm 4mm;border:1px solid #a8bdd0;background:#f4f8fc;border-radius:3mm;display:grid;grid-template-columns:1fr 1fr;gap:2.2mm 6mm}.field{display:grid;grid-template-columns:25mm 1fr;gap:2mm;font-size:10pt;min-width:0}.field b{overflow-wrap:anywhere}.bill-id{font-size:8pt;margin:2mm 0 1.5mm;overflow-wrap:anywhere;color:#526476}.sheet-main{flex:1;position:relative;min-height:0}.watermark{position:absolute;top:29mm;left:10mm;right:10mm;text-align:center;color:#114f8a;opacity:.07;pointer-events:none;font-weight:800;line-height:1.05}.watermark .cross{font-size:65pt}.watermark strong{display:block;font-size:46pt}.watermark small{font-size:21pt;color:#248541}table{position:relative;z-index:1;width:100%;border-collapse:collapse;table-layout:fixed;margin-top:2mm}th{background:#0964a7;color:#fff;font-size:11pt;padding:3mm 2mm;border:1px solid #8fb1cc;text-align:left}td{padding:2.5mm 2mm;border:1px solid #acb9c8;vertical-align:top;overflow-wrap:anywhere;font-size:10pt}td:first-child,th:first-child{width:14mm;text-align:center}td:nth-child(3),th:nth-child(3),td:last-child,th:last-child{width:27mm;text-align:right}.blank td{height:8mm}.summary{display:grid;grid-template-columns:1fr 79mm;gap:4mm;margin-top:3mm;position:relative;z-index:1}.note{border:1px solid #bbd5e4;border-radius:3mm;padding:3mm;align-self:start;background:#fafcfd;font-size:9pt;line-height:1.7}.note b{color:#10538b;font-size:12pt}.totals{border:1px solid #c8dce9;border-radius:3mm;overflow:hidden}.total{display:flex;justify-content:space-between;gap:2mm;padding:1.2mm 3mm;font-size:11pt;background:#f3f9fc}.total.net{background:#d3eafb;color:#084b8b;font-weight:bold}.total.paid{background:#d7f1ce;font-weight:bold}.total.due{background:#fbe1e3;font-weight:bold}.payment{font-size:8pt;color:#526476;margin:1.5mm 0}.qr-panel{display:flex;align-items:center;gap:3mm;padding:1mm 3mm;margin:1mm 0;border:1px solid #d4e3ec;border-radius:2mm;background:#f8fbfe;position:relative;z-index:1}.qr-panel img{width:16mm;height:16mm}.qr-panel b{font-size:9pt}.qr-panel small{display:block;font-size:7.5pt;margin-top:1mm}.continued{padding:6mm;text-align:center;color:#526476}.footer{height:31mm;position:relative;overflow:hidden;flex-shrink:0;margin-top:auto}.footer img{position:absolute;bottom:0;width:100%;height:auto}.page-no{text-align:right;font-size:7pt;color:#526476;margin:1mm}.authorized{text-align:right;font-size:9pt;margin-top:2mm;padding-right:3mm}.credit{font-size:8pt;color:#245b7e}
</style></head><body>${pages.map((items, page) => {
        const last = page === pages.length - 1;
        const rows = items.map((s, i) => `<tr><td>${page * 6 + i + 1}</td><td>${esc(s.name)}</td><td>${esc(s.rate)}</td><td>${s.amount}</td></tr>`).join('');
        const blanks = Array.from({ length: Math.max(0, 6 - items.length) }, () => '<tr class="blank"><td>&nbsp;</td><td></td><td></td><td></td></tr>').join('');
        return `<section class="invoice-page" data-template-version="${exports.INVOICE_TEMPLATE_VERSION}"><header class="brand">${art}</header><div class="title"><strong>PATIENT INVOICE</strong><span>Date: ${esc(dateText)}</span></div><div class="patient-info">${info('Patient Name', patient.name)}${info('Mobile No.', patient.mobile)}${info('Age / Sex', [patient.age == null ? '—' : patient.age + ' Year', patient.gender || '—'].join(' / '))}${info('Village / Town', patient.address)}${info('Reg. No.', patient.registration_number)}${info('Ref. By', bill.referred_by || patient.referred_by || 'Self')}</div><div class="bill-id">Bill No.: ${esc(bill.workflow_data?.invoice_label || (bill.invoice_number ? 'BILL-' + String(bill.invoice_number).padStart(6, '0') : 'INV-' + id))}<small> · Ref: ${esc(id)}</small></div><main class="sheet-main"><div class="watermark"><div class="cross">✚</div><strong>BALAJI</strong><small>ORTHO CARE CENTER</small></div><table><thead><tr><th>S.No</th><th>Service / Item</th><th>Rate (₹)</th><th>Amount (₹)</th></tr></thead><tbody>${rows}${blanks}</tbody></table>${last ? `<div class="summary"><div class="note"><b>Note:</b><br>• Please keep this slip for future reference.<br>• Follow doctor's advice.<br>• Next visit on time.</div><div class="totals"><div class="total"><b>Total Amount</b><b>${money(gross)}</b></div><div class="total"><span>Discount</span><b>${money(discount)}</b></div><div class="total net"><span>Net Amount</span><b>${money(net)}</b></div><div class="total paid"><span>Paid Amount</span><b>${money(paid)}</b></div><div class="total due"><span>Due Amount</span><b>${money(due)}</b></div></div></div><div class="payment">Payment Mode: ${esc(bill.payment_mode || '—')}${credit ? `<span class="credit"> · Extra payment: ${money(credit)}</span>` : ''}</div>${qr}<div class="authorized">Dr. S. S. Rathore</div>` : '<p class="continued">Services continued on the next page. Totals on the final page.</p>'}</main><div class="page-no">Page ${page + 1} / ${pages.length}</div><footer class="footer">${art}</footer></section>`;
    }).join('')}${paymentPage}</body></html>`;
}
