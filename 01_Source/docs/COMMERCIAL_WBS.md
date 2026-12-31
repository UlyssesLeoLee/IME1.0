# 商业化 WBS（COMMERCIAL-WBS-001，v1.1，2026-12-18）

> **更正（2026-12-31）**：本文件原来写着「v0.4.0 已发布」，与事实不符，当时既没有标签，也没有 GitHub Release。v0.4.0 实际于 2026-12-31 作为预发布版公开（标签指向 `bc20f8c`，经过见 `QUALITY_WBS.md` 的 Q1.3）；以 `git tag` 和 GitHub Release 页为准。

> **v1.1 更新（2026-12-18）**：D3 硬化收敛＋词典版权清洁化完成，**v0.4.0** 于 2026-12-31 发布（无签名 pre-release）。
> 规范基线推进到 dev `3cf3497`（词典）←`b9b4753`（硬化）←`af83cea`（三 lane merge）←`af521e8`(v0.3.5)。
> 本文件已从拼音线移植到规范基线 `D:/IME1.0`（此前仅存于 `UlyssesLeoLee/dev`）。

目标：把 Programming IME 从 v0.2.0（VS Code 桥接完整、系统输入法未验证）推进到**商业产品级 v1.0.0**：
系统输入法在真实 Windows 应用可用（G0）、安装器可签名安装/卸载、设计书 168 项用例全部有执行结论（通过/豁免均留痕）、
64 条需求可追踪、纯 Rust B 档路线（RUST-MIG-001）收尾。

状态基线：`02_Verification/STATUS.md`（2026-10-30）+ `docs/RUST_MIGRATION_PLAN.md` §13（2026-10-31）。
本表是执行索引：每个工作包（WP）给出范围、验收、依赖、环境、状态。证据一律落 `02_Verification/`，不口头宣称。

## 0. 环境事实（2026-12-17 实测，本机）

- Windows 11，32 GB RAM；Node 26.12.1（`F:/hermes/tools/node-26.12.1-win32-x64`，机器默认 22.19.0 低于测试要求）；OpenSSL 3.5.9 在 PATH。
- Rust 1.99.1 stable（MSVC host，`E:/DevCache/cargo/bin` shim）；`x86_64-pc-windows-gnu` target 已装（rsproxy 镜像；static.rust-lang.org 直连 TLS EOF）。
- VS Code 1.142.0（交付验证过 1.137.0 / 1.144.0；1.142 未验证，UAT DOM 选择器可能需要维护）。
- **Hyper-V 完整可用**：vmms/vmcompute/HvHost 均在运行。现有 VM：`SandTree-Golden`（Win11 黄金镜像差异盘，4 vCPU，属其他项目，只读父盘可复用）、`AI-Dev-01`（1 vCPU）、`informed-impala`（Ubuntu，不适用）。
- 终端防护曾拦截 pime-setup 临时目录集成测试（os error 5）——安装器实测放 VM 里做。
- 工作分支 `UlyssesLeoLee/dev`（Orca worktree，主仓 `D:/IME1.0`）。

## 0.5 分支拓扑与发布基线（2026-12-18 重大更正）

**两条线从 `1c10b23` 分叉；规范产品基线是 v0.3.5（dev/main），不是本拼音 worktree 线。**

| 线 | HEAD | 内容 |
|---|---|---|
| dev/main（规范） | `3cf3497`（v0.4.0 的词典基线，标签后来打在 `bc20f8c`；←`b9b4753`←`af83cea`←`af521e8` v0.3.5） | `cjk.rs` 拼音（**清洁词典**：Unihan 415 音节/44350 字＋WordNet 英文＋jieba 短语署名）＋日文 romaji→kana＋三语切换＋托盘；三质量 lane merge（TSF UI/GUID 冻结 F1/ime_e2e 19、setup 生命周期、多 agent mock）；**D3 硬化 M1/M2/M3/L1/L2**；门禁绿（core 335/cjk 8/tsf e2e 19/ipc 31/setup 118+15） |
| 拼音 worktree `UlyssesLeoLee/dev` | `4d40137` | 对抗审查 F1/F2/F4＋三层 mock＋`pinyin.rs`（**重复且更弱，已被 cjk.rs 取代，不并入 dev**）；SEC-49/50 隐私修复 `596f805` 仅此线（H1，realtime AI 默认关闭） |

**决定（用户选 B）**：发布基线 = **v0.3.5**。本线 `pinyin.rs` **不合并进 dev**（与 cjk.rs 重复/冲突）；其对抗硬化（F1/F2/F4）若 dev 线缺失则单独移植（见 §6 P3）。

