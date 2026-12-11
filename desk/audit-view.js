import { describeSignature } from "../contract/abi.js";
import { printInterval } from "../contract/version.js";
import { describeWitness } from "../evidence/index.js";
import { sameEvidence } from "../approval/signoff.js";
import { scopePreview } from "./scope-preview.js";
import {
  badge, bulletList, button, codeText, definitions, details, displayTime, gridTable,
  labelledInput, message, node, optionList, panel
} from "./dom.js";

const filters = [
  { id: "all", label: "全部出口" },
  { id: "eligible", label: "可批准" },
  { id: "held", label: "已隔离" },
  { id: "approved", label: "当前批准" }
];

const groups = {
  declaration: "声明",
  host: "宿主",
  artifact: "产物",
  witness: "见证",
  build: "构建"
};

function countTile(title, count, kind) {
  return node("div", { class: "metric " + kind },
    node("span", {}, title), node("strong", {}, String(count))
  );
}

export function auditSummary(report, session) {
  const section = node("section", { class: "metrics", "aria-label": "当前构建出口统计" });
  const { counts } = report;
  section.append(
    countTile("公开声明", counts.declared, ""),
    countTile("实际公开", counts.public, ""),
    countTile("可批准", counts.eligible, "good"),
    countTile("已隔离", counts.held, "bad"),
    countTile("当前批准", session.original.size, "accent")
  );
  const breakdown = Object.entries(report.findings).map(([group, count]) => {
    return badge((groups[group] ?? group) + " " + count, "bad");
  });
  const legend = node("div", { class: "chips" }, breakdown);
  const metadata = node("div", { class: "audit-meta" },
    node("span", {}, "内部接口 " + counts.internal + " 项"),
    legend
  );
  return [section, metadata];
}

function describePort(row) {
  const declaration = row.declaration;
  const actual = row.actual;
  const facts = definitions([
    ["声明", declaration ? declaration.capability + " · " + declaration.version.text : "无"],
    ["声明 ABI", declaration ? describeSignature(declaration.abi) : null],
    ["宿主版本范围", declaration ? printInterval(declaration.host) : null],
    ["实际出口", actual ? actual.capability + " · " + actual.version.text + " · " + actual.visibility : "缺少"],
    ["实际 ABI", actual ? describeSignature(actual.abi) : null],
    ["实际产物", row.artifact ? row.artifact.id + " · " + row.artifact.size + " 字节" : null],
    ["产物 SHA-256", row.artifact ? codeText(row.artifact.digest) : null],
    ["见证", describeWitness(row.witness)]
  ]);
  const issues = row.issues.map(issue => (groups[issue.group] ?? issue.group) + " · " + issue.text);
  return details("证据与契约", node("div", { class: "port-facts" },
    facts, issues.length ? bulletList(issues) : null
  ));
}

function portCard(row, session) {
  const checkbox = node("input", {
    type: "checkbox",
    id: "approve-" + row.id,
    "data-port": row.id,
    disabled: !row.eligible || session.stale,
    checked: session.selection.has(row.id)
  });
  const approved = session.original.has(row.id);
  const selected = session.selection.has(row.id);
  const flags = [
    badge(row.eligible ? "可批准" : "隔离", row.eligible ? "good" : "bad")
  ];
  if (approved) flags.push(badge("当前批准", "accent"));
  if (selected !== approved) flags.push(badge(selected ? "待批准" : "待撤出", "warning"));
  const heading = node("div", { class: "port-title" },
    node("h3", {}, row.label), codeText(row.id)
  );
  return node("article", { class: "port-card", "data-port-row": row.id },
    node("div", { class: "port-heading" },
      heading, node("div", { class: "chips" }, flags)
    ),
    describePort(row),
    node("label", { class: "selection", for: checkbox.id }, checkbox, "纳入批准范围")
  );
}

