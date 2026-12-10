export type BillServiceDraft = { name: string; amount: string; quantity?: string };
export type BillDraft = {
  id: string;
  selectedPatient: string;
  patientSearch: string;
  services: BillServiceDraft[];
  amountPaid: string;
  discountAmount: string;
  paymentMode: string;
  doctorChoice: string;
  savedAt: string;
  deletedAt?: string;
};

export function draftKey() {
  const user = encodeURIComponent(localStorage.getItem("userName") || "admin");
  return "bocc_bill_draft:" + user + ":" + (localStorage.getItem("bocc_selected_branch") || "clinic");
}

export function readBillDrafts(key = draftKey()): BillDraft[] {
  try {
    const data = JSON.parse(localStorage.getItem(key) || "null");
    const drafts = data?.version === 1 ? [{ ...data, id: "legacy" }] : data?.drafts;
    return Array.isArray(drafts)
      ? drafts.filter(d => typeof d?.id === "string" && Array.isArray(d.services) && d.services.length <= 100)
      : [];
  } catch {
    return [];
  }
}

export function saveBillDraft(key: string, draft: Omit<BillDraft, "savedAt" | "deletedAt">) {
  const drafts = readBillDrafts(key).filter(item => item.id !== draft.id);
  localStorage.setItem(key, JSON.stringify({ version: 2, drafts: [{ ...draft, savedAt: new Date().toISOString() }, ...drafts] }));
}

export function changeBillDraft(key: string, id: string, action: "complete" | "delete" | "restore") {
  const drafts = readBillDrafts(key).flatMap(draft => {
    if (draft.id !== id) return [draft];
    if (action === "complete") return [];
    return [{ ...draft, deletedAt: action === "delete" ? new Date().toISOString() : undefined }];
  });
  localStorage.setItem(key, JSON.stringify({ version: 2, drafts }));
  return drafts;
}