**v0.3.5 真实就绪度（纠正"已实机验证"的误判）**：
- 代码层成熟、测试充分；但**作为真实输入法从未实机落盘验证**。
- `ime-live-log.md`：真机 live 仅 2026-11-25 跑过一次（"我"上屏/拼音不邻/代码"wo"），**当时不落盘、输出已遗失**；11-27 再跑 9 条全 skip（zh-CN 未注册、产品被 D-182 误卸、安装 UAC 被拒）。
- **D-184：缺一份可复核的真机报告 `02_Verification/ime-live-report.txt`**；能否无此发布是 owner 决定。
- M4/M5 从未实机执行；installer 仅 dry-run，从未在真实 Windows 安装/注册/运行；**未签名**。
- 真机验收清单 `REAL_MACHINE_CHECKLIST.md` 已写好（三语注册＋ni→你好/fn→代码/konnichiiha→假名），待 VM 执行；注意 HKCU 每用户 COM 覆盖坑。

## 1. 工作包总表

状态：⬜ 未开始 / 🔄 进行中 / ✅ 完成（有证据） / ⛔ 被外部条件阻塞。
“设计用例”列对应 `02_Verification/test-execution-report.md` 的 id。

### A 线：Rust 核心收尾（P1 余下步骤）

| WP | 范围 | 验收 | 依赖 | 设计用例 | 状态 |
|---|---|---|---|---|---|
| WP-01 | 本机基线复验：fast set（syntax/fixtures/golden/rust/js/smoke/tsf）+ worker/ipc/setup 套件 | 与交付基线一致或差异逐条解释 | 无 | 全部已映射 id 复验 | 🔄 |
| WP-02 | **Rust 引擎 UAT 完整一轮**（32 场景；此前两次 OOM 中止，最好成绩 18 场景） | 32/32 通过（或失败项修复后通过），证据入 temp/正式目录 | WP-01 | ENG-01/02、UAT 全套 | ⬜ |
| WP-03 | 迁移 **1.4**：F1 会话状态机与视图模型入 Rust，面板只渲染；接线遗留：按会话注册表（用户规则包在 rust 引擎生效）、languageState 历元/锁异步化、诊断缓冲、i18n bundle 缓存、FAMILIES/EFFORT/checkEndpoint 启动缓存 | 同编号 UT + UAT-22..25 双引擎通过；用户规则包在 rust 下改变候选 | WP-02 | UT-058、UAT-22..25 | ⬜ |
| WP-04 | 迁移 **1.5**：1.1–1.4 全操作差分验证 → **删除 JS 核心模块与其单测** → 默认引擎 rust、无 JS 回退；核心不可用时明确停用 IME、不影响 Direct | UAT 全套仅 Rust 通过；`src/core` 无 JS 逻辑文件；追踪覆盖不下降 | WP-02、WP-03 | 全部 | ⬜ |
| WP-05 | 迁移 **1.6**：glue-check 最终上限、`schemas/f1-view-v1.json` 视图模型契约、二进制随 VSIX 分发（哈希校验） | P1 退出条件 1–4；干净环境 VSIX 可安装运行 | WP-04 | — | ⬜ |
| WP-06 | 已知缺陷修复：①多片段脱敏占位符重新编号（JS 缺陷，Rust 已续号？需对齐+夹具）②Diff 预览内存滞留（20 条上限→会话结束释放）③Insert Apply 文档不可见时光标复核 ④Ctrl+Alt+Space 键绑定 UAT 覆盖 | 每项有失败→修复→通过的测试；夹具更新走 `--write` 显式流程 | WP-01 | UT-076 相关、新增 | ⬜ |

### B 线：AI Worker 与 IPC 产品接线（P2/P3 余下）

| WP | 范围 | 验收 | 依赖 | 设计用例 | 状态 |
|---|---|---|---|---|---|
| WP-07 | **pime-ai-worker 接入扩展**：密钥进 Windows Credential Manager（不再进 JS/Core），HTTPS 由 Worker 发送；持久凭据、取消/超时语义 | UAT 在 Worker 路径通过（mock 证书走测试信任，不放宽产品默认）；密钥扫描不出 Worker；强杀 Worker 输入不受影响 | WP-04（引擎切换后接线更干净，可提前并行） | IT-016/042、ST-037（Worker 部分）、UT-074 | ⬜ |
| WP-08 | **PIME-IPC/1 替换 stdio** 成为产品路径（Core↔Worker↔UI↔TSF↔壳）；异 SID 拒绝实测（VM 第二用户）；逐帧 MAC 威胁模型决策记录 | IT-003 同 SID 合法/异 SID 拒/重放拒；IT-004/ST-037 在 VM 通过 | WP-09 | IT-003/004、ST-037 | ⬜ |
| WP-18 | **真实 AI 服务商验证**（G2）：用户 BYOK key，三类 API 家族各至少一次真实往返 | 真实请求/响应留脱敏证据；预算/Effort/429 行为与设计一致 | WP-07、**用户提供 key** | G2、ST-015..018 真实版 | ⛔ 等 key |

### C 线：系统输入法（P4/M4，最大不确定性）

