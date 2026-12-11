import { fields, id, textValue, digest } from "./fields.js";
import { parseSignature } from "./abi.js";

// 出口证据身份：一份具体声明/产物契约。批准端口、双人签认和交接凭据
// 都以这组字段的规范序列化结果判断是否指向同一份出口证据。
export const PORT_IDENTITY_FIELDS = ["port", "capability", "version", "abi", "artifact", "digest"];

export function readPortIdentity(raw, path) {
  fields(raw, PORT_IDENTITY_FIELDS, path);
  parseSignature(raw.abi, path + ".abi");
  return {
    port: id(raw.port, path + ".port"),
    capability: id(raw.capability, path + ".capability"),
    version: textValue(raw.version, path + ".version", 32),
    abi: raw.abi,
    artifact: id(raw.artifact, path + ".artifact"),
    digest: digest(raw.digest, path + ".digest")
  };
}
