import { canonical } from "../contract/fields.js";
import { valueIssue } from "../contract/abi.js";
import { readHandoff, readHandoffJournal } from "../contract/handoff.js";
import { classifyReceipt } from "./confirm.js";
import { isDualSignPort, resolveDualSign, sameAdoptedSigners } from "../approval/signoff.js";

function selectField(call, slot) {
  if (slot.member === null) return { value: call.output };
  const output = call.output;
  if (!output || typeof output !== "object" || !Object.hasOwn(output, slot.member)) {
    return { issue: "已确认的出口没有返回成员 " + slot.member };
  }
  return { value: output[slot.member] };
}

function fillSlot(receipt, slot) {
  const call = receipt.calls.find(call => call.id === slot.call);
  if (!call) return { issue: slot.label + " · 确认单缺少来源调用 " + slot.call };
  const field = selectField(call, slot);
  if (field.issue) return { issue: slot.label + " · " + field.issue };
  const issue = valueIssue(slot.shape, field.value);
  if (issue) return { issue: slot.label + " · " + issue };
  return { entry: { ...slot, port: call.port, value: field.value } };
}

// 收集交接模板所涉双人签认出口当前实际采用的复核人对，
// 每名复核人都带上其签认对应的完整出口产物证据。
function adoptedSignersForTicket(report, approval, ticket, signoffs) {
  const portIds = [...new Set((ticket?.calls ?? [])
    .map(call => call.port)
    .filter(port => isDualSignPort(port)))];
  const signers = [];
  const statuses = new Map();
  for (const portId of portIds) {
    const status = resolveDualSign(report, portId, approval, signoffs);
    statuses.set(portId, status);
    signers.push(...status.adopted);
  }
  return { signers, statuses };
}

export function prepareHandoff(report, approval, receipt, ticket, template, signoffs = null) {
  if (!receipt) return { ready: false, reasons: ["选择一张已签发的确认单"], values: [], signers: [] };
  if (!ticket || receipt.ticket !== template.ticket || receipt.ticket !== ticket.id) {
    return { ready: false, reasons: ["所选确认单与交接模板不符"], values: [], signers: [] };
  }
  const assessment = classifyReceipt(report, approval, receipt, ticket, signoffs);
  if (assessment.state !== "active") {
    return { ready: false, reasons: assessment.reasons, values: [], signers: [] };
  }
  const results = template.slots.map(slot => fillSlot(receipt, slot));
  const reasons = results.filter(row => row.issue).map(row => row.issue);
  const { signers } = adoptedSignersForTicket(report, approval, ticket, signoffs);
  if (reasons.length === 0) {
    const dualPorts = [...new Set(ticket.calls.map(call => call.port).filter(port => isDualSignPort(port)))];
    for (const portId of dualPorts) {
      const status = resolveDualSign(report, portId, approval, signoffs);
      if (!status.ready) reasons.push(...status.reasons);
    }
  }
  return {
    ready: reasons.length === 0,
    reasons,
    values: reasons.length ? [] : results.map(row => row.entry),
    signers: reasons.length ? [] : signers
  };
}

export class HandoffJournal {
  constructor(storage, signoffs = null, clock = () => new Date().toISOString()) {
    // 兼容旧的 (storage, clock) 构造方式。
    if (typeof signoffs === "function") {
      clock = signoffs;
      signoffs = null;
    }
    this.storage = storage;
    this.signoffs = signoffs;
    this.clock = clock;
    this.storageKey = "module-surface.handoff.v1";
  }

  list() {
    const serialized = this.storage.getItem(this.storageKey);
    return serialized === null ? [] : readHandoffJournal(JSON.parse(serialized));
  }

  find(template, receipt) {
    return this.list().find(entry => entry.template === template && entry.receipt === receipt) ?? null;
  }

  save(report, approval, receipt, ticket, template, signoffs = undefined) {
    const activeSignoffs = signoffs === undefined ? this.signoffs : signoffs;
    const draft = prepareHandoff(report, approval, receipt, ticket, template, activeSignoffs);
    if (!draft.ready) {
      return { status: "blocked", reasons: draft.reasons };
    }
    const previous = this.list();
    const existing = previous.find(entry => entry.template === template.id && entry.receipt === receipt.number);
    if (existing) {
      if (canonical(existing.values) !== canonical(draft.values)) {
        return { status: "blocked", reasons: ["同一确认单已有不同栏目定义的交接"] };
      }
      return { status: "existing", record: existing };
    }
    if (previous.length >= 5000) throw new Error("交接记录已满，需要归档");
    const record = readHandoff({
      number: previous.length + 1,
      template: template.id,
      label: template.label,
      ticket: ticket.id,
      build: report.build,
      receipt: receipt.number,
      at: this.clock(),
      values: draft.values,
      signers: draft.signers
    });
    this.storage.setItem(this.storageKey, JSON.stringify({
      schema: 1,
      records: [...previous, record]
    }));
    return { status: "issued", record };
  }
}

export function recheckHandoff(record, report, approval, register, host, signoffs = null) {
  const template = host.handoffs.find(template => template.id === record.template);
  if (!template) return { current: false, reason: "交接模板已停止使用" };
  const receipt = register.get(record.receipt);
  const ticket = host.tickets.find(ticket => ticket.id === record.ticket);
  const draft = prepareHandoff(report, approval, receipt, ticket, template, signoffs);
  if (!draft.ready) return { current: false, reason: draft.reasons.join("；") };
  if (canonical(draft.values) !== canonical(record.values)) {
    return { current: false, reason: "栏目来源或值已改变" };
  }

  // 重新核对签出时实际采用的两名复核人及其对应产物证据。
  const dualPorts = [...new Set((ticket?.calls ?? [])
    .map(call => call.port)
    .filter(port => isDualSignPort(port)))];
  if (dualPorts.length) {
    const recordedSigners = Array.isArray(record.signers) ? record.signers : [];
    if (!recordedSigners.length) {
      return { current: false, reason: "交接记录缺少两名复核人的签认凭据" };
    }
    for (const portId of dualPorts) {
      const status = resolveDualSign(report, portId, approval, signoffs);
      if (!status.ready) {
        return { current: false, reason: "双人签认已不满足：" + status.reasons.join("；") };
      }
      const recordedForPort = recordedSigners.filter(signer => signer.evidence?.port === portId);
      if (!sameAdoptedSigners(recordedForPort, status)) {
        return {
          current: false,
          reason: "交接实际采用的复核人或对应产物与当前签认不一致"
        };
      }
    }
    const names = recordedSigners.map(signer => signer.reviewer).join("、");
    return { current: true, reason: "对应出口确认仍然有效；已核对两名复核人：" + names };
  }
  return { current: true, reason: "对应出口确认仍然有效" };
}