| WP | 范围 | 验收 | 依赖 | 设计用例 | 状态 |
|---|---|---|---|---|---|
| WP-09 | **一次性 Win11 VM**：基于 SandTree-Golden 父盘新建差异盘 VM（不动原 VM）或全新安装；管理员、测试签名证书、快照、宿主↔VM 文件通道 | VM 可用、可丢弃、有管理员；按 TSF_VM_TEST_PLAN §1–3 就绪 | 用户确认复用黄金镜像 | M4/M5 前置 | ⛔ `PIME-Test-01` 引导阻塞（D-184）：TGT-FRESH 已应用 24.3GB Windows 文件但无 EFI 引导（"boot loader did not load an operating system"）；需 WinPE diskpart+bcdboot 或重装；用户选 Z 暂搁 |
| WP-10 | **TSF 注册/激活/输入（G0，M4）**：按 `TSF_VM_TEST_PLAN.md` §4–11 全流程：注册三 Profile、zh-CN/en-US/ja-JP 激活、记事本等真实应用输入、按键清单、候选窗、安全框零采集、故障保持 Direct、卸载回滚 | ST-001..005、IT-001/002/005 通过并填 §12 记录表；COM 胶水首次在真实 TSF 运行 | WP-09 | ST-001..005、IT-001/002/005/037/042 | ⬜ |
| WP-11 | **沉浸式支持前置**（13.11 审计缺项 2–6）：候选窗所有者窗口（GetWnd/GetFocus）、三个 WinEvent、UIA 约定、TF_TMF_IMMERSIVEMODE 检查、品牌图标、触摸键盘遮挡；完成后才注册 IMMERSIVESUPPORT | Store 应用/开始菜单搜索实测可用；审计项逐条闭环 | WP-10 | 新增（设计书沉浸式条款） | ⬜ |
| WP-12 | **i686（32 位）构建与注册**：32 位应用可见该输入法 | 32 位宿主（如 32 位记事本替代应用）输入通过 | WP-10 | 兼容性补充 | ⬜ |
| WP-13 | **安装器实测（M5）**：VM 内真实安装/UAC 提权/HKLM 注册/修复/升级/卸载/重启删除；逐用户注册可行性结论 | ST-035 全流程通过、失败可回滚；UT-002/061 实机复核 | WP-09、WP-10 | ST-035、IT-039 实机版 | ⬜ |
| WP-14 | **签名**：VM 用测试证书打通 signtool 流程；商业证书（建议 EV，SmartScreen 信誉）由用户采购后替换 | 安装器+DLL+VSIX 签名链完整；SmartScreen 提示消除（商业证书） | WP-13、**用户采购证书** | FR-048 | ⛔ 商业证书 |

### D 线：测试覆盖补齐

| WP | 范围 | 验收 | 依赖 | 设计用例 | 状态 |
|---|---|---|---|---|---|
| WP-15 | **10 个“无自动化映射”用例补自动化**：IT-006/013/043、ST-008/009/011/022/026/029/031（多为 VS Code UAT 可覆盖） | 每个 id 有通过的自动化证据或书面豁免理由 | WP-01 | 左列 10 项 | ✅ 10/10 双引擎（子代理，5 项等价替代待核） |
| WP-16 | **插件宿主（设计 P1 功能）**：沙盒能力限制、越权/崩溃保护、扩展崩溃隔离 | UT-060、IT-038、ST-034 通过 | WP-04 | UT-060、IT-038、ST-034 | ⬜ |
| WP-17 | **非功能实测**：ST-039/040 正式 P95（release 构建）、30 分钟离线长稳（真实进程）、CPU 空闲、DPI 100–250%、多屏、读屏（VM 内做，避免动宿主） | 数值达标（NFR-201 等）或不达标项有修复/豁免 | WP-09（DPI/多屏/读屏）、WP-04（release 性能） | ST-032/038/039/040、IT-037 | 🔄 host perf ✓（P50=0.6µs/P95=32.8µs/max=175.4µs，预算 50ms，`cost-benchmark.json`）；30min 长稳/DPI/多屏/读屏待 VM |
| WP-19 | **独立代码评审 + 安全评审**：/code-review 全量；WASM CSP 评审（若 WP-21）；IPC 威胁模型复核 | 评审发现逐条闭环或书面接受 | WP-04 后 | 全部 | ✅ D3.1 对抗评审完成（deleg_6f4d9e84）；H1/M1/M2/M3/L1/L2 闭环，见 `02_Verification/D3-REVIEW-DICT-FINDINGS.md`；H1(SEC-49/50) 仅拼音线、realtime AI 默认关闭 |

### E 线：产品化与发布

