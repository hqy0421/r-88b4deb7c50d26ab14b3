import { fields, id, list, namedRows, ordinal, textValue, oneOf, unique } from "./fields.js";
import { assertValue, parseShape } from "./abi.js";
import { readPortIdentity } from "./identity.js";

function readSlot(raw, path) {
  fields(raw, ["id", "label", "call", "member", "shape"], path);
  return {
    id: id(raw.id, path + ".id"),
    label: textValue(raw.label, path + ".label"),
    call: id(raw.call, path + ".call"),
    member: raw.member === null ? null : id(raw.member, path + ".member"),
    shape: parseShape(raw.shape, path + ".shape")
  };
}

// 交接实际采用的一名复核人及其签认对应的出口产物证据。
// source 记录结论来自现行批准版次还是独立签认台账，便于重新核对来源。
export function readHandoffSigner(raw, path) {
  fields(raw, ["reviewer", "source", "ref", "at", "evidence"], path);
  const source = oneOf(raw.source, ["scope-approval", "signoff"], path + ".source");
  return {
    reviewer: textValue(raw.reviewer, path + ".reviewer", 160),
    source,
    ref: textValue(raw.ref, path + ".ref", 80),
    at: textValue(raw.at, path + ".at"),
    evidence: readPortIdentity(raw.evidence, path + ".evidence")
  };
}

function readHandoffSigners(raw, path) {
  if (raw == null) return [];
  const rows = list(raw, path, 4);
  return rows.map((row, index) => readHandoffSigner(row, path + "[" + index + "]"));
}

export function readHandoffTemplate(raw, path) {
  fields(raw, ["id", "label", "ticket", "slots"], path);
  const slots = namedRows(raw.slots, path + ".slots", readSlot, 24);
  if (!slots.length) throw new Error(path + " · 交接模板至少需要一栏");
  return {
    id: id(raw.id, path + ".id"),
    label: textValue(raw.label, path + ".label"),
    ticket: id(raw.ticket, path + ".ticket"),
    slots
  };
}

function readHandoffValue(raw, path) {
  fields(raw, ["id", "label", "call", "port", "member", "shape", "value"], path);
  const slot = readSlot({
    id: raw.id, label: raw.label, call: raw.call,
    member: raw.member, shape: raw.shape
  }, path);
  return {
    ...slot,
    port: id(raw.port, path + ".port"),
    value: assertValue(slot.shape, raw.value, path + ".value")
  };
}

export function readHandoff(raw, path = "handoff") {
  fields(raw, ["number", "template", "label", "ticket", "build", "receipt", "at", "values", "signers"], path);
  const values = namedRows(raw.values, path + ".values", readHandoffValue, 24);
  if (!values.length) throw new Error(path + " · 交接记录至少需要一栏");
  const signers = readHandoffSigners(raw.signers, path + ".signers");
  return {
    number: ordinal(raw.number, path + ".number"),
    template: id(raw.template, path + ".template"),
    label: textValue(raw.label, path + ".label"),
    ticket: id(raw.ticket, path + ".ticket"),
    build: id(raw.build, path + ".build"),
    receipt: ordinal(raw.receipt, path + ".receipt"),
    at: textValue(raw.at, path + ".at"),
    values,
    signers
  };
}

export function readHandoffJournal(raw) {
  fields(raw, ["schema", "records"], "handoff journal");
  oneOf(raw.schema, [1], "handoff journal schema");
  if (!Array.isArray(raw.records) || raw.records.length > 5000) {
    throw new Error("交接登记条目无效");
  }
  const records = raw.records.map((row, index) => {
    const record = readHandoff(row, "handoff journal.records[" + index + "]");
    if (record.number !== index + 1) throw new Error("交接编号不连续");
    return record;
  });
  return unique(records, row => row.template + "/" + row.receipt, "handoff journal");
}
