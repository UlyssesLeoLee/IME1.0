# Programming IME v0.4.0（原型 / Pre-release）

> ⚠️ **这是未签名的原型预发布。这一版没有在真实 Windows 上安装或打字验证过，只适合在隔离的 Windows 11 虚拟机里评估，不要在日常工作机上安装。**

Programming IME 是一款以**编程输入**为核心、兼顾拼音中文和日文假名输入的 Windows 输入法（TSF 文本服务）。

## 相对 v0.3.5 的变化

**词典来源可商用**
- 拼音音节表改由 Unicode Unihan（kMandarin）生成：416 个音节，44,351 个汉字。
- 英文词表改由 WordNet 3.1 和自维护的功能词、编程词构成：85,305 个词，替换原来不可商用的词频来源。
- 拼音短语沿用 jieba 数据，并补上 MIT 署名。
- 每个词典的来源和许可见 `THIRD_PARTY_NOTICES.md`；词典可用 `scripts/gen-dictionaries.py` 重新生成。

**英文候选更准**
- 按词的常用程度排序。373 个常用词的评估中，342 个能在前 5 个候选里找到（v0.3.5 的词典是 314 个）。
- 补充了复数、时态等变化形式和技术用词。
- 候选会保留你输入的大小写。
- 不再把 `fnma` 这类缩写和罗马数字当成单词弹出来。

**安装与稳定性**
- 卸载时会清掉当前用户名下的输入法语言档，不再残留。
- 拒绝降级安装，并修正了提示文案。
- 安装日志超过 1 MiB 自动轮换。
- AI 代理管道最多 64 个连接，防止资源耗尽。
- `pime_tsf.dll` 带有与产品一致的版本信息。

## 安装
- 运行 `ProgrammingIME-0.4.0-win-x64-setup.exe`（x64，**未签名**，SmartScreen 会警告）。
- 加 `--dry-run` 只校验安装包并打印计划，不改动系统。
- 返回码 `3010` 表示需要注销或重启才能完成。
- 如果存在 `HKCU\Software\Classes\CLSID\{43F95ED1-95B4-421D-8F5A-837128C2D854}\InProcServer32`，它会优先于新安装的 DLL。请先删除这个键，再注销并重开应用。

## 校验
- 安装包大小：15,650,545 字节
- 安装包 SHA-256：`43fef7180de0f659aa8888e62a7815e078501a9aa4a94d2987c8425399305d4d`
- VS Code 扩展大小：232,582 字节
- VS Code 扩展 SHA-256：`b6327a7fb18bbd17aeccde820e382752ef9e43693e6d08c8c2c081179af2e10a`
- 安装包内 10 个文件的哈希已逐个核对，所有可执行文件只导入 Windows 自带的 DLL。

## AI 与隐私
- **AI 默认关闭**（`programmingIme.aiEnabled` 和 `programmingIme.realtimeAI` 都是 `false`）。
- 开启并授权后，整个文件或光标附近的代码会发送给你指定的第三方服务。
- 发送前会扫描敏感信息，但**不能发现所有秘密**。
- **请不要开启 `realtimeAI`**：实时 AI 这条路径的敏感信息处理还缺一项修复（SEC-49/50）。

## 已知限制
- 安装程序和卸载程序没有自带图标，只影响显示。
- **未签名**：受保护的进程可能拒绝加载这个 DLL，安全软件也可能拦截。
- **真机验证未完成（D-184）**：安装包只跑过 `--dry-run`；真实应用里的打字、候选选择、安装、升级和卸载都没有验证。
- 开始菜单搜索等沉浸式界面暂不支持；32 位应用暂不支持。

## 测试
- 完整门禁连续三轮全部通过：核心 480 项、TSF 445 项、TASE 1209 项、agent 86 项、安装器 138 项、JavaScript 379 项（其中 1 项按设计跳过）。
- 变异测试：77 个故意写坏的改动全部被测试发现。
- VS Code 自动验收：Rust 引擎 60 项全过；JavaScript 引擎 59 项通过、1 项按设计跳过。
- 以上都是自动化测试，不能代替真机验证。

## 附件
- `ProgrammingIME-0.4.0-win-x64-setup.exe`：Windows x64 安装包（未签名）
- `ProgrammingIME-0.4.0-win-x64-setup.exe.sha256`：校验和
- `programming-ime-vscode-bridge-0.4.0.vsix`：VS Code 扩展

许可证：AGPL-3.0-only（代码）；词典数据的许可见 `THIRD_PARTY_NOTICES.md`。