function approvalEditor(model) {
  const session = model.session;
  const stats = session.summary();
  const section = panel("批准范围", "保存后会整体替换该构建现行的出口批准。");
  if (stats.stale) {
    section.append(
      message("批准记录已更新，当前表单的选择已过期。", "warning"),
      button("重新读取范围", "reload-scope", { id: "reload-scope" })
    );
  }
  const current = session.last ? "当前 #" + session.last.revision : "尚无批准记录";
  section.append(definitions([
    ["现行版次", current],
    ["待保存范围", stats.count + " 项"],
    ["审批变动", "新增 " + stats.granted + " / 撤出 " + stats.withdrawn]
  ]));
  section.append(node("div", { class: "actions" },
    button("选中可批准项", "select-all", { id: "select-all", disabled: stats.stale }),
    button("清空选择", "clear-selection", { id: "clear-selection", disabled: stats.stale }),
    button("还原", "reset-selection", { id: "reset-selection", disabled: !stats.dirty })
  ));
  const form = node("form", { id: "scope-form" },
    labelledInput("input", "operator", "复核人", {
      value: model.operator, required: "", maxlength: 160, autocomplete: "off", disabled: stats.stale
    }),
    labelledInput("input", "reason", "批准理由", {
      value: model.reason, required: "", maxlength: 300, autocomplete: "off", disabled: stats.stale
    }),
    button("保存批准范围", null, {
      id: "save-scope", primary: true, type: "submit",
      disabled: stats.stale || (!stats.dirty && session.last !== null)
    })
  );
  section.append(form);
  return section;
}

function digestShort(digest) {
  return typeof digest === "string" && digest.length > 16 ? digest.slice(0, 16) + "…" : (digest ?? "—");
}

function signerTable(status) {
  if (!status.signers.length) {
    return message("尚无复核人对当前出口证据的有效签认；保存含该出口的批准范围后，批准复核人计为第一名。");
  }
  return gridTable(
    ["复核人", "结论来源", "记录", "时间", "对应产物证据"],
    status.signers.map(signer => [
      node("strong", { class: "signer-name" }, signer.reviewer),
      badge(signer.source === "scope-approval" ? "批准记录" : "独立签认",
        signer.source === "scope-approval" ? "accent" : "good"),
      signer.ref,
      displayTime(signer.at),
      codeText(signer.evidence.version + " · " + signer.evidence.artifact + " · " + digestShort(signer.evidence.digest))
    ]),
    "已计入的独立复核人"
  );
}

function signoffLedgerTable(model, portId, status) {
  const records = model.signoffRecords(portId);
  if (!records.length) return message("签认台账中还没有该出口的独立签认记录。");
  return gridTable(
    ["编号", "复核人", "备注", "提交时间", "签认版本", "对应产物", "证据核对"],
    records.map(record => [
      "#" + record.number,
      record.reviewer,
      record.note || "—",
      displayTime(record.at),
      codeText(record.evidence.version),
      codeText(record.evidence.artifact + " · " + digestShort(record.evidence.digest)),
      badge(sameEvidence(record.evidence, status.required) ? "同一份证据" : "证据不一致",
        sameEvidence(record.evidence, status.required) ? "good" : "bad")
    ]),
    "宽度出口签认台账"
  );
}

