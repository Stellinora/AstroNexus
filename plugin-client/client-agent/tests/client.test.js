import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

function makeReact() {
  let idCounter = 0;
  const createElement = (type, props, ...children) => ({
    type,
    props: props ?? {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false),
  });
  return {
    Fragment: Symbol("Fragment"),
    createElement,
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useId: () => `id-${++idCounter}`,
  };
}

/**
 * 交互用的 React 假实现：useState 的值跨渲染保留，setter 只更新存储，
 * 测试在触发事件后手动重新调用组件函数，才能拿到包含新值的新闭包。
 */
function makeInteractiveReact() {
  let idCounter = 0;
  const states = [];
  let cursor = 0;
  const createElement = (type, props, ...children) => ({
    type,
    props: props ?? {},
    children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false),
  });
  return {
    Fragment: Symbol("Fragment"),
    createElement,
    __reset() {
      cursor = 0;
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) {
        states[index] = typeof initial === "function" ? initial() : initial;
      }
      return [
        states[index],
        (next) => {
          states[index] = typeof next === "function" ? next(states[index]) : next;
        },
      ];
    },
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useId: () => `id-${++idCounter}`,
  };
}

function collectElements(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return out;
  }
  if (node !== null && typeof node === "object" && "type" in node) {
    out.push(node);
    for (const child of node.children ?? []) collectElements(child, out);
  }
  return out;
}

function collectText(node) {
  return collectElements(node)
    .flatMap((element) => element.children ?? [])
    .filter((child) => typeof child === "string")
    .join("\n");
}

function loadClientModule(globals = {}, options = {}) {
  const source = readFileSync(new URL("../client.js", import.meta.url), "utf8");
  let loaded;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(definition) {
          loaded = definition;
        },
      },
    },
    ...globals,
  };
  vm.runInNewContext(source, sandbox, { filename: "client.js" });
  assert.ok(loaded, "client.js should register a module definition");
  const react = options.react ?? makeReact();
  const definition = loaded.factory((name) => {
    assert.equal(name, "react");
    return react;
  });
  return { source, loaded, definition, react };
}

function labelField(elements, labelKey) {
  const label = elements.find(
    (element) => element.type === "label" && (element.children ?? []).includes(labelKey),
  );
  assert.ok(label, `should render the ${labelKey} label`);
  const field = elements.find(
    (element) =>
      (element.type === "input" || element.type === "textarea")
      && element.props.id === label.props.htmlFor,
  );
  assert.ok(field, `should render a field for ${labelKey}`);
  return field;
}

