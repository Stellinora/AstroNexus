import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, resolveRoot } from "../index.js";

const store = await mkdtemp(join(tmpdir(), "ws-"));
const tools = {}, cmds = {}, provided = {};
const hooks = {};
apply({
  tools: { register: (t) => { tools[t.name] = t; return () => {}; } },
  commands: { register: (c) => { cmds[c.name] = c; return () => {}; } },
  effect: (fn) => fn() ?? (() => {}),
  provide: (name, value) => { provided[name] = value; },
  on: (name, listener) => { (hooks[name] ||= []).push(listener); return () => {}; },
}, { storeRoot: store, tenant: "acme", preset: "standard", dbPath: join(store, "memory.db") });
const exec = { signal: { throwIfAborted() {} } };
const execWithAgent = { signal: { throwIfAborted() {} }, agent: { id: "session-test" } };
let failures = 0;
let passed = 0;
let skipped = 0;
const check = (label, cond, detail = "") => { if (!cond) { failures++; console.log("✗", label, detail); } else { passed++; console.log("✓", label); } };
const skip = (label, reason = "") => { skipped++; console.log("○", label, reason); };

const preExecute = hooks["tools/pre-execute"]?.[0];
const allowNext = async () => ({ kind: "allow" });
check("注册了目录改动的 owner 审批 hook", typeof preExecute === "function");
const addApproval = await preExecute?.({
  name: "workspace_root_add",
  arguments: { workspace: "acme", device: "example-pc", path: "D:\\Projects", mode: "rw" },
}, allowNext);
check(
  "加入目录需要 owner 审批",
  addApproval?.kind === "ask" && /D:\\Projects/.test(String(addApproval?.reason ?? ""))
    && /D:\\Projects/.test(String(addApproval?.displayReason?.zh ?? "")),
  JSON.stringify(addApproval),
);
const listDecision = await preExecute?.({ name: "workspace_roots", arguments: { workspace: "acme" } }, allowNext);
check("读取目录名单不被审批拦截", listDecision?.kind === "allow");
const removeApproval = await preExecute?.({ name: "workspace_root_remove", arguments: { workspace: "acme", name: "api" } }, allowNext);
check("移除目录需要 owner 审批", removeApproval?.kind === "ask" && /api/.test(String(removeApproval?.reason ?? "")));
const grantApproval = await preExecute?.({
  name: "workspace_task_grant",
  arguments: { device: "example-pc", path: "/srv/one-off", mode: "rw" },
}, allowNext);
check(
  "临时目录授权需要 owner 审批",
  grantApproval?.kind === "ask" && /one-off/.test(String(grantApproval?.displayReason?.zh ?? "")),
  JSON.stringify(grantApproval),
);

const w = await tools.workspace_create.execute({ name: "acme" }, exec);
check("建工作区", w.created && w.roots.length === 0, JSON.stringify(w.trustRoot));
const w2 = await tools.workspace_create.execute({ name: "acme" }, exec);
check("重名复用", w2.created === false && w2.workspaceId === w.workspaceId);

// A permanent root is written only when the caller explicitly marks it permanent. A missing flag
// must leave workspace.json byte-for-byte untouched (this is the gate that keeps device-reported
// candidates and task-scoped grants out of the permanent trust root).
const beforePermanentGate = await readFile(join(store, w.workspaceId, "workspace.json"), "utf8");
let noPermanent = "";
try {
  await tools.workspace_root_add.execute(
    { workspace: "acme", device: "example-pc", path: "/srv/not-permanent" },
    exec,
  );
} catch (error) {
  noPermanent = error.message;
}
const afterPermanentGate = await readFile(join(store, w.workspaceId, "workspace.json"), "utf8");
check(
  "未显式 permanent 时不写 workspace.json",
  noPermanent.includes("permanent") && beforePermanentGate === afterPermanentGate,
  noPermanent,
);

const a = await tools.workspace_root_add.execute({ workspace: "acme", device: "example-pc", path: "/srv/acme-api", name: "api", permanent: true }, exec);
const b = await tools.workspace_root_add.execute({ workspace: "acme", device: "example-pc", path: "/srv/acme-web", name: "web", permanent: true }, exec);
check("同设备两个仓库目录都是 primary", a.changed && b.changed && b.rootCount === 2);
check("Windows 路径可挂", (await tools.workspace_root_add.execute({ workspace: "acme", device: "pc", path: "D:\\code\\w", name: "w-pc", role: "mirror", mode: "ro", permanent: true }, exec)).changed);
check("同路径重复挂幂等", (await tools.workspace_root_add.execute({ workspace: "acme", device: "example-pc", path: "/srv/acme-api", permanent: true }, exec)).changed === false);

