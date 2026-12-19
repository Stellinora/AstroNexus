/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-dsh-outside-dsh-host',
      severity: 'error',
      comment:
        'DSH 的 import 只允许出现在 core/**（云端 DSH 基座、profiles 与共享适配层）以及明确作为 DSH NEXT host-only 插件的 plugin-client/client-agent（需要原生 Config/宿主 API，见 docs/15 §3 与 ADR 0005）。其余插件（plugin-cloud、plugin-client）、core/packages 下的共享包与 domain 内核、infra/mcp 配置必须保持运行时无关。',
      from: {
        path: '^(core/packages|plugin-cloud|plugin-client|infra/mcp)/|(^|/)domain/',
        pathNot: '^plugin-client/client-agent/',
      },
      to: { path: '@deepseek-ai' },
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