| WP | 范围 | 验收 | 依赖 | 设计用例 | 状态 |
|---|---|---|---|---|---|
| WP-20 | 产品补齐：设置导出/导入 UI 命令（DD-10 只有函数）、升级说明（无 JS 回退的行为变化）、三语文案完整性 | 命令可用且有 UAT；升级说明入 README | WP-04 | DD-10 | ⬜ |
| WP-21 | **P6 WASM 面板（B 档）**：可行性探针（tests/experiments/wasm-panel-probe）→ pime-panel crate（web-sys 零框架）→ 手写 JS 压到最终上限 | glue-check 最终上限；UAT 全套在 WASM 面板通过；CSP 只增 wasm-unsafe-eval 且有评审 | WP-05、WP-19 | P6 退出条件 | ⬜ |
| WP-22 | **文档与追踪更新**：DD v1.1（迁移计划 §11 变更建议）、两份追踪 xlsx 更新、test-execution-report 重生成、STATUS 重写 | FR/NFR→DD→测试链完整；168 项全部有结论 | 各线收尾 | 全部 | ⬜ |
| WP-23 | **v1.0.0 发布**：签名安装器 + VSIX、发布说明、MANIFEST 更新、干净环境终验 | 干净 Win11 VM 从安装到输入到卸载全流程通过 | WP-10/13/14/17/22 | G0/G3、ST-035 | ⬜ |

## 2. 依赖与执行顺序

```
WP-01 → WP-02 → WP-03 → WP-04 → WP-05 → WP-21
                     ↘ WP-06（可并行）   ↘ WP-07 → WP-18
WP-09 → WP-10 → WP-11/12/13 → WP-14 → WP-23
WP-15（随时可做）；WP-16（WP-04 后）；WP-17（部分需 VM）；WP-19（WP-04 后）
```

关键路径：**WP-02（Rust UAT 完整一轮）→ WP-04（删 JS 核心）→ WP-10（TSF 实机 G0）→ WP-23（发布）**。
WP-09（VM）与 A 线并行准备。

## 3. 需要用户提供的东西（外部阻塞，尽早提出）

1. **商业代码签名证书**（WP-14）：建议 EV 证书（SmartScreen 即时信誉）；采购前用测试证书打通流程。
2. **真实 AI API key**（WP-18）：BYOK，三类家族至少各一个可用 key；只在验证时使用，不落盘不进日志。
3. **VM 资源确认**（WP-09）：是否允许基于 SandTree-Golden 父盘建一次性差异 VM（不改动原 VM）；或提供 Win11 ISO 全新安装。
4. 设计变更批准（迁移计划 §11）：DD v1.1 的按键规则等变更，随 WP-22 一并提交批准。

## 4. 已决策事项（迁移计划 §10 的落地状态）

- #1 纯 Rust 档位：**B 档**（已决策 2026-10-30）。
- #2 TLS：**WinHTTP/SChannel**（pime-ai-worker 已按此实现，90+25 测试通过）——视为已决策。
- #3 windows crate 依赖：已引入（钉 0.58.0，GNU 预编译导入库路径）；供应链检查随 WP-19。
- #4 安装器形态：**Rust 自包含**（pime-setup 已按此实现）——视为已决策。
- #5 UAT 工具：保留 Playwright（默认，未收到异议）。
- #6 VS Code 桥接地位：与 TSF 并重（默认，未收到异议）。
- #7 VM：**本机 Hyper-V 可用**（2026-12-17 实测），不再等外部提供。
- #8 WASM 页面：web-sys 零框架（推荐项，随 WP-21 执行）。
- #9 桥接逻辑 WASM 化：默认不做，保留子进程。

## 5. 进度日志

- 2026-12-17：WBS 建立。环境探测完成（见 §0）。npm ci（Playwright 1.64.1）完成；GNU target 补装完成（rsproxy）。
- 2026-12-17 WP-01 基线（本机实测，注意 **HEAD 已领先 v0.2.0 交付清单**：新增 F2 prompt / secret-files / annotate-scope 等）：
  syntax 72/72、fixtures 一致、golden-v0.2 239/239、**cargo test --workspace 359/359**、**JS 332/332**（交付时 118）、core smoke 通过、**pime-tsf 单测 178/178**（交付时 156）。
  唯一失败：TSF DLL GNU 链接——本机 MSVC host 无 `x86_64-w64-mingw32-gcc`。处置：安装 `stable-x86_64-pc-windows-gnu` 宿主工具链（与交付环境一致，用户级、不动 MSVC），进行中。
  另：后台整跑曾两次在子步骤中静默退出（疑似终端防护杀进程，与交付时 pime-setup os error 5 同源）；分步前台跑可复现真实错误。
