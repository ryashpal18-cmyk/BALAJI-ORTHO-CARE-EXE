// Keep the registration handoff across screen changes within this app session.
let pendingPatientId = "";

export function rememberBillingRegistration(patientId: string) {
  pendingPatientId = patientId.replace(/^local_/, "");
}

export function pendingBillingRegistration() {
  return pendingPatientId;
}

export function finishBillingRegistration(patientId: string) {
  if (patientId.replace(/^local_/, "") === pendingPatientId) pendingPatientId = "";
}
