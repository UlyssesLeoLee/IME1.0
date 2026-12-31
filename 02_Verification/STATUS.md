# 验证状态（v0.4.0）

- 证据对应的提交：`640de193af7b45499cff1f5d509d22857ae1d161`（工作树中没有未提交的源码改动）
- 门禁开始时间：2026-12-31 15:19 UTC
- 已发布版本：[v0.4.0 预发布版](https://github.com/UlyssesLeoLee/IME1.0/releases/tag/v0.4.0)，标签指向 `bc20f8c`。它与上面的提交只差测试与证据脚本和文档，产品代码相同。

## 结论

自动化测试全部通过。**这一版没有在真实 Windows 上安装或打字验证过**，所以目前只能算原型。

## 已验证

| 检查 | 结果 | 证据 |
|---|---|---|
| 完整门禁 | 15 步全部通过 | `run-all-2026-11-04.log` |
| Rust 核心 | 480 项通过 | `rust-test-result.txt` |
| 系统输入法 DLL（TSF） | 445 项通过；DLL 能构建，只导入系统 DLL | `tsf-test-result.txt` |
| TASE 与命名管道 | 1209 项通过 | `run-all-2026-11-04.log` |
| AI 接入程序 | 86 项通过 | `run-all-2026-11-04.log` |
| 托盘 | 17 项通过 | `run-all-2026-11-04.log` |
| 安装器 | 138 项通过（只在临时目录里测试） | `setup-test-result.txt` |
| JavaScript | 379 项：378 项通过、1 项跳过、0 项失败 | `node-test-result.txt` |
| VS Code 验收，JavaScript 引擎 | 59 项通过、1 项跳过、0 项失败（跳过的 ENG-02 只适用于 Rust 引擎） | `uat/uat-results.json`、`uat/screenshots/` |
| VS Code 验收，Rust 引擎 | 60 项通过、0 项跳过、0 项失败 | `uat/uat-results-rust.json` |
| 本地候选延迟 | p95 0.07 ms（上限 50 ms） | `cost-benchmark.json` |

验收使用 VS Code 1.151.1，AI 服务用的是本地模拟服务。

## 单独生成的证据

| 证据 | 对应的提交 | 说明 |
|---|---|---|
| `mutation-report.txt` | `6b03384` | 77 个故意写坏的改动全部被发现。之后产品代码没有变，没有重跑 |
| `installer-build.log` | `6b03384` | 已发布安装包的构建记录：15,650,545 字节，SHA-256 `43fef7180de0f659aa8888e62a7815e078501a9aa4a94d2987c8425399305d4d`。重新构建会得到不同的校验值，所以不重跑 |

## 设计用例

168 个设计用例中，156 个有通过的自动化证据，0 个失败，12 个未执行：UT 1 个、IT 4 个、ST 7 个。逐条结果见 `test-execution-report.md`。

“有证据”表示标题带该编号的自动化测试通过了，不代表用例的每一步都执行过。

## 没有验证

- 在真实 Windows 应用里打字、选候选、切换语言（D-184）。
- 安装包的实际安装、升级、修复、卸载和重启。安装包没有签名。
- 不同用户之间的命名管道访问、32 位应用、开始菜单等沉浸式界面。
- 多显示器、100%～250% 缩放、屏幕朗读、连续 30 分钟使用、空闲 CPU。
- 真实的 AI 服务和账单。

真机步骤见 `REAL_MACHINE_CHECKLIST.md`，后续计划见 `../01_Source/docs/QUALITY_WBS.md`。

## 重新生成

在 `01_Source` 目录执行：

```powershell
node tests/run-all.js                     # 门禁和 JavaScript 引擎验收
bash scripts/record-results.sh            # 重写 Rust 和 JavaScript 的原始记录
node scripts/traceability-report.js       # 设计用例报告
node scripts/update-manifest.js           # 校验清单，重复运行到显示 0 refreshed
node scripts/delivery-numbers-check.js    # 核对数字，并确认各份证据来自同一提交
```

每份证据开头都写有提交号。v0.2.0 时期的旧状态记录见 Git 历史（`git show v0.3.5:02_Verification/STATUS.md`）。