test("client module registers the row config page and both locale dictionaries", () => {
  const { source, loaded, definition } = loadClientModule();
  assert.equal(loaded.id, "@astronexus/dsh-client-agent");
  assert.deepEqual([...definition.inject], ["slots", "locale"]);

  const localeRegistrations = [];
  const slotRegistrations = [];
  const injected = [];
  const ctx = {
    effect(fn) {
      return fn();
    },
    locale: {
      register(namespace, dictionaries) {
        localeRegistrations.push({ namespace, dictionaries });
        return () => {};
      },
    },
    slots: {
      inject(name, callback) {
        injected.push(name);
        return callback();
      },
      register(options, component) {
        slotRegistrations.push({ options, component });
        return () => {};
      },
    },
  };

  definition.apply(ctx);

  assert.deepEqual(injected, ["plugins.row.config"]);
  assert.equal(localeRegistrations.length, 1);
  assert.equal(localeRegistrations[0].namespace, "astronexusClientAgent");
  const { zh, en } = localeRegistrations[0].dictionaries;
  assert.ok(zh && en);
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  for (const dictionary of [zh, en]) {
    assert.match(dictionary.cloudBaseUrlHint, /\/_astronexus\/executor/);
    assert.equal(dictionary.cloudBaseUrlExample, "https://cloud.example/_astronexus/executor");
    assert.ok(dictionary.copyCloudBaseUrl.length > 0);
  }

  const usedKeys = new Set([...source.matchAll(/\bt\("([^"]+)"\)/g)].map((match) => match[1]));
  for (const key of usedKeys) {
    assert.ok(Object.prototype.hasOwnProperty.call(zh, key), `zh dictionary is missing ${key}`);
    assert.ok(Object.prototype.hasOwnProperty.call(en, key), `en dictionary is missing ${key}`);
  }
  for (const key of ["noChanges", "saved", "saveFailed", "pairingCleared"]) {
    assert.ok(Object.prototype.hasOwnProperty.call(zh, key), `zh dictionary is missing ${key}`);
    assert.ok(Object.prototype.hasOwnProperty.call(en, key), `en dictionary is missing ${key}`);
  }

  assert.equal(slotRegistrations.length, 1);
  const registration = slotRegistrations[0];
  assert.equal(registration.options.name, "plugins.row.config");
  assert.equal(registration.options.key, "@astronexus/dsh-client-agent#astronexus-client-agent");
  assert.equal(registration.options.locale, "astronexusClientAgent");
  assert.equal(typeof registration.component, "function");
});

test("the config page renders summary and a form without echoing the pairing code", () => {
  const { definition } = loadClientModule();
  let component;
  const ctx = {
    effect: (fn) => fn(),
    locale: {
      register: () => () => {},
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (_options, registered) => {
        component = registered;
        return () => {};
      },
    },
  };
  definition.apply(ctx);
  assert.equal(typeof component, "function");

  const t = (key) => key;
  const summaryElement = component({ view: "summary", t });
  assert.equal(typeof summaryElement.type, "function");
  assert.equal(summaryElement.type(summaryElement.props), "summary");

  const form = {
    state: {
      status: "ready",
      value: { cloudBaseUrl: "https://cloud.example/_astronexus/executor" },
      base: {},
      user: {},
      revision: 1,
      writable: true,
    },
    mutate: async () => true,
  };
  const pageElement = component({ view: "page", form, t });
  assert.equal(typeof pageElement.type, "function");
  const tree = pageElement.type(pageElement.props);
  const elements = collectElements(tree);

  const inputs = elements.filter((element) => element.type === "input");
  assert.equal(inputs.length, 4);
  const passwordInput = inputs.find((input) => input.props.type === "password");
  assert.ok(passwordInput);
  assert.equal(passwordInput.props.value, "");
  assert.equal(passwordInput.props.type, "password");
  const textInput = inputs.find((input) => input.props.type === "text");
  assert.ok(textInput);
  assert.equal(textInput.props.value, "https://cloud.example/_astronexus/executor");

  const labels = elements.filter((element) => element.type === "label");
  assert.ok(labels.some((label) => label.children.includes("cloudBaseUrlLabel")));
  assert.ok(labels.some((label) => label.children.includes("pairingCodeLabel")));
  assert.ok(labels.some((label) => label.children.includes("allowedRootsLabel")));
  assert.ok(labels.some((label) => label.children.includes("workingDirectoryLabel")));
  assert.ok(labels.some((label) => label.children.includes("declaredCapabilitiesLabel")));
  assert.ok(labels.some((label) => label.children.includes("agentPresetLabel")));

  const textareas = elements.filter((element) => element.type === "textarea");
  assert.equal(textareas.length, 2);
  assert.equal(labelField(elements, "allowedRootsLabel").props.value, "");
  assert.equal(labelField(elements, "declaredCapabilitiesLabel").props.value, "");
  assert.equal(labelField(elements, "workingDirectoryLabel").props.value, "");
  assert.equal(labelField(elements, "agentPresetLabel").props.value, "");

  const buttons = elements.filter((element) => element.type === "button");
  const saveButton = buttons.find((button) => button.children.includes("save"));
  assert.ok(saveButton);
  assert.ok(saveButton.props.className.includes("astnx-ca-primary"));
  assert.ok(buttons.some((button) => button.children.includes("clearPairingCode")));

  const statusElement = elements.find(
    (element) =>
      typeof element.type === "function"
      && element.props !== undefined
      && element.props.status !== undefined
      && typeof element.props.onRefresh === "function",
  );
  assert.ok(statusElement);
  const loadingText = collectText(
    statusElement.type({ status: { kind: "loading" }, t, onRefresh: () => {} }),
  );
  assert.ok(loadingText.includes("statusLoading"));

  const readyTree = statusElement.type({
    t,
    onRefresh: () => {},
    status: {
      kind: "ready",
      data: {
        state: "connected",
        connected: true,
        paired: true,
        agentId: "agent-1",
        deviceLabel: "Test device",
        pairingCodePresent: false,
        configError: null,
        lastError: null,
      },
    },
  });
  const readyText = collectText(readyTree);
  assert.ok(
    collectElements(readyTree).some(
      (element) =>
        typeof element.props?.className === "string"
        && element.props.className.includes("astnx-ca-pre"),
    ),
  );
  assert.ok(readyText.includes("stateConnected"));
  assert.ok(readyText.includes("agent-1"));
  assert.ok(readyText.includes("Test device"));
  assert.ok(readyText.includes("statusPairingCodeUnset"));
  assert.ok(!readyText.includes("token"));
});

test("an unavailable configuration renders an explicit message instead of a dead form", () => {
  const { definition } = loadClientModule();
  let component;
  const ctx = {
    effect: (fn) => fn(),
    locale: { register: () => () => {} },
    slots: {
      inject: (_name, callback) => callback(),
      register: (_options, registered) => {
        component = registered;
        return () => {};
      },
    },
  };
  definition.apply(ctx);

  const t = (key) => key;
  const pageElement = component({ view: "page", form: undefined, t });
  const tree = pageElement.type(pageElement.props);
  const text = collectText(tree);
  assert.ok(text.includes("configUnavailable"));
});

test("a read-only form disables its controls", () => {
  const { definition } = loadClientModule();
  let component;
  const ctx = {
    effect: (fn) => fn(),
    locale: { register: () => () => {} },
    slots: {
      inject: (_name, callback) => callback(),
      register: (_options, registered) => {
        component = registered;
        return () => {};
      },
    },
  };
  definition.apply(ctx);

  const t = (key) => key;
  const pageElement = component({
    view: "page",
    t,
    form: {
      state: {
        status: "ready",
        value: { cloudBaseUrl: "https://cloud.example/_astronexus/executor" },
        base: {},
        user: {},
        revision: 1,
        writable: false,
      },
      mutate: async () => true,
    },
  });
  const elements = collectElements(pageElement.type(pageElement.props));
  const saveButton = elements.find(
    (element) => element.type === "button" && element.children.includes("save"),
  );
  assert.ok(saveButton);
  assert.equal(saveButton.props.disabled, true);
  const copyButton = elements.find(
    (element) => element.type === "button" && element.children.includes("copyCloudBaseUrl"),
  );
  assert.ok(copyButton);
  assert.equal(copyButton.props.disabled, false, "copying the non-secret URL stays available when read-only");
  for (const input of elements.filter((element) => element.type === "input")) {
    assert.equal(input.props.disabled, true);
  }
  for (const textarea of elements.filter((element) => element.type === "textarea")) {
    assert.equal(textarea.props.disabled, true);
  }
});

test("the cloudBaseUrl field shows the full URL and copies only that URL with one click", async () => {
  const copied = [];
  const { definition } = loadClientModule({
    navigator: {
      clipboard: {
        async writeText(text) {
          copied.push(text);
        },
      },
    },
  });
  let component;
  const ctx = {
    effect: (fn) => fn(),
    locale: { register: () => () => {} },
    slots: {
      inject: (_name, callback) => callback(),
      register: (_options, registered) => {
        component = registered;
        return () => {};
      },
    },
  };
  definition.apply(ctx);

  const t = (key) => key;
  const fullUrl = "https://cloud.example/_astronexus/executor";
  const pageElement = component({
    view: "page",
    t,
    form: {
      state: {
        status: "ready",
        value: { cloudBaseUrl: fullUrl, pairingCode: "must-not-be-copied" },
        base: {},
        user: {},
        revision: 1,
        writable: true,
      },
      mutate: async () => true,
    },
  });
  const tree = pageElement.type(pageElement.props);
  const elements = collectElements(tree);

  const codeTexts = elements
    .filter((element) => element.type === "code")
    .map((element) => element.children.join(""));
  assert.ok(codeTexts.includes("cloudBaseUrlExample"), "renders the full example URL");
  assert.ok(codeTexts.includes(fullUrl), "renders the current full URL so its executor path is visible");

  const copyButton = elements.find(
    (element) => element.type === "button" && element.children.includes("copyCloudBaseUrl"),
  );
  assert.ok(copyButton);
  assert.equal(copyButton.props.disabled, false);
  await copyButton.props.onClick();
  assert.deepEqual(copied, [fullUrl], "only cloudBaseUrl is copied, never the pairing code");
});

test("copy falls back to a temporary textarea when navigator.clipboard is unavailable", async () => {
  const events = [];
  const textarea = {
    value: "",
    style: {},
    setAttribute(name) {
      events.push(`attr:${name}`);
    },
    select() {
      events.push("select");
    },
    setSelectionRange() {},
    remove() {
      events.push("remove");
    },
  };
  const { definition } = loadClientModule({
    navigator: {},
    document: {
      body: {
        appendChild(node) {
          assert.equal(node, textarea);
          events.push("append");
        },
        removeChild() {
          events.push("removeChild");
        },
      },
      createElement(tag) {
        assert.equal(tag, "textarea");
        return textarea;
      },
      execCommand(command) {
        events.push(`exec:${command}`);
        return true;
      },
    },
  });
  let component;
  const ctx = {
    effect: (fn) => fn(),
    locale: { register: () => () => {} },
    slots: {
      inject: (_name, callback) => callback(),
      register: (_options, registered) => {
        component = registered;
        return () => {};
      },
    },
  };
  definition.apply(ctx);

  const t = (key) => key;
  const fullUrl = "https://cloud.example/_astronexus/executor";
  const pageElement = component({
    view: "page",
    t,
    form: {
      state: {
        status: "ready",
        value: { cloudBaseUrl: fullUrl },
        base: {},
        user: {},
        revision: 1,
        writable: true,
      },
      mutate: async () => true,
    },
  });
  const elements = collectElements(pageElement.type(pageElement.props));
  const copyButton = elements.find(
    (element) => element.type === "button" && element.children.includes("copyCloudBaseUrl"),
  );
  assert.ok(copyButton);
  await copyButton.props.onClick();

  assert.equal(textarea.value, fullUrl);
  assert.ok(events.includes("append"));
  assert.ok(events.includes("select"));
  assert.ok(events.includes("exec:copy"));
  assert.ok(events.includes("remove"));
});

test("copy falls back to selection when the Clipboard API rejects (e.g. an HTTP origin)", async () => {
  const events = [];
  const textarea = {
    value: "",
    style: {},
    setAttribute() {},
    select() {
      events.push("select");
    },
    setSelectionRange() {},
    remove() {
      events.push("remove");
    },
  };
  const { definition } = loadClientModule({
    navigator: {
      clipboard: {
        async writeText() {
          throw new Error("Clipboard API is unavailable in an insecure context");
        },
      },
    },
    document: {
      body: {
        appendChild() {
          events.push("append");
        },
        removeChild() {},
      },
      createElement() {
        return textarea;
      },
      execCommand() {
        events.push("exec");
        return true;
      },
    },
  });
  let component;
  const ctx = {
    effect: (fn) => fn(),
    locale: { register: () => () => {} },
    slots: {
      inject: (_name, callback) => callback(),
      register: (_options, registered) => {
        component = registered;
        return () => {};
      },
    },
  };
  definition.apply(ctx);

  const t = (key) => key;
  const fullUrl = "https://cloud.example/_astronexus/executor";
  const pageElement = component({
    view: "page",
    t,
    form: {
      state: {
        status: "ready",
        value: { cloudBaseUrl: fullUrl },
        base: {},
        user: {},
        revision: 1,
        writable: true,
      },
      mutate: async () => true,
    },
  });
  const elements = collectElements(pageElement.type(pageElement.props));
  const copyButton = elements.find(
    (element) => element.type === "button" && element.children.includes("copyCloudBaseUrl"),
  );
  assert.ok(copyButton);
  await copyButton.props.onClick();

  assert.equal(textarea.value, fullUrl);
  assert.ok(events.includes("select"));
  assert.ok(events.includes("exec"));
});

function applyToComponent(globals, options) {
  const loaded = loadClientModule(globals, options);
  let component;
  const ctx = {
    effect: (fn) => fn(),
    locale: { register: () => () => {} },
    slots: {
      inject: (_name, callback) => callback(),
      register: (_options, registered) => {
        component = registered;
        return () => {};
      },
    },
  };
  loaded.definition.apply(ctx);
  assert.equal(typeof component, "function");
  return { ...loaded, component };
}

test("the config page warns until allowedRoots or workingDirectory is configured", () => {
  const { component } = applyToComponent();
  const t = (key) => key;
  const formFor = (value) => ({
    state: {
      status: "ready",
      value,
      base: {},
      user: {},
      revision: 1,
      writable: true,
    },
    mutate: async () => true,
  });
  const treeFor = (value) => {
    const page = component({ view: "page", form: formFor(value), t });
    return page.type(page.props);
  };

  const emptyTree = treeFor({ cloudBaseUrl: "https://cloud.example/_astronexus/executor" });
  const emptyElements = collectElements(emptyTree);
  assert.ok(
    emptyElements.some(
      (element) =>
        element.props.role === "alert"
        && (element.children ?? []).includes("executionNotConfigured"),
    ),
    "an empty allowedRoots/workingDirectory must produce an explicit local-execution warning",
  );
  assert.equal(labelField(emptyElements, "allowedRootsLabel").props.value, "");
  assert.equal(labelField(emptyElements, "workingDirectoryLabel").props.value, "");

  const rootsTree = treeFor({
    cloudBaseUrl: "https://cloud.example/_astronexus/executor",
    allowedRoots: ["/work/project"],
  });
  assert.ok(!collectText(rootsTree).includes("executionNotConfigured"));
  const rootsElements = collectElements(rootsTree);
  assert.equal(labelField(rootsElements, "allowedRootsLabel").props.value, "/work/project");

  const workingTree = treeFor({
    cloudBaseUrl: "https://cloud.example/_astronexus/executor",
    workingDirectory: "/work/project",
  });
  assert.ok(!collectText(workingTree).includes("executionNotConfigured"));
});

test("saving local execution settings submits normalized lists and the optional agent fields", async () => {
  const react = makeInteractiveReact();
  const { component } = applyToComponent({}, { react });
  const t = (key) => key;
  const calls = [];
  const form = {
    state: {
      status: "ready",
      value: {
        cloudBaseUrl: "https://cloud.example/_astronexus/executor",
        allowedRoots: [],
        workingDirectory: "",
        declaredCapabilities: [],
        agentPreset: "",
      },
      base: {},
      user: {},
      revision: 7,
      writable: true,
    },
    async mutate(ops, revision) {
      calls.push({ ops, revision });
      return true;
    },
  };
  const render = () => {
    react.__reset();
    const page = component({ view: "page", form, t });
    return collectElements(page.type(page.props));
  };

  let elements = render();
  labelField(elements, "allowedRootsLabel").props.onChange({
    target: { value: " /work/a \n\n/work/a\n/work/b " },
  });
  labelField(elements, "workingDirectoryLabel").props.onChange({ target: { value: " /work/b " } });
  labelField(elements, "declaredCapabilitiesLabel").props.onChange({
    target: { value: "task.execute\n\ntask.execute\nfs.read" },
  });
  labelField(elements, "agentPresetLabel").props.onChange({ target: { value: " review " } });

  elements = render();
  const save = elements.find(
    (element) => element.type === "button" && element.children.includes("save"),
  );
  assert.ok(save);
  assert.equal(save.props.disabled, false);
  await save.props.onClick();

  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    {
      ops: [
        { op: "set", path: ["allowedRoots"], value: ["/work/a", "/work/b"] },
        { op: "set", path: ["workingDirectory"], value: "/work/b" },
        { op: "set", path: ["declaredCapabilities"], value: ["task.execute", "fs.read"] },
        { op: "set", path: ["agentPreset"], value: "review" },
      ],
      revision: 7,
    },
  ]);
});

