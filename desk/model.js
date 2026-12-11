import { compareReports, reportBuild, reportRow } from "../audit/report.js";
import { portIdentity } from "../audit/port.js";
import { reconcileBuild } from "../audit/reconcile.js";
import { ApprovalSession } from "../approval/session.js";
import { projectTicketImpact } from "../approval/impact.js";
import { resolveDualSign, DUAL_SIGN_PORTS } from "../approval/signoff.js";
import { classifyReceipt } from "../runtime/confirm.js";
import { ticketOverview } from "../runtime/preflight.js";
import { HandoffModel } from "./handoff-model.js";

export class DeskModel {
  constructor({ workspace, ledger, service, register, loader, journal, signoffs }) {
    this.workspace = workspace;
    this.ledger = ledger;
    this.service = service;
    this.register = register;
    this.loader = loader;
    this.signoffs = signoffs ?? null;
    this.handoffs = new HandoffModel(this, journal);
    this.buildChoices = [];
    this.report = null;
    this.baseline = null;
    this.baselineId = "";
    this.session = null;
    this.view = "audit";
    this.filter = "all";
    this.query = "";
    this.ticketId = "";
    this.receiptNumber = null;
    this.receiptFilter = "all";
    this.reconciliation = null;
    this.operator = "";
    this.reason = "";
    this.signoffReviewer = "";
    this.signoffNote = "";
    this.result = null;
    this.notices = [];
    this.busy = false;
  }

  async open() {
    this.buildChoices = await this.workspace.open();
    await this.selectBuild(this.buildChoices[0].id);
  }

  async selectBuild(buildId) {
    if (this.session?.dirty) {
      throw new Error("有未保存的批准选择，请保存或还原后切换构建");
    }
    const build = await this.workspace.loadBuild(buildId);
    const next = reportBuild(build, this.workspace.host);
    const session = new ApprovalSession(this.ledger, next);
    const autoChoice = this.buildChoices.find(entry => entry.id !== buildId);
    this.baseline = null;
    this.baselineId = autoChoice?.id ?? "";
    this.reconciliation = null;
    this.handoffs.reset();
    this.report = next;
    this.session = session;
    this.result = null;
    this.receiptNumber = null;
    this.reason = "";
    this.signoffNote = "";
    this.query = "";
  }

  async compare(buildId = this.baselineId) {
    const build = await this.workspace.loadBuild(buildId);
    const previous = reportBuild(build, this.workspace.host);
    const rows = compareReports(previous, this.report);
    this.baselineId = buildId;
    this.baseline = { previous, rows };
  }

  async recheck() {
    if (this.session.dirty) {
      throw new Error("有未保存的选择，请先保存或还原");
    }
    const buildId = this.report.build;
    this.workspace.invalidate(buildId);
    this.loader.evict(buildId);
    await this.selectBuild(buildId);
    this.tell("已重新读取构建资料", "good");
  }

  reloadScope() {
    this.session = new ApprovalSession(this.ledger, this.report);
    this.result = null;
    this.tell("已读取此构建最新的批准范围", "good");
  }

  scope() {
    return this.ledger.current(this.report);
  }

  previewScope() {
    return projectTicketImpact(this.session, this.workspace.host, this.signoffs);
  }

  saveScope() {
    const saved = this.session.save(this.operator, this.reason);
    const granted = saved.changes.filter(row => row.status === "granted").length;
    const withdrawn = saved.changes.filter(row => row.status === "withdrawn").length;
    this.result = null;
    this.reason = "";
    this.tell("批准版次 #" + saved.approval.revision + " 已保存。批准 " + granted + " 项，撤出 " + withdrawn + " 项。", "good");
  }

  dualPortIds() {
    return DUAL_SIGN_PORTS.filter(portId => this.report.rows.some(row => row.id === portId));
  }

  dualStatus(portId) {
    return resolveDualSign(this.report, portId, this.scope(), this.signoffs);
  }

  signoffRecords(portId) {
    return this.signoffs ? this.signoffs.forPort(this.report.build, portId) : [];
  }

  submitSignoff(portId = DUAL_SIGN_PORTS[0]) {
    if (!this.signoffs) throw new Error("签认台账不可用");
    const row = reportRow(this.report, portId);
    if (!row) throw new Error("签认对象不在当前构建编目中：" + portId);
    if (!row.eligible) throw new Error("审计隔离出口不能签认 " + portId);
    const reviewer = this.signoffReviewer.trim();
    if (!reviewer) throw new Error("请填写复核人姓名");
    const result = this.signoffs.submit({
      build: this.report.build,
      port: portId,
      evidence: portIdentity(row),
      reviewer,
      note: this.signoffNote
    });
    this.signoffNote = "";
    if (result.status === "duplicate") {
      this.tell("复核人「" + result.record.reviewer + "」已对该证据签认过（签认 #"
        + result.record.number + "），重复提交只计一次。", "neutral");
    } else {
      const status = this.dualStatus(portId);
      this.tell("已记录 " + reviewer + " 对「" + row.label + "」同一出口证据的签认 #"
        + result.record.number + "；双人签认进度 " + status.count + "/" + status.requiredCount
        + (status.ready ? "，排版确认现已可签发。" : "。"), status.ready ? "good" : "neutral");
    }
  }

  visiblePorts() {
    const query = this.query.trim().toLowerCase();
    return this.report.rows.filter(row => {
      if (this.filter === "eligible" && !row.eligible) return false;
      if (this.filter === "held" && row.eligible) return false;
      if (this.filter === "approved" && !this.session.original.has(row.id)) return false;
      if (!query) return true;
      const haystack = [row.id, row.label, row.declaration?.capability, row.actual?.capability].join(" ");
      return haystack.toLowerCase().includes(query);
    });
  }

  tickets() {
    return ticketOverview(this.workspace.host, this.report, this.scope(), this.signoffs);
  }

  activeTicket() {
    const tickets = this.workspace.host.tickets;
    return tickets.find(ticket => ticket.id === this.ticketId) ?? tickets[0] ?? null;
  }

  inspectTicket() {
    const ticket = this.activeTicket();
    return ticket ? this.service.prepare(this.report, ticket) : null;
  }

  async confirm() {
    const ticket = this.activeTicket();
    if (!ticket) throw new Error("宿主未提供确认单");
    this.result = await this.service.confirm(this.report, ticket);
    if (this.result.status === "confirmed") {
      this.receiptNumber = this.result.receipt.number;
    }
  }

  approvals() {
    return this.ledger.history().filter(row => row.build === this.report.build).reverse();
  }

  classifiedReceipts() {
    const approval = this.scope();
    const tickets = new Map(this.workspace.host.tickets.map(ticket => [ticket.id, ticket]));
    return this.register.list().reverse().map(receipt => ({
      receipt,
      assessment: classifyReceipt(this.report, approval, receipt, tickets.get(receipt.ticket), this.signoffs)
    }));
  }

  shownReceipts(rows) {
    if (this.receiptFilter === "all") return rows;
    return rows.filter(row => row.assessment.state === this.receiptFilter);
  }

  evidence() {
    return this.workspace.transport.history().reverse();
  }

  async reconcile() {
    const build = await this.workspace.loadBuild(this.report.build);
    this.loader.evict(this.report.build);
    this.reconciliation = await reconcileBuild(build, this.report, this.loader);
  }

  tell(text, kind = "neutral") {
    this.notices = [{ text, kind }];
  }

  clearNotice() {
    this.notices = [];
  }
}
