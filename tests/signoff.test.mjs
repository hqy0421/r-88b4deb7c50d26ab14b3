import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { listen } from "../serve/local.js";
import { EvidenceTransport } from "../evidence/transport.js";
import { Workspace } from "../evidence/workspace.js";
import { reportBuild } from "../audit/report.js";
import { ApprovalLedger } from "../approval/ledger.js";
import { SignoffJournal, resolveDualSign, sameAdoptedSigners } from "../approval/signoff.js";
import { MemoryStorage } from "./memory.mjs";
import { ArtifactLoader } from "../runtime/operation.js";
import { ConfirmationService } from "../runtime/confirm.js";
import { ConfirmationRegister } from "../runtime/register.js";
import { HandoffJournal, recheckHandoff } from "../runtime/handoff.js";
import { readSignoffJournal } from "../contract/signoff.js";

let server;
before(async () => {
  server = await listen(fileURLToPath(new URL("../dist", import.meta.url)));
});
after(async () => { await server?.close(); });

async function setup() {
  const transport = new EvidenceTransport(path => fetch(new URL(path, server.url)));
  const workspace = new Workspace(transport);
  await workspace.open();
  const winter = await workspace.loadBuild("editor-winter");
  const spring = await workspace.loadBuild("editor-spring");
  const report = reportBuild(winter, workspace.host);
  const springReport = reportBuild(spring, workspace.host);
  const store = new MemoryStorage();
  const ledger = new ApprovalLedger(store);
  const signoffs = new SignoffJournal(store);
  const register = new ConfirmationRegister(store);
  const loader = new ArtifactLoader(transport);
  const service = new ConfirmationService(ledger, loader, register, signoffs);
  const ticket = id => workspace.host.tickets.find(ticket => ticket.id === id);
  const layoutRow = report.rows.find(row => row.id === "layout");
  const layoutEvidence = {
    port: layoutRow.id,
    capability: layoutRow.declaration.capability,
    version: layoutRow.declaration.version.text,
    abi: layoutRow.declaration.abi,
    artifact: layoutRow.artifact.id,
    digest: layoutRow.artifact.digest
  };
  return {
    transport, workspace, report, springReport, ledger, signoffs, register, loader,
    service, ticket, layoutEvidence,
    template: workspace.host.handoffs[0]
  };
}

function altered(evidence, patch) {
  return { ...evidence, ...patch, abi: structuredClone(evidence.abi) };
}

test("签认台账逐条持久化、编号连续，重复提交同一复核人同一证据只保留一条", () => {
  const storage = new MemoryStorage();
  const journal = new SignoffJournal(storage, () => "2026-01-01T00:00:00.000Z");
  const evidence = {
    port: "layout", capability: "editor-layout", version: "1.0.0",
    abi: { input: { kind: "integer" }, output: { kind: "integer" } },
    artifact: "layout", digest: "a".repeat(64)
  };
  const first = journal.submit({ build: "editor-winter", port: "layout", evidence, reviewer: "复核甲" });
  const second = journal.submit({ build: "editor-winter", port: "layout", evidence, reviewer: "复核乙" });
  const repeat = journal.submit({ build: "editor-winter", port: "layout", evidence, reviewer: " 复核甲 " });
  assert.equal(first.status, "issued");
  assert.equal(first.record.number, 1);
  assert.equal(second.record.number, 2);
  assert.equal(repeat.status, "duplicate");
  assert.equal(repeat.record.number, 1);
  assert.deepEqual(journal.list().map(row => row.number), [1, 2]);
  // 重新从存储读取仍通过连续性与字段校验。
  const reopened = new SignoffJournal(storage);
  assert.equal(reopened.list().length, 2);
  assert.equal(readSignoffJournal(JSON.parse(storage.getItem(journal.storageKey))).length, 2);
  // 同一复核人对另一份证据的新签认是新记录，不被旧去重吞掉。
  const nextEvidence = altered(evidence, { digest: "b".repeat(64) });
  const again = journal.submit({ build: "editor-winter", port: "layout", evidence: nextEvidence, reviewer: "复核甲" });
  assert.equal(again.status, "issued");
  assert.equal(again.record.number, 3);
});