function signoffCard(model, portId) {
  const row = model.report.rows.find(item => item.id === portId);
  const status = model.dualStatus(portId);
  const card = node("article", { class: "signoff-card", id: "signoff-" + portId, "data-signoff-port": portId });
  card.append(node("div", { class: "port-heading" },
    node("div", { class: "port-title" },
      node("h3", {}, "排版宽度 · 两人签认"),
      codeText(portId)
    ),
    node("div", { class: "chips" },
      badge(status.ready ? "双人签认完成 " + status.count + "/" + status.requiredCount
        : "双人签认待满足 " + status.count + "/" + status.requiredCount,
        status.ready ? "good" : "warning"),
      status.mismatches.length ? badge("存在证据不符", "bad") : null
    )
  ));
  if (status.required) {
    card.append(definitions([
      ["签认对象", (row?.label ?? portId)],
      ["证据版本", status.required.version],
      ["宿主能力", status.required.capability],
      ["对应产物", status.required.artifact],
      ["产物 SHA-256", codeText(status.required.digest)]
    ]));
  }
  card.append(signerTable(status));
  if (!status.ready || status.mismatches.length || status.duplicateReviews.length) {
    card.append(bulletList(status.reasons));
  }
  const form = node("form", { id: "signoff-form", class: "signoff-form", "data-port": portId });
  form.append(
    labelledInput("input", "signoff-reviewer", "独立复核人姓名（与批准复核人不同）", {
      value: model.signoffReviewer, required: "", maxlength: 160, autocomplete: "off"
    }),
    labelledInput("input", "signoff-note", "签认备注（可选）", {
      value: model.signoffNote, maxlength: 300, autocomplete: "off"
    }),
    node("div", { class: "actions" },
      button("提交第二份签认", null, { id: "submit-signoff", primary: true, type: "submit" }))
  );
  card.append(form);
  card.append(details("查看签认台账与逐条产物核对", signoffLedgerTable(model, portId, status)));
  return card;
}

export function signoffPanel(model) {
  const portIds = model.dualPortIds();
  if (!portIds.length) return null;
  const section = panel("排版宽度出口 · 双人签认",
    "宽度出口须由两名相互独立的复核人对同一份出口证据（版本、ABI、产物与摘要）分别签认。"
      + "同一复核人重复提交只计一次；两份签认指向不同版本或产物时不能凑成批准。");
  for (const portId of portIds) section.append(signoffCard(model, portId));
  return section;
}

export function auditView(model) {
  const section = panel("公开出口");
  const controls = node("form", { id: "filter-form", class: "filter-form" },
    labelledInput("select", "port-filter", "批准状态", {}, optionList(filters, model.filter)),
    labelledInput("input", "port-query", "搜索名称或能力", {
      value: model.query, type: "search", maxlength: 64
    }),
    button("筛选", null, { type: "submit", id: "filter-ports" })
  );
  const rows = model.visiblePorts();
  section.append(
    controls,
    node("p", { class: "muted", id: "port-count" }, "显示 " + rows.length + " / " + model.report.rows.length + " 项"),
    node("div", { class: "port-list" }, rows.map(row => portCard(row, model.session)))
  );
  if (!rows.length) section.append(message("当前条件下没有出口。"));
  return node("div", { class: "stack" },
    node("div", { class: "columns" }, section, approvalEditor(model)),
    signoffPanel(model),
    scopePreview(model)
  );
}

const changeNames = {
  added: "新增",
  removed: "移除",
  changed: "变化",
  same: "相同"
};

function comparisonRow(row) {
  const versionAndEligibility = port => {
    if (!port) return "无";
    return (port.declaration?.version.text ?? "未声明") + " · " + (port.eligible ? "可批准" : "隔离");
  };
  return [
    codeText(row.id),
    badge(changeNames[row.kind], row.kind === "same" ? "neutral" : "warning"),
    versionAndEligibility(row.before),
    versionAndEligibility(row.after),
    row.changes.join("、") || "—"
  ];
}

export function compareView(model) {
  const section = panel("构建比较", "各构建使用自己的声明、产物与见证，各自计算可批准范围。");
  const entries = model.buildChoices.filter(entry => entry.id !== model.report.build);
  if (!entries.length) {
    section.append(message("当前目录只有一份构建。"));
    return section;
  }
  section.append(node("form", { id: "compare-form", class: "filter-form" },
    labelledInput("select", "compare-build", "对照构建", {}, optionList(entries, model.baselineId)),
    button("比较出口", null, { id: "compare-submit", primary: true, type: "submit" })
  ));
  if (model.baseline) {
    const { previous, rows } = model.baseline;
    section.append(gridTable([
      "出口", "变化", previous.label, model.report.label, "差异项"
    ], rows.map(comparisonRow), "出口构建差异"));
  }
  return section;
}
