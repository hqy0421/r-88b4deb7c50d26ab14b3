import { fields, ordinal, textValue, id, oneOf } from "./fields.js";
import { readPortIdentity } from "./identity.js";

function optionalNote(value, path) {
  if (value == null) return "";
  if (typeof value !== "string" || value.length > 300) {
    throw new Error(path + " · 需要不超过 300 字的文本");
  }
  return value;
}

// 单条复核签认：一名复核人对某一构建中某个出口的某一份证据作出同意。
// evidence 固定为出口证据身份（版本 / ABI / 产物 / 产物摘要），
// 因此两份签认是否指向同一份证据可以被严格重算。
export function readSignoff(raw, path = "signoff") {
  fields(raw, ["number", "build", "port", "reviewer", "note", "at", "evidence"], path);
  return {
    number: ordinal(raw.number, path + ".number"),
    build: id(raw.build, path + ".build"),
    port: id(raw.port, path + ".port"),
    reviewer: textValue(raw.reviewer, path + ".reviewer", 160),
    note: optionalNote(raw.note, path + ".note"),
    at: textValue(raw.at, path + ".at"),
    evidence: readPortIdentity(raw.evidence, path + ".evidence")
  };
}

export function readSignoffJournal(raw) {
  fields(raw, ["schema", "signoffs"], "signoff journal");
  oneOf(raw.schema, [1], "signoff journal schema");
  if (!Array.isArray(raw.signoffs) || raw.signoffs.length > 5000) {
    throw new Error("签认登记条目无效");
  }
  const signoffs = raw.signoffs.map((row, index) => {
    const record = readSignoff(row, "signoff journal.signoffs[" + index + "]");
    if (record.number !== index + 1) throw new Error("签认编号不连续");
    return record;
  });
  return signoffs;
}
