import { canonical } from "../contract/fields.js";
import { describeShape } from "../contract/abi.js";
import {
  badge, bulletList, button, codeText, details, displayTime, gridTable,
  labelledInput, message, node, optionList, panel
} from "./dom.js";

function sourceRows(template, draft) {
  return template.slots.map(slot => {
    const value = draft.values.find(value => value.id === slot.id);
    return [
      slot.label,
      node("span", {}, codeText(slot.call), slot.member ? " / " + slot.member : ""),
      describeShape(slot.shape),
      value ? codeText(canonical(value.value)) : "—"
    ];
  });
}

function digestShort(digest) {
  return typeof digest === "string" && digest.length > 16 ? digest.slice(0, 16) + "…" : (digest ?? "—");
}

function signersTable(signers, label) {
  if (!signers?.length) return null;
  return gridTable(
    ["复核人", "结论来源", "记录", "签认时间", "证据版本", "对应产物", "产物摘要"],
    signers.map(signer => [
      node("strong", { class: "signer-name" }, signer.reviewer),
      badge(signer.source === "scope-approval" ? "批准记录" : "独立签认",
        signer.source === "scope-approval" ? "accent" : "good"),
      signer.ref,
      displayTime(signer.at),
      codeText(signer.evidence?.version ?? "—"),
      codeText(signer.evidence?.artifact ?? "—"),
      codeText(digestShort(signer.evidence?.digest))
    ]),
    label
  );
}

function receiptOptions(state) {
  return [
    { id: "", label: "请选择确认单" },
    ...state.receipts().map(receipt => ({
      id: String(receipt.number),
      label: "#" + receipt.number + " · " + displayTime(receipt.at)
    }))
  ];
}

function lastHandoff(state) {
  const { template, receipt } = state.data();
  if (!receipt || !template) return null;
  const record = state.journal.find(template.id, receipt.number);
  return record ? message("此确认单已有交接 #" + record.number + "。") : null;
}

function handoffEditor(state) {
  const section = panel("排版交接", "按当前批准重新核对已签发确认单，再将确认结果填入编辑部栏位。");
  const template = state.template();
  if (!template) {
    section.append(message("当前宿主未设置交接模板。"));
    return section;
  }
  const draft = state.preview();
  section.append(node("div", { class: "filter-form" },
    labelledInput("select", "handoff-template", "交接模板", {},
      optionList(state.templates(), template.id)),
    labelledInput("select", "handoff-receipt", "来源确认单", {},
      optionList(receiptOptions(state), String(state.selectedReceipt ?? "")))
  ));
  section.append(
    gridTable(["编辑栏位", "来源", "类型", "已确认值"], sourceRows(template, draft), "交接栏位"),
    node("div", { class: "ticket-state" },
      badge(draft.ready ? "可交接" : "待满足", draft.ready ? "good" : "bad"),
      button("签发交接", "issue-handoff", {
        id: "issue-handoff", disabled: !draft.ready, primary: true
      })
    )
  );
  if (draft.signers?.length) {
    section.append(node("div", { class: "signer-block" },
      node("p", { class: "muted" }, "签发将采用以下两名独立复核人及其同一份出口产物证据，并写入交接记录供复验。"),
      signersTable(draft.signers, "本次交接实际采用的复核人")
    ));
  }
  if (draft.reasons.length) section.append(bulletList(draft.reasons));
  const previous = lastHandoff(state);
  if (previous) section.append(previous);
  return section;
}

function recordedFields(record) {
  const rows = record.values.map(value => [
    value.label,
    codeText(value.port),
    codeText(canonical(value.value))
  ]);
  return details("看已签发的值", gridTable(["栏目", "确认出口", "值"], rows, "已签发的交接值"));
}

function recordedSigners(record) {
  if (!record.signers?.length) {
    return details("核对两名复核人及产物", message("该交接记录没有双人签认凭据。", "bad"));
  }
  return details("核对实际采用的两名复核人及产物",
    signersTable(record.signers, "交接记录的双人签认凭据"), true);
}

function handoffHistory(state) {
  const section = panel("已签发交接");
  const history = state.past();
  if (!history.length) {
    section.append(message("当前构建没有交接记录。"));
    return section;
  }
  section.append(gridTable(["交接", "确认单", "当前适用性", "交接值与签认凭据"], history.map(({ record, status }) => [
    node("div", {}, "#" + record.number + " · " + record.label,
      node("div", { class: "muted" }, displayTime(record.at))),
    button("#" + record.receipt, "open-receipt", { key: record.receipt }),
    node("div", {}, badge(status.current ? "仍可使用" : "停止使用", status.current ? "good" : "bad"),
      node("div", { class: "muted" }, status.reason)),
    node("div", { class: "record-details" }, recordedFields(record), recordedSigners(record))
  ]), "交接历史"));
  return section;
}

export function handoffView(model) {
  return node("div", { class: "stack" }, handoffEditor(model.handoffs), handoffHistory(model.handoffs));
}
