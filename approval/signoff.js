import { canonical } from "../contract/fields.js";
import { readSignoffJournal, readSignoff } from "../contract/signoff.js";
import { readPortIdentity } from "../contract/identity.js";
import { reportRow } from "../audit/report.js";
import { portIdentity } from "../audit/port.js";

// 本工作台只对排版宽度出口强制双人签认（README 业务样例第 3 步的 width 出口）。
// 策略集中在此，测试或后续出口可以注入自己的端口集合。
export const DUAL_SIGN_PORTS = Object.freeze(["layout"]);
export const DUAL_SIGN_REQUIRED = 2;

export function isDualSignPort(portId, policy = DUAL_SIGN_PORTS) {
  return policy.includes(portId);
}

export function normalizeReviewer(name) {
  return typeof name === "string" ? name.trim() : "";
}

export function sameEvidence(left, right) {
  return Boolean(left && right) && canonical(left) === canonical(right);
}

export function evidenceLabel(evidence) {
  if (!evidence) return "无证据身份";
  const digest = typeof evidence.digest === "string" ? evidence.digest.slice(0, 12) : "?";
  return "版本 " + evidence.version + " / 产物 " + evidence.artifact + " / 摘要 " + digest;
}

function journalRecords(journal) {
  if (!journal) return [];
  if (Array.isArray(journal)) return journal;
  if (typeof journal.list === "function") return journal.list();
  return [];
}

// 签认台账：只追加、编号连续、按本地存储持久化，与批准/确认/交接台账同一模式。
export class SignoffJournal {
  constructor(storage, clock = () => new Date().toISOString()) {
    this.storage = storage;
    this.clock = clock;
    this.storageKey = "module-surface.signoffs.v1";
  }

  list() {
    const raw = this.storage.getItem(this.storageKey);
    if (raw == null) return [];
    return readSignoffJournal(JSON.parse(raw));
  }

  forBuild(build) {
    return this.list().filter(row => row.build === build);
  }

  forPort(build, port) {
    return this.list().filter(row => row.build === build && row.port === port);
  }

  // 提交一条复核签认。同一复核人对同一份证据的重复提交幂等，只保留一条。
  submit(input) {
    const reviewer = normalizeReviewer(input?.reviewer);
    if (!reviewer) throw new Error("请填写复核人");
    const note = typeof input.note === "string" ? input.note.trim() : "";
    const evidence = readPortIdentity(input.evidence, "signoff.evidence");
    const build = input.build;
    const port = input.port;
    if (typeof build !== "string" || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(build)) {
      throw new Error("签认缺少有效的构建标识");
    }
    if (typeof port !== "string" || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(port)) {
      throw new Error("签认缺少有效的出口标识");
    }

    const entries = this.list();
    const duplicate = entries.find(row => {
      return row.build === build && row.port === port
        && normalizeReviewer(row.reviewer) === reviewer
        && sameEvidence(row.evidence, evidence);
    });
    if (duplicate) return { status: "duplicate", record: duplicate };
    if (entries.length >= 5000) throw new Error("签认记录已满，需要归档");

    const record = readSignoff({
      number: entries.length + 1,
      build,
      port,
      reviewer,
      note,
      at: this.clock(),
      evidence
    }, "newSignoff");
    this.storage.setItem(this.storageKey, JSON.stringify({
      schema: 1,
      signoffs: [...entries, record]
    }));
    return { status: "issued", record };
  }
}

// 汇总一个双人签认出口当前可采用的签认结论：
//  - 现行批准版次中保存该出口身份的 operator 是第一名复核人（现有批准记录的那个结论）；
//  - 签认台账中指向同一构建/出口且证据身份完全一致的记录是后续独立复核；
//  - 同一复核人重复出现只计一次（保留最早一条）；
//  - 证据的版本/ABI/产物/摘要任一不同都不能凑成批准，只进入不符清单。
export function resolveDualSign(report, portId, approval, journal, policy = DUAL_SIGN_PORTS) {
  const row = reportRow(report, portId);
  const currentEvidence = row && row.eligible ? portIdentity(row) : null;
  const permit = approval?.ports?.find(port => port.port === portId) ?? null;
  const required = currentEvidence ?? permit ?? null;

  const matching = [];
  const mismatches = [];
  const rawAttestations = [];

  const consider = (source, ref, at, reviewerRaw, evidence) => {
    const reviewer = normalizeReviewer(reviewerRaw);
    if (!reviewer || !evidence) return;
    const attestation = { reviewer, source, ref, at: at ?? null, evidence };
    rawAttestations.push(attestation);
    if (required && sameEvidence(evidence, required)) {
      matching.push(attestation);
    } else {
      mismatches.push({
        ...attestation,
        reason: "签认指向 " + evidenceLabel(evidence) + "，与当前出口证据 "
          + evidenceLabel(required) + " 不同，不能凑成批准"
      });
    }
  };

  if (permit) {
    consider("scope-approval", "批准 #" + approval.revision, approval.at, approval.operator, permit);
  }

  for (const signature of journalRecords(journal)) {
    if (signature.build !== report.build || signature.port !== portId) continue;
    consider("signoff", "签认 #" + signature.number, signature.at, signature.reviewer, signature.evidence);
  }

  // 同一复核人在同一份证据上的多次签认只算一次。
  const firstByReviewer = new Map();
  const duplicateReviews = [];
  for (const attestation of matching) {
    if (firstByReviewer.has(attestation.reviewer)) {
      duplicateReviews.push({ reviewer: attestation.reviewer, ref: attestation.ref });
    } else {
      firstByReviewer.set(attestation.reviewer, attestation);
    }
  }
  const signers = [...firstByReviewer.values()];
  const ready = signers.length >= DUAL_SIGN_REQUIRED;
  const adopted = ready ? signers.slice(0, DUAL_SIGN_REQUIRED) : [];

  const reasons = [];
  if (!ready) {
    reasons.push(
      "排版宽度出口需要两名相互独立的复核人签认同一份出口证据，当前有效签认 "
      + signers.length + "/" + DUAL_SIGN_REQUIRED
    );
    if (signers.length === 1) {
      reasons.push(
        "复核人「" + signers[0].reviewer + "」的签认已计入，还需要另一名不同复核人对同一证据提交独立签认"
      );
    }
  }
  for (const duplicate of duplicateReviews) {
    reasons.push("复核人「" + duplicate.reviewer + "」重复提交（" + duplicate.ref
      + "）只计一次，不能当作第二名复核人");
  }
  for (const mismatch of mismatches) {
    reasons.push(mismatch.ref + "（" + mismatch.reviewer + "）" + mismatch.reason);
  }

  return {
    port: portId,
    required,
    policy: isDualSignPort(portId, policy),
    ready,
    count: signers.length,
    requiredCount: DUAL_SIGN_REQUIRED,
    signers,
    adopted,
    duplicateReviews,
    mismatches,
    reasons
  };
}

// 交接/复验使用的稳定核对键：复核人 + 其签认对应的完整产物证据。
export function signerCheckKey(signer) {
  return canonical({ reviewer: normalizeReviewer(signer?.reviewer), evidence: signer?.evidence ?? null });
}

export function sameAdoptedSigners(recordSigners, status) {
  const recorded = (recordSigners ?? []).map(signerCheckKey).sort();
  const current = (status?.adopted ?? []).map(signerCheckKey).sort();
  return recorded.length === current.length && recorded.every((key, index) => key === current[index]);
}
