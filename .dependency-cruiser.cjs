/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-dsh-outside-dsh-host',
      severity: 'error',
      comment:
        'DSH 的 import 只允许出现在 core/**（云端 DSH 基座、profiles 与共享适配层）、明确作为 DSH NEXT host-only 插件的 plugin-client/client-agent（需要原生 Config/宿主 API，见 docs/15 §3 与 ADR 0005），以及 plugin-cloud/identity 的客户端对 UI Menu primitive 的窄例外。其余插件（plugin-cloud、plugin-client）、core/packages 下的共享包与 domain 内核、infra/mcp 配置必须保持运行时无关。',
      from: {
        path: '^(core/packages|plugin-cloud|plugin-client|infra/mcp)/|(^|/)domain/',
        pathNot: '^plugin-client/client-agent/|^plugin-cloud/identity/lib/client\\.js$',
      },
      to: { path: '@deepseek-ai' },
    },
    {
      name: 'no-dsh-outside-dsh-host-identity',
      severity: 'error',
      comment:
        'plugin-cloud/identity 的客户端只允许复用 DSH 的 UI Menu primitive（工作区选择器的下拉组件）；其余 @deepseek-ai/* import 仍禁止，保持 docs/15 的运行时边界。',
      from: { path: '^plugin-cloud/identity/lib/client\\.js$' },
      to: {
        path: '@deepseek-ai',
        pathNot: '^@deepseek-ai/dsh-client-ui-primitives/',
      },
    },
    {
      name: 'sqlite-only-in-domain',
      severity: 'error',
      comment:
        'Only domain store implementations may import node:sqlite; plugins must use the domain interfaces (docs/15, ADR 0002).',
      from: { pathNot: '^core/packages/domain/' },
      to: { path: 'node:sqlite' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