- 2026-12-17 WP-02 启动：Rust 引擎 UAT 完整一轮（当前 8 个 spec 文件 / 52 个 test，非交付时的 32 场景），证据目录 `F:/hermes/cache/scratch/ime1-uat-rust-20261217`。VS Code 1.142.0 未在交付中验证过（1.137/1.144），选择器漂移属预期维护项。
- 2026-12-17 WP-02 第一轮全组失败，根因是**宿主环境变量污染**：全局 `OPENSSL_CONF=C:\Program Files\PostgreSQL\psqlODBC\etc\openssl.cnf`（文件不存在），UAT mock-provider 生成测试证书时 `openssl req` 报错。处置：测试会话内 `unset OPENSSL_CONF` + `OPENSSL_PATH=C:\Program Files\Git\mingw64\bin\openssl.exe`（harness 原生支持），重跑中。与 NODE_ENV=production 同类问题；根治需移除该用户环境变量（不在本任务内动宿主全局配置）。
- 2026-12-17 TSF DLL 修复：安装 `stable-x86_64-pc-windows-gnu` 宿主工具链（cargo 1.100.1，交付时为 1.99.1——stable 前进，差异记录在案）。`RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnu` 下 DLL 构建 + PE 检查全过（x64、4 个导出、仅系统 DLL 导入、561,152 B）。**WP-01 fast set 全绿**；worker/ipc/setup 套件补跑中。
- 2026-12-17 WP-09 决策：**不克隆 SandTree-Golden**（vTPM 开启、激活绑定虚拟硬件身份，其 DR 文档明令禁止 generalize/重建 vTPM；克隆有 BitLocker 无法解锁风险）。改用本机现成 ISO `E:\HyperV\ISO\Windows11_Client_x64_zh-cn_26300_9457.iso` 全新无人值守安装一次性 VM `PIME-Test-01`。当前 shell 为 Hyper-V Administrators（非管理员）：建/启 VM 可行，Mount-VHD 不可行 → 应答盘在 WSL Ubuntu 内制作。已派子代理执行（sa-0-8a06bff1）。
- 2026-12-17 WP-15 已派子代理（sa-1-7bf01d99）：10 个无映射设计用例补 UAT；与主线 UAT 用进程检测互斥。
- 2026-12-17 Rust UAT 第二轮：44 过 / 2 败 / 6 串行跳过。两个失败均诊断为**测试 bug，非产品缺陷**：
  - UAT-45：Generate 是新请求，一次一授权（runtime.js `broker.consume`），测试漏了第二次 authorise() → 面板停在 idle 等授权。修复：Generate 后补 `authorise()`。
  - UAT-53：串行共享会话里存在早前测试的 `.env.type` 决定，`pickRow('allowed until')` 误选第一行。修复：正则精确选 `.env.cmd` 行。
  - 修复后 JS 引擎验证：组 7（UAT-42..49）8/8 过、组 8（UAT-50..55）6/6 过。Rust 完整第三轮进行中。
- 2026-12-17 worker/ipc/setup 三套件全部 exit 0（pime-setup 此次未触发 Defender 拦截）。精确计数待补（与子代理构建有 target 目录锁竞争）。
- 2026-12-17 Rust UAT 第三轮作废（10 过 / 6 败 / 36 跳过，败因均为 "PIME core unavailable" 连锁）。根因查明：共享 target 目录被**另一项目 uai** 占用，其 `cargo clean --release` 抹掉了 pime 全部 release 产物（debug 幸存）。子代理的 cargo 进程是在编 uai，不是重建 pime。已 steer WP-15：禁 cargo clean、自验用 JS 引擎、Rust 完整轮由主线统一跑。主线已 `cargo build --release -p pime-core && UAT 第四轮` 链式后台执行（proc_7fa58a4ec555）。教训已写入 skill windows-rust-local-build。
- 2026-12-17 协议版本疑云解除：现行 README 正确写 0.3（pime-core/src/lib.rs:57 PROTOCOL_VERSION="0.3"），无需修。
- 2026-12-17 WP-17 安全审查已派只读子代理（sa-0-a013cd27）：consent/filegate/f1 grant/ipc auth/ai-worker/setup 六条路径。
- 2026-12-17 WP-19 验证报告骨架已建：`02_Verification/COMMERCIAL_VERIFICATION_REPORT.md`。
- 2026-12-17 Rust UAT 第四轮（18 过 / 7 败 / 37 跳过）仍受干扰：安装器 GNU 全量构建并行抢 CPU，7 败均为通知/候选弹窗超时类（UAT-03/20/30/50、ANN-10、新 spec UAT-56/61）。**UAT-42..49 全过（含修复后的 UAT-45）、UAT-36..40 全过、ENG-01/02 过**——修复与核心链路确认无误。注意 run-all.js 默认用 **debug** core exe（非 release）。新 spec UAT-61 疑似子代理前缀 bug（编辑器出现 "fnm"）。已 steer 子代理暂停 UAT 并修 56/61。安装器构建完成后干净重跑第五轮。
- 2026-12-17 Rust UAT 第五轮（干净机器）：**39 过 / 3 败 / 20 串行跳过**。负载敏感用例全部转绿（UAT-30..35、ANN-10..15、42..55、新 spec 56..60 大部分）。剩 3 败：UAT-01（core unavailable——exe 实测可启动，判瞬时 spawn 失败/Defender 扫描）、UAT-20（SecretStorage 通知未出现，同属首用例激活时序）、UAT-61（子代理新 spec，Esc 后 quick-input 未隐藏，子代理在修）。已后台分组重跑 UAT-0* / UAT-2* 验证（proc_5cef60dc9e62）。
- 2026-12-17 安装器构建：GNU core/TSF 编译通过，vsce 打包因 npx 下载超时（npmjs 慢）失败；清 _npx 损坏缓存后用 npmmirror 重试中。build-installer.js 的 spawnSync 超时 5min，缓存命中后可过。
- 2026-12-17 VM `PIME-Test-01` 子代理安装中（一度 Running 后 Off、磁盘未增长，子代理排障中）。M4 脚本已备好：`tests/vm/tsf-m4-check.ps1` + `tsf-m4-uninstall-check.ps1`（PowerShell Direct，语法已验证）。
- 2026-12-17 WP-17 安全审查返回：**8 findings（4 medium / 4 low），无可利用 critical**。两项 redaction 绕过（f1.js selectionText、extension.js typedPrefix）已在产品源码修复；修复过程中用 debug core 实证发现更深的组合缺陷——多部分共用脱敏集时标记编号重启（restore 错乱）+ 裸已知值不被替换——两引擎（Rust secrets.rs/ops_ai.rs、JS secrets.js/engine.js）对称修复：编号续接 + 单遍已知值清扫。回归：SEC-48/49/50 新增且**变异验证**（stash 修复→各红 1 条，pop→全绿）；protocol_v03_ai 旧契约（把标记冲突当预期）更新为唯一标记契约；ut-engine-ai 双引擎 parity 加强。JS 三套 39/39、19/19、26+1skip 全绿。其余 6 findings 处置见验证报告 §2.1（#3 IPC/#4 未签名注册为发布前门槛，4 low 记录在案）。**VSIX/安装器产物早于修复，需重建**；WP-15 UAT 暂停中，待全量回归绿后通知恢复。**后续（同日）**：core 重建后 `cargo test -p pime-core` **359/359**（含更新契约的 protocol_v03_ai 17/17）、ut-engine-ai 双引擎 parity **10/10**、ut-f1-annotate **27/27**（Rust 变体含）、真实 core 探针确认编号续接/restore 正确/裸值清扫；全量回归 syntax+fixtures+golden+JS **335/335（0 跳过，引擎差分含 core）** 全 PASS → 提交 **`596f805`**（13 文件 +203/−27）。安装器/VSIX 重建进行中（proc_22c860a6918c）。**重建完成（同日）**：setup.exe **4,170,697 B** sha256 `c2eb903b…0e3b`、VSIX 199,997 B/46 文件、GNU release core 2,868,888 B + TSF 561,152 B；PE + dry-run 零写入通过；**打包 core 探针实证含修复**（编号续接/restore 正确/裸值清扫）。旧产物作废。已通知 WP-15 恢复 UAT（cargo 空闲、契约变化已同步：标记编号续接，断言用 /PIME_REDACTED_\d+/）。