let denied = "";
try { await tools.workspace_root_add.execute({ workspace: "acme", device: "cloud", path: "/workspaces/acme", permanent: true }, exec); } catch (e) { denied = e.message; }
check("云端不能当可访问目录", denied.includes("trust root"));
let conflict = "";
try { await tools.workspace_root_add.execute({ workspace: "acme", device: "example-pc", path: "/srv/other", name: "api", permanent: true }, exec); } catch (e) { conflict = e.message; }
check("别名冲突被拒", conflict.includes("already used"));
let relative = "";
try { await tools.workspace_root_add.execute({ workspace: "acme", device: "pc", path: "rel/x", permanent: true }, exec); } catch (e) { relative = e.message; }
check("相对路径被拒", relative.includes("not an absolute path"));

const r = await tools.workspace_roots.execute({ workspace: "acme" }, exec);
check("全量选目录", r.roots.length === 3 && r.arbitrary === true, `read=${r.readTarget}`);
const rApi = await tools.workspace_roots.execute({ workspace: "acme", name: "api" }, exec);
check("按别名选中且不任意", rApi.readTarget === "example-pc:/srv/acme-api" && rApi.arbitrary === false);
const rPc = await tools.workspace_roots.execute({ workspace: "acme", device: "pc" }, exec);
check("ro 设备无写目标", rPc.writeTarget === undefined);

// AI-facing no-UI resolution: one match returns a virtual targetRef; several matches report the
// ambiguity instead of silently picking the first declaration-order root.
const resolvedApi = await tools.workspace_resolve.execute({ workspace: "acme", name: "api" }, exec);
check(
  "workspace_resolve 唯一命中返回 targetRef",
  resolvedApi.ok === true && resolvedApi.targetRef.startsWith("/.astronexus/workspace-target/") &&
    resolvedApi.root.device === "example-pc" && resolvedApi.root.path === "/srv/acme-api",
  JSON.stringify(resolvedApi),
);
const resolvedAmbiguous = await tools.workspace_resolve.execute({ workspace: "acme" }, exec);
check(
  "workspace_resolve 多个候选报告歧义而不是乱猜",
  resolvedAmbiguous.ok === false && resolvedAmbiguous.ambiguous === true &&
    resolvedAmbiguous.candidates.length === 3 && resolvedAmbiguous.root === undefined,
  JSON.stringify(resolvedAmbiguous),
);
const resolvedNone = await tools.workspace_resolve.execute({ workspace: "acme", name: "nope" }, exec);
check("workspace_resolve 无匹配返回原因", resolvedNone.ok === false && typeof resolvedNone.reason === "string");

const list = await tools.workspace_list.execute({}, exec);
check("列出全部", list.workspaces.length === 1 && list.workspaces[0].rootCount === 3);

const removed = await tools.workspace_root_remove.execute({ workspace: "acme", name: "w-pc" }, exec);
check("移除一个", removed.removed && removed.rootCount === 2);

check("命令注册", Object.keys(cmds).sort().join(",") === "ws-new,ws-root", Object.keys(cmds).join(","));
check("/ws-new 建包", (await cmds["ws-new"].handler({ rawInput: "blog" })).kind === "success");
check("/ws-new 重名", (await cmds["ws-new"].handler({ rawInput: "blog" })).text.includes("already exists"));
check("/ws-root 列目录", (await cmds["ws-root"].handler({ rawInput: "acme" })).text.includes("api"));
check("/ws-root 无参报用法", (await cmds["ws-root"].handler({ rawInput: "" })).kind === "error");

const del = await tools.workspace_delete.execute({ workspace: "blog", confirm: true }, exec);
check("删除工作区", del.deleted);
let noConfirm = "";
try { await tools.workspace_delete.execute({ workspace: "acme" }, exec); } catch (e) { noConfirm = e.message; }
check("删除需 confirm", noConfirm.includes("confirm"));

const def = JSON.parse(await readFile(join(store, w.workspaceId, "workspace.json"), "utf8"));
check("磁盘定义正确", def.roots.length === 2 && def.tenant === "acme");
const leftovers = (await readdir(join(store, w.workspaceId))).filter((f) => f.endsWith(".tmp"));
check("无临时文件残留", leftovers.length === 0);

