/**
 * 设备凭据在 DSH credentials 里的受控存取。
 *
 * 记录 key 为 `astronexus-client-agent/device`，kind 固定为 grant，payload 带 agentId、
 * device token、过期时间、云端基址和云端分配的 label。token 只写进 credentials，
 * 不进入普通配置、日志或状态接口；配对码永远不写进记录。
 */
import { CREDENTIAL_KEY } from "./constants.js";
import { ClientAgentError, messageOf } from "./errors.js";

/**
 * @param credentials - ctx.credentials / ctx.get("credentials")。
 * @param key - 记录 key，测试可覆盖。
 * @returns {Promise<{status:"missing"}|{status:"invalid"}|{status:"ok",credential:object}>}
 */
export async function readDeviceCredential(credentials, key = CREDENTIAL_KEY) {
  let record;
  try {
    record = await credentials.readRecord(key);
  } catch (error) {
    throw new ClientAgentError(`could not read the device credential from DSH credentials: ${messageOf(error)}`, {
      retryable: true,
      code: "credential-read",
    });
  }
  if (record === undefined) return { status: "missing" };
  if (
    record === null
    || typeof record !== "object"
    || record.kind !== "grant"
    || record.payload === null
    || typeof record.payload !== "object"
    || Array.isArray(record.payload)
  ) {
    return { status: "invalid" };
  }
  const payload = record.payload;
  const agentId = typeof payload.agentId === "string" ? payload.agentId.trim() : "";
  const token = typeof payload.token === "string" ? payload.token : "";
  const cloudBaseUrl = typeof payload.cloudBaseUrl === "string" ? payload.cloudBaseUrl.trim() : "";
  if (agentId === "" || token === "" || cloudBaseUrl === "") return { status: "invalid" };
  return {
    status: "ok",
    credential: {
      agentId,
      token,
      tokenExpiresAt:
        typeof payload.tokenExpiresAt === "number" && Number.isFinite(payload.tokenExpiresAt)
          ? payload.tokenExpiresAt
          : null,
      cloudBaseUrl,
      deviceLabel: typeof payload.deviceLabel === "string" && payload.deviceLabel !== "" ? payload.deviceLabel : null,
    },
  };
}

/**
 * 用 modifyRecord 串行写入整条记录。写入前检查 store 是否可写，失败时给出可操作的错误。
 * @param credentials - ctx.credentials / ctx.get("credentials")。
 * @param credential - { agentId, token, tokenExpiresAt, cloudBaseUrl, deviceLabel? }。
 * @param key - 记录 key，测试可覆盖。
 * @returns 写入后的 grant 记录。
 */
export async function writeDeviceCredential(credentials, credential, key = CREDENTIAL_KEY) {
  if (typeof credentials.modifyRecord !== "function") {
    throw new ClientAgentError("DSH credentials does not support record writes", {
      retryable: false,
      code: "credential-write",
    });
  }
  let info;
  if (typeof credentials.describeRecord === "function") {
    try {
      info = await credentials.describeRecord(key);
    } catch {
      // 描述失败不阻止写入；modifyRecord 自己会给出权威结果。
    }
  }
  if (info !== undefined && info !== null && info.writable === false) {
    throw new ClientAgentError("the DSH credentials store is not writable; the device token cannot be saved", {
      retryable: false,
      code: "credential-read-only",
    });
  }
  const payload = {
    schemaVersion: 1,
    agentId: credential.agentId,
    token: credential.token,
    tokenExpiresAt:
      typeof credential.tokenExpiresAt === "number" && Number.isFinite(credential.tokenExpiresAt)
        ? credential.tokenExpiresAt
        : null,
    cloudBaseUrl: credential.cloudBaseUrl,
    deviceLabel: typeof credential.deviceLabel === "string" && credential.deviceLabel !== "" ? credential.deviceLabel : null,
    updatedAt: new Date().toISOString(),
  };
  try {
    const record = await credentials.modifyRecord(key, async () => ({ kind: "grant", payload }));
    if (record === undefined) {
      throw new Error("the DSH credentials store declined the record");
    }
    return record;
  } catch (error) {
    throw new ClientAgentError(`could not save the device credential to DSH credentials: ${messageOf(error)}`, {
      retryable: false,
      code: "credential-write",
    });
  }
}
