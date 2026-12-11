import { appliedPortKey, matchCalls } from "../contract/pin.js";
import { executePort, implementationFor, reproduceWitness } from "./operation.js";
import { explainPlan, planTicket } from "./preflight.js";

export class ConfirmationService {
  constructor(ledger, loader, register, signoffs = null, clock = () => new Date().toISOString()) {
    // 兼容把时钟函数作为第四个参数传入的旧调用。
    if (typeof signoffs === "function") {
      clock = signoffs;
      signoffs = null;
    }
    this.ledger = ledger;
    this.loader = loader;
    this.register = register;
    this.signoffs = signoffs;
    this.clock = clock;
  }

  prepare(report, ticket) {
    return planTicket(report, this.ledger.current(report), ticket, this.signoffs);
  }

  async confirm(report, ticket) {
    const plan = this.prepare(report, ticket);
    if (!plan.ready) {
      return { status: "blocked", reasons: explainPlan(plan), calls: [] };
    }
    const receiptCalls = [];
    for (const entry of plan.calls) {
      try {
        const artifact = await this.loader.get(report.build, entry.row.artifact);
        const port = implementationFor(artifact, entry.permit);
        reproduceWitness(port, entry.row.witness);
        const started = performance.now();
        const output = executePort(port, entry.call.sample);
        receiptCalls.push({
          id: entry.id,
          port: entry.permit.port,
          capability: entry.permit.capability,
          version: entry.permit.version,
          digest: entry.permit.digest,
          input: entry.call.sample,
          output,
          elapsedMs: Math.round((performance.now() - started) * 100) / 100
        });
      } catch (error) {
        return {
          status: "failed",
          reasons: [entry.id + " · " + error.message],
          calls: receiptCalls
        };
      }
    }
    const latest = this.ledger.current(report);
    if (!latest || latest.revision !== plan.revision) {
      return {
        status: "blocked",
        reasons: ["确认进行期间批准范围发生改变，请重新提交"],
        calls: receiptCalls
      };
    }
    const latestPlan = this.prepare(report, ticket);
    if (!latestPlan.ready) {
      return {
        status: "blocked",
        reasons: ["确认进行期间的双人签认或出口条件发生变化，请重新提交", ...explainPlan(latestPlan)],
        calls: receiptCalls
      };
    }
    const receipt = this.register.issue({
      ticket: ticket.id,
      label: ticket.label,
      build: report.build,
      key: report.key,
      revision: plan.revision,
      at: this.clock(),
      calls: receiptCalls
    });
    return { status: "confirmed", receipt, reasons: [], calls: receiptCalls };
  }
}

export function classifyReceipt(report, approval, receipt, ticket = null, signoffs = null) {
  if (receipt.build !== report.build || receipt.key !== report.key) {
    return { state: "foreign", reasons: ["确认单属于另一审计构建"] };
  }
  if (!approval) {
    return { state: "withdrawn", reasons: ["当前没有可用批准范围"] };
  }
  const reasons = [];
  for (const call of receipt.calls) {
    const permit = approval.ports.find(port => port.port === call.port);
    if (!permit) {
      reasons.push(call.port + " 已撤出批准范围");
    } else if (appliedPortKey(call) !== appliedPortKey(permit)) {
      reasons.push(call.port + " 的批准身份已改变");
    }
  }
  if (ticket) {
    const plan = planTicket(report, approval, ticket, signoffs);
    if (!plan.ready) reasons.push(...explainPlan(plan));
    reasons.push(...matchCalls(receipt, plan));
  } else {
    reasons.push("原确认单模板已移除");
  }
  return { state: reasons.length ? "withdrawn" : "active", reasons };
}