check("resolveRoot 导出可用", resolveRoot(def, { intent: "write" }).ok === true);

// 兄弟插件用的只读服务：靠它把「工作区 + 别名」翻译成 (device, path)
const svc = provided.astronexusWorkspaces;
check("提供 astronexusWorkspaces 服务", svc !== undefined && typeof svc.resolve === "function");
const ownerAdded = await svc.ownerAddRoot({
  workspace: "acme",
  device: "example-pc",
  path: "/srv/outside",
  name: "outside",
  mode: "ro",
});
check(
  "ownerAddRoot 写入目录并回报根数量",
  ownerAdded.changed === true && ownerAdded.rootCount === 3 && ownerAdded.workspaceName === "acme",
  JSON.stringify(ownerAdded),
);
const ownerDuplicate = await svc.ownerAddRoot({
  workspace: "acme",
  device: "example-pc",
  path: "/srv/outside",
});
check("ownerAddRoot 同路径幂等", ownerDuplicate.changed === false);
const ownerRemoved = await svc.ownerRemoveRoot({
  workspace: "acme",
  device: "example-pc",
  path: "/srv/outside",
});
check("ownerRemoveRoot 移除目录并回报根数量", ownerRemoved.removed === true && ownerRemoved.rootCount === 2);
const ownerRemovedAgain = await svc.ownerRemoveRoot({
  workspace: "acme",
  device: "example-pc",
  path: "/srv/outside",
});
check("ownerRemoveRoot 重复移除幂等", ownerRemovedAgain.removed === false);
const picked = await svc.resolve("acme", { name: "api" });
check("服务能按别名选中设备目录",
  picked.ok === true && picked.root.device === "example-pc" && picked.root.path === "/srv/acme-api",
  JSON.stringify(picked));
const missing = await svc.resolve("acme", { name: "nope" });
check("服务对不存在的别名报 no-root 而不是抛错",
  missing.ok === false && typeof missing.reason === "string", JSON.stringify(missing));
const target = await svc.resolveTarget(resolvedApi.targetRef, {});
check("服务按永久 targetRef 解析设备目录",
  target.ok === true && target.target.device === "example-pc" &&
    target.target.path === "/srv/acme-api" && target.grant === undefined,
  JSON.stringify(target));
const unknownTarget = await svc.resolveTarget("/.astronexus/workspace-target/not-a-token", {});
check("服务对畸形 targetRef 失败关闭", unknownTarget.ok === false);

// Task-scoped grants live only in memory, are tied to the owning conversation, and are consumed
// by one dispatch. They never modify workspace.json.
const beforeTaskGrant = await readFile(join(store, w.workspaceId, "workspace.json"), "utf8");
let grantWithoutApproval = "";
try {
  await tools.workspace_task_grant.execute(
    { device: "example-pc", path: "/srv/one-off" },
    execWithAgent,
  );
} catch (error) {
  grantWithoutApproval = error.message;
}
check("临时授权必须有用户显式指派标记", grantWithoutApproval.includes("userApproved"));
let grantWithoutConversation = "";
try {
  await tools.workspace_task_grant.execute(
    { device: "example-pc", path: "/srv/one-off", userApproved: true },
    exec,
  );
} catch (error) {
  grantWithoutConversation = error.message;
}
check("临时授权需要所属会话", grantWithoutConversation.includes("conversation"));
const grant = await tools.workspace_task_grant.execute(
  { device: "example-pc", path: "/srv/one-off", userApproved: true },
  execWithAgent,
);
const afterTaskGrant = await readFile(join(store, w.workspaceId, "workspace.json"), "utf8");
check(
  "临时授权不落盘为永久根",
  grant.permanent === false && beforeTaskGrant === afterTaskGrant &&
    grant.targetRef.startsWith("/.astronexus/task-grant/"),
  JSON.stringify(grant),
);
const grantWrongSession = await svc.resolveTarget(grant.targetRef, { originSessionId: "other-session" });
check("临时授权不属于别的会话", grantWrongSession.ok === false);
const grantResolved = await svc.resolveTarget(grant.targetRef, { originSessionId: "session-test" });
check(
  "服务按 taskGrant 引用解析目标",
  grantResolved.ok === true && grantResolved.target.device === "example-pc" &&
    grantResolved.target.path === "/srv/one-off" && grantResolved.grant?.grantId === grant.grantId,
  JSON.stringify(grantResolved),
);
check("错误会话不能消费临时授权", (await svc.consumeTaskGrant(grant.grantId, { originSessionId: "other" })) === false);
check("正确会话消费临时授权一次", (await svc.consumeTaskGrant(grant.grantId, { originSessionId: "session-test" })) === true);
check("临时授权二次消费失败关闭", (await svc.consumeTaskGrant(grant.grantId, { originSessionId: "session-test" })) === false);
const grantAfterConsume = await svc.resolveTarget(grant.targetRef, { originSessionId: "session-test" });
check("已消费临时授权不可再解析", grantAfterConsume.ok === false);
const listed = await svc.list();
check("服务能列出工作区", listed.length === 1 && listed[0].name === "acme" && listed[0].rootCount === 2, JSON.stringify(listed));