test("saving refuses relative local execution paths instead of storing them", async () => {
  const react = makeInteractiveReact();
  const { component } = applyToComponent({}, { react });
  const t = (key) => key;
  const calls = [];
  const form = {
    state: {
      status: "ready",
      value: { cloudBaseUrl: "https://cloud.example/_astronexus/executor" },
      base: {},
      user: {},
      revision: 1,
      writable: true,
    },
    async mutate(ops) {
      calls.push(ops);
      return true;
    },
  };
  const render = () => {
    react.__reset();
    const page = component({ view: "page", form, t });
    return collectElements(page.type(page.props));
  };

  let elements = render();
  labelField(elements, "allowedRootsLabel").props.onChange({ target: { value: "relative/project" } });
  elements = render();
  let save = elements.find(
    (element) => element.type === "button" && element.children.includes("save"),
  );
  await save.props.onClick();
  assert.equal(calls.length, 0, "a relative allowedRoots entry must not be saved");

  elements = render();
  assert.ok(
    elements.some(
      (element) =>
        element.type === "p" && (element.children ?? []).some((child) => String(child).includes("invalidLocalPaths")),
    ),
  );

  labelField(elements, "allowedRootsLabel").props.onChange({ target: { value: "/work/project" } });
  labelField(elements, "workingDirectoryLabel").props.onChange({ target: { value: "relative/work" } });
  elements = render();
  save = elements.find(
    (element) => element.type === "button" && element.children.includes("save"),
  );
  await save.props.onClick();
  assert.equal(calls.length, 0, "a relative workingDirectory must not be saved");
});

