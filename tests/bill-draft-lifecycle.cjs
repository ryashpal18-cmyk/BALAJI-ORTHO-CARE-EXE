'use strict';
const fs = require('fs'), ts = require('typescript'), vm = require('vm'), assert = require('assert/strict');
const source = fs.readFileSync('src/pages/Billing.tsx', 'utf8');
const ast = ts.createSourceFile('Billing.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let effect, close;
function visit(node) {
  if (ts.isCallExpression(node) && node.expression.getText(ast) === 'useEffect' &&
      node.arguments[0]?.getText(ast).includes('saveBillDraft')) effect = node.arguments[0].getText(ast);
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'handleNewBillOpenChange') close = node.initializer.getText(ast);
  ts.forEachChild(node, visit);
}
visit(ast);
assert.ok(effect && close);

const storage = new Map();
const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
const mod = { exports: {} };
const options = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/billDraft.ts', 'utf8'), { compilerOptions: options }).outputText,
  { module: mod, exports: mod.exports, localStorage });
const { draftKey, readBillDrafts, changeBillDraft } = mod.exports;
const key = draftKey();
storage.set(key, JSON.stringify({ version: 1, selectedPatient: 'older', services: [{ name: 'Legacy', amount: '300' }] }));
const state = {
  open: true, editingBill: null, activeDraft: { key, id: 'first' }, selectedPatient: 'first-patient', patientSearch: '',
  services: [{ name: 'X-Ray', amount: '250', quantity: '2' }], amountPaid: '100', discountAmount: '0', paymentMode: 'Cash',
  doctorChoice: 'default', DEFAULT_DOCTOR_VALUE: 'default', crypto: { randomUUID: () => 'second' }, ...mod.exports,
};
for (const field of ['open', 'activeDraft', 'drafts', 'selectedPatient', 'patientSearch', 'services', 'amountPaid', 'discountAmount',
  'paymentMode', 'doctorChoice', 'draftError']) state['set' + field[0].toUpperCase() + field.slice(1)] = value => state[field] = value;
state.setSuggestions = state.setSugForRow = () => {};
const ctx = vm.createContext(state);
const run = (fn, args = '') => vm.runInContext(ts.transpileModule('(' + fn + ')(' + args + ')', { compilerOptions: options }).outputText, ctx);
run(effect);
run(close, 'false');
assert.equal(state.services[0].name, '');
assert.equal(state.drafts.length, 2);
run(close, 'true');
state.selectedPatient = 'second-patient';
state.services = [{ name: 'Plaster', amount: '500' }];
run(effect);
assert.equal(readBillDrafts().length, 3);
changeBillDraft(key, 'second', 'complete');
assert.equal(readBillDrafts().some(draft => draft.id === 'second'), false);
assert.equal(readBillDrafts().find(draft => draft.id === 'first').services[0].quantity, '2');
changeBillDraft(key, 'first', 'delete');
assert.ok(readBillDrafts().find(draft => draft.id === 'first').deletedAt);
changeBillDraft(key, 'first', 'restore');
assert.equal(readBillDrafts().find(draft => draft.id === 'first').deletedAt, undefined);
assert.equal(readBillDrafts().find(draft => draft.id === 'legacy').selectedPatient, 'older');
assert.equal(readBillDrafts(key + ':other-branch').length, 0);
console.log('PASS Billing keeps separate drafts, migrates legacy data, and can restore an explicitly deleted draft');