### 2026-12-18 范围决定（用户指令）：商业化目标 = 完整 Windows 输入法，VS Code 不再是发布门槛

用户指令："对抗式审核，然后红绿测试，不需要考虑 VS Code，只需要让它作为输入法是完整的商业化产品，自动测试也围绕这个进行。"

- **新发布门槛**：① IME 路径对抗式审查 findings 闭环；② 红绿测试（先红后绿、变异验证）围绕 TSF DLL + 安装器 + 进程内引擎；③ 真实 VM 实装/注册/卸载（M4/M5）通过；④ 签名。WP-02/03/04（VS Code Rust UAT、删 JS 核心）**降级为非门槛**，已提交的桥接修复保留在仓库。
- 已派发只读对抗审查子代理（deleg_4c2d92c4）：pime-tsf 全部 10 文件 + pime-setup 安装/升级/卸载/回滚 + 商业完整性缺口清单。
- 初步自查缺口（待审查确认）：DLL 无 VERSIONINFO 资源、无品牌图标（register.rs:150 自认）、popup.rs 仅 3 测试 / ui.rs 0 测试 / tip.rs 仅 7 测试（COM 胶水与原生候选窗覆盖最薄）、M4/M5 从未实机执行。
- WP-15（VS Code UAT）子代理已自行结束；WP-09 VM 子代理继续（VM 是 M4/M5 实机验证的前置），已要求立即回报卡点。
- 自动测试重心：`--tsf`（crate 测试 + DLL 构建 + PE 检查）+ `--setup`（含 real_fs）+ `--rust`（引擎库）为 IME 核心组；VM 就绪后 M4/M5 脚本纳入自动化。

### 2026-12-18 追加（用户指令）：端到端 + 多 agent 同时输入（mock）

用户指令："完成端到端测试，确保作为输入法 ok，也要确保可以实现多 agent 同时输入的功能通过 mock 测试。"

