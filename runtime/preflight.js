import { reportRow } from "../audit/report.js";
import { sameSignature, describeSignature } from "../contract/abi.js";
import { versionDecision } from "../contract/version.js";
import { isDualSignPort, resolveDualSign } from "../approval/signoff.js";

function checkCall(report, approval, call, signoffJournal = null) {
  const row = reportRow(report, call.port);
  const issues = [];
  if (!row?.eligible) {
    issues.push("出口未通过当前构建审计");
  } else {
    if (call.capability !== row.declaration.capability) {
      issues.push("确认单所需能力为 " + call.capability);
    }
    const decision = versionDecision(call.accept, row.declaration.version);
    if (!decision.allowed) issues.push(decision.reason);
    if (!sameSignature(call.abi, row.declaration.abi)) {
      issues.push("确认单 ABI 为 " + describeSignature(call.abi));
    }
  }
  const permit = approval?.ports.find(port => port.port === call.port);
  if (!permit) issues.push("出口未列入当前批准范围");
  // 双人签认出口：即使已在批准范围内，也必须有两名独立复核人对同一证据签认。
  let dual = null;
  if (permit && isDualSignPort(call.port)) {
    dual = resolveDualSign(report, call.port, approval, signoffJournal);
    if (!dual.ready) issues.push(...dual.reasons);
  }
  return {
    id: call.id,
    port: call.port,
    call,
    row,
    permit: permit ?? null,
    dual,
    issues,
    ready: issues.length === 0
  };
}

export function planTicket(report, approval, ticket, signoffJournal = null) {
  const problems = [];
  if (!approval) {
    problems.push("当前构建没有可用的批准记录");
  } else if (approval.build !== report.build || approval.key !== report.key) {
    problems.push("批准记录与当前审计身份不符");
  }
  const calls = ticket.calls.map(call => checkCall(report, approval, call, signoffJournal));
  return {
    ticket,
    build: report.build,
    key: report.key,
    revision: approval?.revision ?? null,
    ready: problems.length === 0 && calls.every(call => call.ready),
    problems,
    calls
  };
}

export function explainPlan(plan) {
  const reasons = [...plan.problems];
  for (const call of plan.calls) {
    for (const issue of call.issues) {
      reasons.push(call.id + " · " + issue);
    }
  }
  return reasons;
}

export function ticketOverview(host, report, approval, signoffJournal = null) {
  return host.tickets.map(ticket => {
    const plan = planTicket(report, approval, ticket, signoffJournal);
    return {
      id: ticket.id,
      label: ticket.label,
      purpose: ticket.purpose,
      ready: plan.ready,
      reasons: explainPlan(plan),
      callCount: plan.calls.length,
      readyCount: plan.calls.filter(call => call.ready).length
    };
  });
}