test("签认记录拒收未知字段、无效摘要和不连续编号", () => {
  const storage = new MemoryStorage();
  const journal = new SignoffJournal(storage);
  const evidence = {
    port: "layout", capability: "editor-layout", version: "1.0.0",
    abi: { input: { kind: "integer" }, output: { kind: "integer" } },
    artifact: "layout", digest: "a".repeat(64)
  };
  assert.throws(() => journal.submit({ build: "editor-winter", port: "layout", evidence, reviewer: "" }), /复核人/);
  assert.throws(() => journal.submit({
    build: "editor-winter", port: "layout", evidence: { ...evidence, digest: "nope" }, reviewer: "甲"
  }), /SHA-256/);
  journal.submit({ build: "editor-winter", port: "layout", evidence, reviewer: "甲" });
  const raw = JSON.parse(storage.getItem(journal.storageKey));
  raw.signoffs[0].extra = true;
  storage.setItem(journal.storageKey, JSON.stringify(raw));
  assert.throws(() => journal.list(), /未知字段/);
  const cleanRecord = {
    number: 2, build: "editor-winter", port: "layout", reviewer: "甲", note: "",
    at: "2026-01-01T00:00:00.000Z", evidence
  };
  storage.setItem(journal.storageKey, JSON.stringify({ schema: 1, signoffs: [cleanRecord] }));
  assert.throws(() => journal.list(), /签认编号不连续/);
});

test("批准复核人加一名独立签认、同一证据时双人签认成立", async () => {
  const { report, ledger, signoffs, layoutEvidence } = await setup();
  const grant = ledger.replace(report, ["caption", "layout"], 0, "复核甲", "纳入宽度");
  signoffs.submit({
    build: report.build, port: "layout", evidence: layoutEvidence,
    reviewer: "复核乙", note: "独立核对宽度证据"
  });
  const status = resolveDualSign(report, "layout", grant, signoffs);
  assert.equal(status.ready, true);
  assert.equal(status.count, 2);
  assert.deepEqual(status.adopted.map(signer => signer.reviewer), ["复核甲", "复核乙"]);
  assert.deepEqual(status.signers.map(signer => signer.source), ["scope-approval", "signoff"]);
  assert.ok(status.adopted.every(signer => signer.evidence.digest === layoutEvidence.digest));
  assert.deepEqual(status.reasons, []);
});

test("同一复核人在批准和签认中重复出现只计一次，必须另找独立复核人", async () => {
  const { report, ledger, signoffs, layoutEvidence } = await setup();
  const grant = ledger.replace(report, ["caption", "layout"], 0, "复核甲", "纳入宽度");
  signoffs.submit({ build: report.build, port: "layout", evidence: layoutEvidence, reviewer: "复核甲" });
  let status = resolveDualSign(report, "layout", grant, signoffs);
  assert.equal(status.ready, false);
  assert.equal(status.count, 1);
  assert.equal(status.duplicateReviews.length, 1);
  assert.match(status.reasons.join("；"), /重复提交.*只计一次/);
  // 另一名不同复核人签认后才齐备。
  signoffs.submit({ build: report.build, port: "layout", evidence: layoutEvidence, reviewer: "复核乙" });
  status = resolveDualSign(report, "layout", grant, signoffs);
  assert.equal(status.ready, true);
  assert.deepEqual(status.adopted.map(signer => signer.reviewer), ["复核甲", "复核乙"]);
});

test("两份签认指向不同版本或产物时不能凑成批准", async () => {
  const { report, ledger, signoffs, layoutEvidence } = await setup();
  const grant = ledger.replace(report, ["caption", "layout"], 0, "复核甲", "纳入宽度");
  // 第二份签认指向不同版本。
  signoffs.submit({
    build: report.build, port: "layout",
    evidence: altered(layoutEvidence, { version: "1.1.0" }), reviewer: "复核乙"
  });
  let status = resolveDualSign(report, "layout", grant, signoffs);
  assert.equal(status.ready, false);
  assert.equal(status.count, 1); // 只有批准记录的复核甲匹配当前证据
  assert.equal(status.mismatches.length, 1);
  assert.match(status.mismatches[0].reason, /版本 1\.1\.0/);
  assert.match(status.reasons.join("；"), /不能凑成批准/);

  // 再补一份指向不同产物摘要的签认，仍然不能凑齐。
  signoffs.submit({
    build: report.build, port: "layout",
    evidence: altered(layoutEvidence, { artifact: "layout-v2", digest: "c".repeat(64) }),
    reviewer: "复核丙"
  });
  status = resolveDualSign(report, "layout", grant, signoffs);
  assert.equal(status.ready, false);
  assert.equal(status.mismatches.length, 2);
  assert.ok(status.reasons.some(reason => /产物 layout-v2/.test(reason)));
});

test("没有批准记录时，台账中两名独立复核人对同一证据也能构成双人签认", async () => {
  const { report, signoffs, layoutEvidence } = await setup();
  signoffs.submit({ build: report.build, port: "layout", evidence: layoutEvidence, reviewer: "复核乙" });
  signoffs.submit({ build: report.build, port: "layout", evidence: layoutEvidence, reviewer: "复核丙" });
  const status = resolveDualSign(report, "layout", null, signoffs);
  assert.equal(status.ready, true);
  assert.deepEqual(status.adopted.map(signer => signer.reviewer), ["复核乙", "复核丙"]);
});