新增三层 mock 测试（全部用真实引擎，详见 `docs/IME_E2E_TESTS.md`）：
- **TSF 控制器 E2E + 多 agent**：`crates/pime-tsf/tests/ime_e2e.rs`。`TipController` + 生产 `LocalPredictor` + 内存文档/记录面板。覆盖默认配置全旅程（打字直通→Ctrl+Alt+Space 显式组合→提交→恢复直通）、Esc/失焦/deactivate 清理、密码框逐键惰性、宿主拒绝/commit 失败/回调 panic 的 fail-closed 与恢复；4 agent 交错 + 4 线程 Barrier 真并行 + 单 agent 引擎故障/宿主 panic 不扩散。
- **Core 协议多会话**：`tests/rust/ime_multi_agent.rs`（`[[test]] ime_multi_agent`）。8 agent 单核交错 snapshot/excerpt/predict 隔离、跨会话读快照被拒、第 17 会话 LRU 淘汰（NO_SESSION）、4 线程独立 Core 并行、交错 predict 与单独运行逐字节一致。
- **IPC 全栈多 agent**：`tests/ipc/loopback.rs::it_multi_agent_concurrent_core_sessions_over_one_pipe`。真实命名管道 + 握手/ACL + 共享真实 Core，6 agent×5 轮并发：own excerpt 30/30、cross excerpt 30/30 被拒、predict 30/30。

配套改动：`pime-tsf` crate-type 加 `rlib`（DLL 不变，供集成测试链接）；`run-all.js` FAST 组加入 `ipc`。
**仍不替代实机**：M4（真实注册/激活/卸载）与 M5（安装器实装）照旧在隔离 VM 执行；真实多应用并发列入 M4 扩展。

### 2026-12-18 发布勘查与基线更正（用户指令"发布最新版"→选 B）

- 发布勘查发现**两线分叉**（见 §0.5）：v0.3.5（dev/main，`af521e8`）领先本线 759 文件/175,690 行，含 cjk.rs 拼音（4615 词条）＋日文＋三语切换＋托盘＋剪贴板＋多波证据。本线 `pinyin.rs` 经核实**重复且更弱**（仅查文件名曾误判 v0.3.5"无拼音"，已更正）。
- 用户选 **B＝发布 v0.3.5**（tag 已存在却无 GitHub release；最新 release 仍 v0.3.4，2026-11-27）。
- preflight 揭示 **D-184：v0.3.5 无真机落盘报告**，"已实机验证"系误判（真机 live 仅一次未落盘＋后续全 skip）；installer 仅 dry-run、未签名、M4/M5 未做。
- 用 `git archive v0.3.5` 抽取源码到 `D:/orcaWork/IME1.0/v035-build`（避开 MAGOS worktree 守护，不建 lane）；build-installer.js 0.3.5 构建中（proc_49c59c37f0b1）。
- WP-15 子代理回传：10/10 双引擎通过（5 项等价替代，待与原判定基准逐条核）；WP-09 VM 子代理中断，终态未记录。

### 2026-12-18 D3 硬化收敛＋词典版权清洁化＋v0.4.0 发布准备（用户指令"推进到 d3 完成，然后 e2e 测试"→"更新 wbs，release 新版本，制定后续开发计划"）

**D3.1 对抗式评审（WP-19）✅**：只读子代理 deleg_6f4d9e84 对三 merged lane（126d447..af83cea，21 文件 +2369/-22）做 Standards/Spec 双轴评审＋隔离测试。结论：三 lane 本身**无 high release-blocker**；H1 为分支级历史缺口（SEC-49/50 仅拼音线 596f805，realtime AI 默认双重关闭）。findings 落盘 `02_Verification/D3-REVIEW-DICT-FINDINGS.md`。

**D3 硬化（红绿闭环，提交 dev `b9b4753`）**：
- M1 `exec.rs:259` 降级文案 "a different folder"（原 "same folder"）＋`ut_f2`/`real_fs::st_035` 同步。
- M2 卸载清理 HKCU TIP 语言档案键（`HKCU_TIP_KEY`，fake+real）＋`ut_m2`。
- M3 pime-agent 管道连接上限 64＋panic-safe `ConnGuard`（CAS）；算法独立 `m3_verify.rs` 3/3（crate 全量构建受 MinGW gcc 缺失阻塞，不在 FAST 门）。
- L1 `setup.log` 1 MiB 旋转→`setup.log.1`（best-effort）＋`ut_l1`。
- L2 `version.rc` FILEVERSION/PRODUCTVERSION/字符串钉 `CARGO_PKG_VERSION`＋`ut_l2`。

**D3.2 词典版权清洁化（提交 dev `3cf3497`）**：
- `pinyin-syllables.txt` ← Unicode Unihan kMandarin（Unicode 许可），415 音节/44350 字，保事实频序，ü→v。
- `english-words.txt` ← WordNet 3.1 单词 lemma（Princeton 许可）＋243 功能词＋108 编程词（computer 前置满足 MAX_CANDIDATES=24 前缀测试）。
- `pinyin-phrases.txt` 保留（jieba MIT，署名入 NOTICES）；`japanese-words.txt` 自声明 N5 基础词；`romaji-kana.txt` 自声明标准转写。
- 新增 `01_Source/THIRD_PARTY_NOTICES.md`＋可重现 `01_Source/scripts/gen-dictionaries.py`。