test("the local paths stay out of the status block and never render as text", () => {
  const { component } = applyToComponent();
  const t = (key) => key;
  const page = component({
    view: "page",
    t,
    form: {
      state: {
        status: "ready",
        value: {
          cloudBaseUrl: "https://cloud.example/_astronexus/executor",
          allowedRoots: ["/secret/local/root"],
          workingDirectory: "/secret/local/root/work",
          pairingCode: "must-not-render",
        },
        base: {},
        user: {},
        revision: 1,
        writable: true,
      },
      mutate: async () => true,
    },
  });
  const tree = page.type(page.props);
  const elements = collectElements(tree);
  const statusElement = elements.find(
    (element) =>
      typeof element.type === "function"
      && element.props !== undefined
      && element.props.status !== undefined
      && typeof element.props.onRefresh === "function",
  );
  assert.ok(statusElement);
  const statusTree = statusElement.type({
    status: {
      kind: "ready",
      data: {
        state: "connected",
        paired: true,
        agentId: "agent-1",
        deviceLabel: "Test device",
        pairingCodePresent: false,
        configError: null,
        lastError: null,
      },
    },
    t,
    onRefresh: () => {},
  });
  const statusText = collectText(statusTree);
  assert.ok(!statusText.includes("/secret/local/root"));
  assert.ok(!statusText.includes("must-not-render"));
  const renderedText = collectText(tree);
  assert.ok(!renderedText.includes("/secret/local/root"));
  assert.ok(!renderedText.includes("must-not-render"));
  assert.equal(labelField(elements, "allowedRootsLabel").props.value, "/secret/local/root");
  assert.equal(
    labelField(elements, "workingDirectoryLabel").props.value,
    "/secret/local/root/work",
  );
});