test("不同构建的签认不能用于当前构建的宽度出口", async () => {
  const { report, springReport, signoffs, layoutEvidence } = await setup();
  signoffs.submit({ build: "editor-winter", port: "layout", evidence: layoutEvidence, reviewer: "复核乙" });
  signoffs.submit({ build: "editor-winter", port: "layout", evidence: layoutEvidence, reviewer: "复核丙" });
  const winter = resolveDualSign(report, "layout", null, signoffs);
  assert.equal(winter.ready, true);
  const spring = resolveDualSign(springReport, "layout", null, signoffs);
  assert.equal(spring.count, 0);
  assert.equal(spring.ready, false);
});

test("双人签认未齐时排版确认被阻止且不写登记册，齐备后真正签发", async () => {
  const { report, ledger, signoffs, service, register, ticket, layoutEvidence } = await setup();
  ledger.replace(report, ["caption", "layout"], 0, "复核甲", "纳入宽度");
  const blockedPlan = service.prepare(report, ticket("layout-review"));
  assert.equal(blockedPlan.ready, false);
  assert.match(blockedPlan.calls.find(call => call.port === "layout").issues.join("；"), /两名相互独立的复核人/);
  const blocked = await service.confirm(report, ticket("layout-review"));
  assert.equal(blocked.status, "blocked");
  assert.equal(register.list().length, 0);

  signoffs.submit({ build: report.build, port: "layout", evidence: layoutEvidence, reviewer: "复核乙" });
  const outcome = await service.confirm(report, ticket("layout-review"));
  assert.equal(outcome.status, "confirmed");
  assert.equal(outcome.receipt.number, 1);
  assert.deepEqual(outcome.calls[1].output, { width: 12, fits: true });
  assert.equal(register.list().length, 1);
});

test("签出交接记录两名复核人及产物，复核人变化后核对键不再匹配", async () => {
  const { report, ledger, signoffs, service, register, ticket, template, workspace, layoutEvidence } = await setup();
  const journal = new HandoffJournal(new MemoryStorage(), signoffs);
  const grant = ledger.replace(report, ["caption", "layout"], 0, "复核甲", "双人排版");
  signoffs.submit({ build: report.build, port: "layout", evidence: layoutEvidence, reviewer: "复核乙" });
  const { receipt } = await service.confirm(report, ticket("layout-review"));
  const issued = journal.save(report, grant, receipt, ticket("layout-review"), template);
  assert.equal(issued.status, "issued");
  const record = issued.record;
  assert.deepEqual(record.signers.map(signer => [signer.reviewer, signer.source]), [
    ["复核甲", "scope-approval"], ["复核乙", "signoff"]
  ]);
  assert.deepEqual(record.signers.map(signer => signer.evidence.digest), [layoutEvidence.digest, layoutEvidence.digest]);

  const ok = recheckHandoff(record, report, grant, register, workspace.host, signoffs);
  assert.equal(ok.current, true);
  assert.equal(sameAdoptedSigners(record.signers, resolveDualSign(report, "layout", grant, signoffs)), true);

  // 批准版次换人但出口证据不变：实际采用的第一名复核人已变化，交接不能继续核对通过。
  const changedGrant = ledger.replace(report, ["caption", "layout"], 1, "复核丁", "更换批准复核人");
  const changedStatus = resolveDualSign(report, "layout", changedGrant, signoffs);
  assert.deepEqual(changedStatus.adopted.map(signer => signer.reviewer), ["复核丁", "复核乙"]);
  assert.equal(sameAdoptedSigners(record.signers, changedStatus), false);
  const changedRecheck = recheckHandoff(record, report, changedGrant, register, workspace.host, signoffs);
  assert.equal(changedRecheck.current, false);
  assert.match(changedRecheck.reason, /复核人或对应产物/);
});

test("recheckHandoff 端到端核对双人凭据，撤出宽度后停止", async () => {
  const ctx = await setup();
  const { report, ledger, signoffs, service, register, ticket, template, workspace, layoutEvidence } = ctx;
  const journal = new HandoffJournal(new MemoryStorage(), signoffs);
  const grant = ledger.replace(report, ["caption", "layout"], 0, "复核甲", "双人排版");
  signoffs.submit({ build: report.build, port: "layout", evidence: layoutEvidence, reviewer: "复核乙" });
  const { receipt } = await service.confirm(report, ticket("layout-review"));
  const issued = journal.save(report, grant, receipt, ticket("layout-review"), template);
  assert.equal(issued.status, "issued");
  const current = recheckHandoff(issued.record, report, grant, register, workspace.host, signoffs);
  assert.equal(current.current, true);
  assert.match(current.reason, /复核人：复核甲、复核乙/);

  const reduced = ledger.replace(report, ["caption"], 1, "复核甲", "撤出宽度");
  const stopped = recheckHandoff(issued.record, report, reduced, register, workspace.host, signoffs);
  assert.equal(stopped.current, false);
});