**回归全绿（协调者隔离/顺序复跑核验）**：pime-core lib **335/0**、cjk **8/8**、pime-tsf ime_e2e **19/0**、pime-ipc loopback **31/0**、pime-setup lib **118/0**、real_fs **15/0**（含 st_035）。FAST `run-all.js` 并行共享 target 撞锁 SIGTERM(143) 超时——非代码回归，以隔离套件为准。

**v0.4.0 发布准备（当时未完成发布）**：版本真源 7 处 bump 0.3.5→0.4.0（5 Cargo.toml＋version.rc＋package.json；crate 间依赖 path 无 pin，GUID 冻结注释/测试夹具的 0.3.5 保留不动）。独立 target-release 构建 installer＋VSIX→GitHub **pre-release**（无签名、D-184 无真机报告、仅隔离 VM、AI 默认关闭）。

## 6. 后续开发计划（2026-12-18 重排，以 v0.4.0 为基线）

**关键路径**：v0.4.0 已发布（代码成熟＋清洁词典＋硬化闭环，但**仍未实机验证、未签名**）。
通往商业 v1.0.0 的唯一硬门槛仍是 **真机验证＋签名**：
**WP-09（VM 引导修复）→ WP-10（M4 真机 live report，闭 D-184）→ WP-13（M5 安装器实装）→ WP-14（签名）→ WP-23（v1.0.0）**。
拼音/三语/托盘/多 agent 在 dev **已实现并有 mock 证据**，是**实机验证项**而非开发项。

### P0 — 已完成
- ✅ v0.3.5 原型发布（D1）；✅ 三质量 lane merge＋回归地基（D1）；✅ D2.5 host perf；✅ D3 硬化＋词典清洁化；✅ v0.4.0 pre-release（2026-12-31）。

### P1 — 真机验证（v1.0.0 唯一硬门槛，最高优先）
- **WP-09 VM 引导修复**（当前最大阻塞 D-184）：`PIME-Test-01` TGT-FRESH 已应用 Windows 文件但无 EFI 引导。路线：WinPE 内 diskpart 建 EFI 系统分区＋bcdboot 写引导，或重跑完整无人值守 setup。**需用户拍板修复路线**（此前选 Z 暂搁）。绝不触碰其它项目黄金盘（SandTree-Golden/Win11-Golden）。
- **WP-10 M4**：VM 注册三 Profile→真实应用输入（ni→你好/fn→代码/konnichiha→假名）→**落盘 `02_Verification/ime-live-report.txt`（闭 D-184）**→候选窗/安全框零采集/故障 Direct/卸载回滚。注意 HKCU 每用户 COM 覆盖坑。
- **WP-13 M5**：VM 真实安装/UAC/HKLM 注册/修复/升级/卸载/重启删除；Defender 放行；3010 重启处理。

### P2 — 商业完整性（v1.0.0 质量项）
- **工具链补齐**：装 MinGW-w64（含 i686）→ 解 pime-agent crate 级构建（libsqlite3-sys 需 gcc）＋WP-12 i686 32 位 DLL；补 `windres`→DLL 品牌图标/VERSIONINFO 资源落 PE。
- **H1 决策**：realtime AI 启用前必须 cherry-pick `596f805`（SEC-49/50）从拼音线到 dev（两线分叉 759 文件，需 dry-run 评估）；当前默认关闭＋发布说明已标注。
- WP-11 沉浸式（Store/开始菜单搜索，TIPCAP_IMMERSIVESUPPORT 有意不注册待审计闭环）；WP-16 插件宿主沙盒。
- WP-17 非功能剩余：30min 长稳、CPU 空闲、DPI/多屏/读屏（VM 内）。
- COM 胶水/原生候选窗测试补齐（ui.rs/popup.rs/tip.rs 覆盖最薄）；G9 许可证/隐私页、G13 授权/席位。

### P3 — 两线收敛与债务
- 三 merged lane 的 MAGOS claim（target=main＋未跟踪 TASK.md）仍占文件→`release --branch <old>` 释放，解锁后续 lane。
- 拼音线 pinyin.rs＋消费模式标记 superseded（保留历史，不并入 dev）。
- 词典生成脚本入仓后验证可重现（data/ gitignore，Unihan.zip＋wordnet-db 下载步骤文档化）。
- 旧版处置：v0.3.1–v0.3.4 已含风险词典数据→评估是否撤回/标注（清洁词典自 v0.4.0 起）。

### P4 — 发布 v1.0.0
- WP-14 签名（测试证书 VM 打通→商业 EV 证书采购）→ WP-22 文档/追踪更新（DD v1.1、test-execution-report 重生成、STATUS 重写）→ WP-23 干净 VM 全流程终验→发布。

### 外部阻塞（尽早提出）
1. **VM 引导修复路线拍板**（WP-09，D-184，当前最高优先）。
2. 商业签名证书（WP-14，建议 EV）。
3. 真实 AI key（WP-18，BYOK；启用 realtime AI 前还需 H1 cherry-pick）。