// primaryRoot: the device fallback when a task carries no explicit workspace targetRef. Only a
// role=primary, mode=rw root qualifies; absent or read-only-only devices yield null.
const primaryExample = await svc.primaryRoot("example-pc");
check(
  "服务按设备取 primary 可写根",
  primaryExample !== null && primaryExample.device === "example-pc" &&
    primaryExample.path === "/srv/acme-api" && primaryExample.role === "primary" &&
    primaryExample.mode === "rw" && primaryExample.workspaceId === w.workspaceId &&
    primaryExample.workspaceName === "acme",
  JSON.stringify(primaryExample),
);
check(
  "无 primary 根或无设备返回 null",
  (await svc.primaryRoot("pc")) === null &&
    (await svc.primaryRoot("missing")) === null &&
    (await svc.primaryRoot("")) === null,
);
const multi = await tools.workspace_create.execute({ name: "multi" }, exec);
await tools.workspace_root_add.execute(
  { workspace: "multi", device: "multi-dev", path: "/srv/mirror", name: "mirror", role: "mirror", mode: "rw", permanent: true },
  exec,
);
await tools.workspace_root_add.execute(
  { workspace: "multi", device: "multi-dev", path: "/srv/main", name: "main", role: "primary", mode: "rw", permanent: true },
  exec,
);
const primaryMulti = await svc.primaryRoot("multi-dev");
check(
  "多根时选 primary 根而非声明在前的 mirror",
  primaryMulti !== null && primaryMulti.device === "multi-dev" &&
    primaryMulti.path === "/srv/main" && primaryMulti.role === "primary" &&
    primaryMulti.mode === "rw" && primaryMulti.workspaceId === multi.workspaceId &&
    primaryMulti.workspaceName === "multi",
  JSON.stringify(primaryMulti),
);

// D4: the cloud manifest only records where a device says it can work. It never probes the device
// filesystem, so a path that does not exist here is accepted and the device's ASTRO_ROOTS/realpath
// check remains the security boundary.
const ghost = await tools.workspace_root_add.execute(
  { workspace: "acme", device: "ghost", path: "/does/not/exist/on/this/host", name: "ghost", permanent: true },
  exec,
);
check("清单不校验设备目录存在性（安全边界在设备侧）", ghost.changed && ghost.rootCount === 3);
const ghostResolved = await svc.resolve("acme", { name: "ghost" });
check(
  "清单只声明设备路径，不做 realpath/存在性确认",
  ghostResolved.ok === true && ghostResolved.root.device === "ghost",
  JSON.stringify(ghostResolved),
);

const fresh = await svc.ownerCreateWorkspace({ name: "fresh-one" });
check(
  "ownerCreateWorkspace 创建空工作区",
  fresh.created === true && fresh.name === "fresh-one" && fresh.rootCount === 0 && typeof fresh.workspaceId === "string",
  JSON.stringify(fresh),
);
const freshAgain = await svc.ownerCreateWorkspace({ name: "fresh-one" });
check(
  "ownerCreateWorkspace 同名复用",
  freshAgain.created === false && freshAgain.workspaceId === fresh.workspaceId && freshAgain.rootCount === 0,
);

await rm(store, { recursive: true, force: true });
console.log(`\nworkspace tests: ${passed} passed, ${failures} failed, ${skipped} skipped`);
console.log(failures === 0 ? "\n全部通过" : `\n${failures} 项失败`);
process.exit(failures === 0 ? 0 : 1);
