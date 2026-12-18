# D3 对抗式评审 + 词典版权审计 findings（2026-12-18）

来源：deleg_6f4d9e84（alibaba/qwen4-max 只读子代理）。评审基线 126d447..af83cea（21 文件 +2369/-22）。

## D3.1 代码+安全评审
三条 lane 本身**无 high release-blocker**。所有宣称经逐文件 diff＋隔离实跑证实（Rust 922 项＋JS 104/104 全绿）：
F1 GUID 零数值改动、TSF 交互 19 项 E2E、IPC 单 ACE D:P/超帧拒绝、G11 HKCU COM 清理、F2 step0 降级守卫、G10 持久日志、shutdown 5s、64 连接/8 快照/64MiB、DLL VERSIONINFO 0.3.5（GetFileVersionInfoW 实证）。

### 需修缺陷
- **H1（high，先于基线 126d447 的分支集成缺口，非 lane 引入）**：WP-17 SEC-49/SEC-50 修复 commit `596f805` 仅在未合并 sibling `UlyssesLeoLee/dev`(tip 4d40137)。dev 上 realtime typedPrefix 未脱敏（extension.js:132 raw；ops_ai.rs privacy_redact 无 bare-known-value sweep）。缓解：realtime AI 双开关默认关（aiEnabled=false ∧ realtimeAI=false）＋workspace trust＋provider grant。release_blocker=false（lane 无回归）；**启用 realtime AI 发布前须 cherry-pick 596f805**。SEC-48 等价已由 dev 的 redactRanges 修复（f1.js:466-476，UT-062/ANN-86）；SEC-50 编号续接已实现（ops_ai.rs:619）。
- **M1（med，lane 引入）**：F2 降级拒绝文案 exec.rs:259 "install into the same folder" 应为 "a different folder"（同目录降级正确建议是换目录）。被 ut_f2(exec.rs:1406-1410)＋real_fs st_035 钉住，改文案需同步两测试。行为正确（step0、字节不变）。
- **M2（med，先于基线）**：卸载残留 per-user CTF TIP 键 `HKCU\Software\Microsoft\CTF\TIP\{43F95ED1-...}`。G11 删 COM override 但 KEYS(tsf.rs:45-50) 只含 HKLM TIP+COM，无 HKCU TIP 删除步骤。注册表卫生/ghost 条目，非代码执行。
- **M3（med，先于基线）**：pime-agent serve.rs:802-830 管道服务器每客户端无上限 spawn 线程（本地资源耗尽面）；pime-ipc endpoint.rs:200-252 有 64 slot 上限但生产 agent 服务器无 cap。
- **L1** setup.log append-only 无旋转/上限（log.rs:27-45）。
- **L2** version.rc 硬编码 0,3,5,0 无 CARGO_PKG_VERSION 一致性检查（未来版本漂移风险）。
- **L3** VERSIONINFO best-effort，缺 rc.exe 静默降级 warning（release 管线应断言存在）。
- **L4** 提权安装日志写提权账户 LOCALAPPDATA 而非发起用户（cli.rs:631-635,926-930）。
- **L5** version_is_newer unwrap_or(0)：损坏 prior-manifest 版本可绕 F2（需安装目录写权限，非有意义权限边界）。

### 更正
- 控制帧上限实为 **64KiB=65536**（frame.rs CONTROL_FRAME_MAX），非 60000；loopback.rs:107 的 60_000 只是测试 handler 的 Control/Bulk 分类启发式。

## D3.2 词典版权审计（商业发布硬伤）
5 文件均无头部来源声明，由 fc0c612（Round 16, 2026-11-05）一次性引入，提交说明无来源/许可。**已随 v0.3.1–v0.3.4 公开安装包分发，风险已暴露**。仓库 LICENSE=AGPL-3.0-only（仅代码）。

| 文件 | 行数 | 推断来源 | 许可 | 商业判定 | 处置 |
|---|---|---|---|---|---|
| english-words.txt | 3000 | google-10000-english-usa.txt 前3000行（逐行100%一致；Google Web Trillion Word Corpus/LDC2006T13） | 上游仅教育/个人/研究，明示不建议商用 | **需替换（高风险）** | 换 WordNet 词元/自建词频，或购 LDC 许可 |
| pinyin-syllables.txt | 410→21837字 | 来源不明完备拼音字表（疑似有版权字典汇编） | 未知 | **需替换（高风险）** | Unihan kMandarin（Unicode 许可）或 CC-CEDICT 重新生成 |
| pinyin-phrases.txt | 4615 | 100% 命中 jieba dict.txt（词频前~4600） | jieba MIT | **需署名（中风险）** | 补 jieba MIT 声明＋THIRD_PARTY_NOTICES，或换 CC-CEDICT 子集 |
| japanese-words.txt | 175 | 未知（N5 基础词，疑手写/LLM） | 未知 | **需声明/替换** | 声明自制，或换 JMdict/EDICT 子集（CC BY-SA 4.0，EDRDG 署名） |
| romaji-kana.txt | 131 | 标准罗马音→假名转写（自维护，e0af32a 纠错） | 事实性规则无独创性 | **OK** | README/NOTICES 声明自维护 |

### 系统性动作
- 新增 THIRD_PARTY_NOTICES＋词典来源文档（逐文件来源/版本/许可/生成脚本）。
- AGPL 代码＋CC BY-SA 数据可共存；BY-SA 相同共享义务落在词典数据及衍生，署名须随安装包分发。
- 替换后发新版（v0.4.0），评估旧版 v0.3.1–v0.3.4 处置。

##  remediation 计划
1. lane-dict：替换 english-words＋pinyin-syllables（可溯源许可数据），补 pinyin-phrases jieba MIT 署名＋japanese-words 来源声明，新增 THIRD_PARTY_NOTICES＋生成脚本。
2. lane-hardening：M1 文案（红绿）＋M2 HKCU TIP 清理＋M3 连接上限＋L1 日志旋转＋L2 version.rc 一致性 pin。
3. H1：cherry-pick 596f805 核心脱敏（realtime AI 默认关，VS Code 出范围；核心 ops_ai/secrets 部分纳入）。
4. 合并→FAST 门→E2E（ime_e2e＋多 agent）→v0.4.0 RC。