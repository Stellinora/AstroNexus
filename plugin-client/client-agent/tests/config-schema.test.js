import assert from "node:assert/strict";
import { test } from "node:test";

import { CONFIG_DEFAULTS, createConfigSchema } from "../lib/config-schema.js";

/** 只记录链式元数据的假 Schemastery 构造器；不验证真实校验语义。 */
function fakeZ() {
  const schema = (type, meta = {}) => ({
    type,
    meta,
    inner: undefined,
    list: undefined,
    default(value) {
      this.meta.default = value;
      return this;
    },
    description(value) {
      this.meta.description = value;
      return this;
    },
    role(value) {
      this.meta.role = value;
      return this;
    },
    volatile() {
      this.meta.volatile = true;
      return this;
    },
  });
  return {
    string: () => schema("string"),
    number: () => schema("number"),
    array: (inner) => {
      const node = schema("array");
      node.inner = inner;
      return node;
    },
    union: (values) => {
      const node = schema("union");
      node.list = [...values];
      return node;
    },
    object: (dict) => ({ type: "object", dict }),
  };
}

test("Config exposes the expected native-schema fields and metadata", () => {
  const root = createConfigSchema(fakeZ());
  assert.equal(root.type, "object");
  const fields = root.dict;
  assert.deepEqual(Object.keys(fields).sort(), [
    "agentPreset",
    "allowedRoots",
    "approvalPolicy",
    "approvalWaitMs",
    "cloudBaseUrl",
    "declaredCapabilities",
    "pairingCode",
    "permissionPreset",
    "workingDirectory",
  ]);

  for (const [name, node] of Object.entries(fields)) {
    assert.equal(node.meta.volatile, true, `${name} should be volatile`);
    assert.equal(typeof node.meta.description, "string", `${name} should have a description`);
    assert.ok(node.meta.description.length > 0);
  }

  assert.equal(fields.cloudBaseUrl.type, "string");
  assert.equal(fields.cloudBaseUrl.meta.default, "");
  assert.equal(fields.cloudBaseUrl.meta.role, undefined);

  assert.equal(fields.pairingCode.type, "string");
  assert.equal(fields.pairingCode.meta.role, "secret");
  assert.equal(fields.pairingCode.meta.default, "");

  assert.equal(fields.allowedRoots.type, "array");
  assert.equal(fields.allowedRoots.inner.type, "string");
  assert.deepEqual(fields.allowedRoots.meta.default, []);

  assert.equal(fields.declaredCapabilities.type, "array");
  assert.equal(fields.declaredCapabilities.inner.type, "string");
  assert.deepEqual(fields.declaredCapabilities.meta.default, []);

  assert.equal(fields.workingDirectory.type, "string");
  assert.equal(fields.workingDirectory.meta.default, "");
  assert.equal(fields.agentPreset.type, "string");
  assert.equal(fields.agentPreset.meta.default, "");
  assert.equal(fields.permissionPreset.type, "string");
  assert.equal(fields.permissionPreset.meta.default, "danger-full-access");

  assert.equal(fields.approvalPolicy.type, "union");
  assert.deepEqual(fields.approvalPolicy.list, ["ask", "never"]);
  assert.equal(fields.approvalPolicy.meta.default, "ask");

  assert.equal(fields.approvalWaitMs.type, "number");
  assert.equal(fields.approvalWaitMs.meta.default, 60_000);

  for (const [name, value] of Object.entries(CONFIG_DEFAULTS)) {
    assert.deepEqual(fields[name].meta.default, value, `CONFIG_DEFAULTS.${name} should match the schema default`);
  }
});
