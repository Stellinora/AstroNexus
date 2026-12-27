# 测试

```bash
node test/all.mjs
```

插件只使用 Node 内置模块，不依赖 DSH 包；测试直接传入假的 `ctx`，无需桩。
