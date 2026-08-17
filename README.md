# Electron HELLDIVERS2 Quick Stratagem Tool

> 由 Qoder 编辑器和 DeepSeek-V4-Flash-0731 制作

专为《HELLDIVERS 2》设计的 Windows 战备快捷输入工具（Electron 版），数据与图标参考 [Ooxygen7/HELLDIVERS2_QuickStratagemTool](https://github.com/Ooxygen7/HELLDIVERS2_QuickStratagemTool) 制作。

> 本工具不会读取或修改游戏内存，仅通过 Windows 标准输入接口（SendInput + scancode）发送按键。请自行了解并遵守游戏及平台规则。

## 功能

- 内置 100 条战备数据（支援武器 / 轨道 / 飞鹰 / 部署 / 哨戒 / 背包 / 载具 / 任务），启动时后台自动检查原版仓库更新并增量同步图标；左侧战备库提供**最近使用**（最近 10 条）快捷分组
- LOADOUT 槽位（默认 10 个，可调至 14）：点击添加 / **拖拽放置**（战备库拖入、槽位间移动/交换）；支持**多套预设**保存/加载/更新/重命名/删除，同名自动提示覆盖
- **触发键绑定在格子上**（清空/替换战备不丢键），支持**组合键**（按住 Ctrl/Alt/Shift 再按触发键，如 Ctrl+1）；绑定重复触发键时会提醒并可选覆盖
- **Ctrl+Z 全局撤销**：LOADOUT 与绑定操作可一键回退（输入框内不拦截）
- 按键模拟使用 **Windows scancode**（对齐原版 input.rs 验证结论，游戏内可直接识别），支持扩展键（方向键 / 右 Ctrl 等）
- 输入模式：按住呼出键输入（hold）/ 点按输入（tap）/ 仅方向键（directionOnly），三个延迟参数可调；方向键映射支持**键盘录入**绑定
- **投掷键**：方向序列输入完成后自动点击自定义按键（默认鼠标左键，可设右键/中键/侧键或关闭），如 ↑→↓↓（左键）——无需手动在游戏中丢出战备球；执行动画尾部显示投掷键徽标
- 透明悬浮窗：点击选择、执行键执行（默认中键，可录制任意键/组合键）、执行时方向键帽序列动画，高度自适应内容；**锁定穿透**（鼠标完全穿透到游戏，锁定后主题变红、透明度可调）、**接触键**（锁定后按住临时操作悬浮窗）、**折叠/展开**、滚轮选择（可开关）
- **游戏进程检测防误触**：自动检测 `helldivers2.exe` 是否运行（托盘与主界面实时显示）；开启"仅游戏运行时触发"后，游戏未启动时忽略触发键/执行键，桌面操作不再误触发宏
- **键位总览 + 全局冲突检测**：主界面一键查看全部槽位触发键与系统键；自动检测键位冲突（触发键重复 / 与呼出键、方向键、执行键、接触键互相抢占）并逐条提示
- **配置导入/导出**：完整配置（LOADOUT/键位/预设/设置）导出为 JSON 文件，可备份或分享导入
- 系统托盘常驻，单实例运行
- 绑定键可录制（Esc 取消录制）：触发键、方向键映射、**呼出战备栏键**（仅键盘键）、**悬浮窗执行键**（支持组合键）、接触键均可点击按钮后按任意键设置

## 安装

两种方式任选：

- **安装版**：运行 [Releases](https://github.com/FurryShaoDe/Electron_HELLDIVERS2_QuickStratagemTool/releases) 中的 `HD2 Quick Stratagem Tool Setup <版本>.exe`，按向导安装
- **免安装版**：解压/复制 `win-unpacked` 目录到任意位置，双击 `HD2 Quick Stratagem Tool.exe`

退出应用请使用托盘菜单"退出"，不要强制结束进程。

## 快速上手

1. 在主界面左侧"战备库"点击条目，加入 LOADOUT 槽位
2. 点击槽位选中，右侧点"绑定触发键"，按下要绑定的按键（Esc 取消）
3. 在"游戏设置"中确认呼出战备栏键（默认 Ctrl，可点击按钮重新录制）、输入模式（按住/点按）、方向键映射（W/A/S/D）与**投掷键**（默认鼠标左键，输完序列自动丢球；如不需要可设为"无"）和游戏内一致
4. 进入游戏，展开战备栏后按下绑定键，工具自动输入对应方向序列
5. 点击标题栏"悬浮窗"可显示/隐藏透明悬浮窗（点击选择、按下执行键执行——默认中键，可录制；锁定穿透后可滚轮切换 + 执行键执行，按住接触键临时操作悬浮窗）

建议先在安全环境测试按键与延迟；不同电脑、键盘和游戏帧率可能需要微调延迟参数。

## 开发

环境要求：Node.js 18+（开发用 v24 验证）、Windows 10/11 x64。

```bash
npm install        # 安装依赖（含 koffi、uiohook-napi 原生模块，均带预编译二进制）
npm start          # 开发模式启动（日常验证用，改代码即生效）
npm test           # 单元测试（node --test test/：宏时序/键表/解析器/配置等 36 用例）
npm run check      # 全量语法检查（src/renderer/scripts/test 下所有 JS 文件）
npm run sync-data  # 联网同步原版仓库数据快照（data/stratagems.json、defaults.json、icons/）；国内网络需设置 GITHUB_TOKEN 环境变量
npm run test-hooks # 全局钩子自测（注入按键验证事件链路）
npm run dist       # 打包完整 NSIS 安装包（dist/）
npm run dist:dir   # 仅生成免安装版 win-unpacked（更快）
```

> CI：仓库已配置 GitHub Actions（`.github/workflows/ci.yml`），push/PR 自动跑 `npm test` + `npm run check` + 内置数据校验。

> `sync-data` 说明：联网从原版仓库 [Ooxygen7/HELLDIVERS2_QuickStratagemTool](https://github.com/Ooxygen7/HELLDIVERS2_QuickStratagemTool) 获取数据并重建内置快照，**无需本地 clone 原版仓库**；图标仅下载本地缺失的（增量）；**自动使用系统代理或 `HTTPS_PROXY` 环境变量**。发布新版前建议执行一次刷新内置快照，让新用户首启即为最新数据；日常开发自测无需执行（本机数据由运行时自动同步维护）。
>
> **国内网络**：需设置 `GITHUB_TOKEN` 环境变量（[创建 Token](https://github.com/settings/tokens)，无需任何权限），脚本将使用 GitHub API（5000次/小时）替代 raw.githubusercontent.com 以避免限流：
> ```powershell
> # 永久设置（管理员权限）
> [System.Environment]::SetEnvironmentVariable('GITHUB_TOKEN', 'ghp_xxxx', 'User')
> # 或临时设置（当前窗口有效）
> $env:GITHUB_TOKEN="ghp_xxxx"
> npm run sync-data
> ```

打包依赖镜像（国内网络）：

- **最快方案（推荐）**：本地已有 Electron（`npm install` 后 `node_modules/electron/dist` 存在）时，用 `ELECTRON_OVERRIDE_DIST_PATH` 跳过 110MB 在线下载（electron-builder 官方变量，NSIS 等仍走镜像）：

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
$env:ELECTRON_OVERRIDE_DIST_PATH="$PWD\node_modules\electron\dist"
npm run dist
```

> 注意：override 模式下 electron-builder 不校验版本，升级 electron 依赖后需重新 `npm install`，并确认 `node_modules/electron` 与 package-lock.json 版本一致。

- 纯镜像兜底（无本地 Electron 时自动下载）：

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
npm run dist
```

## 技术要点

- 主进程（`src/`）：窗口 / 托盘 / IPC / 数据同步 / 全局钩子 / 按键模拟
  - `input.js`：koffi 调用 user32 SendInput，`KEYEVENTF_SCANCODE` 发送，扩展键补 `KEYEVENTF_EXTENDEDKEY`
  - `hooks.js`：uiohook-napi 全局钩子（键盘 / 鼠标 / 滚轮），宏运行期间抑制自触发
  - `data-sync.js`：GitHub API 下载 index.html（有 Token 时，5000次/小时），SHA-256 对比增量更新；无 Token 回退到 raw.githubusercontent.com + ghproxy 镜像
- 渲染层（`renderer/`）：主界面三栏布局 + 透明悬浮窗，contextIsolation 安全隔离
- 数据（`data/`）：`stratagems.json`（100 条战备）、`defaults.json`（默认设置）、`icons/`（110 个 SVG + 应用图标）

## 已知事项

- OCR 自动识别暂未包含，规划后续版本
- 战备数据随原版仓库自动同步，新增战备无需升级应用

## 许可与声明

本项目采用 [GNU Affero General Public License v3.0](LICENSE)（`AGPL-3.0-only`）许可，衍生自 [Ooxygen7/HELLDIVERS2_QuickStratagemTool](https://github.com/Ooxygen7/HELLDIVERS2_QuickStratagemTool)（同样采用 AGPL-3.0）。战备数据与图标来自原版仓库，原版权归原作者所有；本项目代码版权归 ShaoDe 所有，按 AGPL-3.0 条款分发。

本项目是社区工具，与 Arrowhead Game Studios、Sony Interactive Entertainment 或《HELLDIVERS 2》官方没有隶属或授权关系。游戏名称、图标及相关素材的权利归各自权利人所有。

## 免责声明

本工具仅供学习与娱乐，请勿在多人竞技模式中影响其他玩家体验。使用本工具产生的任何后果由使用者自行承担。
