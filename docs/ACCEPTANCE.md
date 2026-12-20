# 验收清单

在仓库根目录执行自动化检查。发布前按目标平台和安装类型记录实机结果。

## 自动化检查

首次运行 Playwright 前，按 [开发与构建说明](../README.md#开发与构建) 安装 Chromium 和 WebKit。

```sh
npm ci
npm run verify
npm run test:host
npm run check:wasm
npm run format:check
```

- `npm run verify` 检查应用标识、发布脚本、类型、Rust 核心与格式、插件协议、前端单元、网页构建及浏览器流程。浏览器报告位于 `.cache/playwright-report/`。
- `npm run test:host` 使用当前平台的桌面编译环境，覆盖原生文件授权、图片匹配、保存、插件宿主及更新器。使用 `npm run build:desktop -- --no-bundle` 验证当前平台的桌面前端与可执行文件。使用 `npm run build:desktop` 生成安装包供实机检查。
- 插件类型检查使用 `npm run plugin:deepseek:check` 和 `npm run plugin:kha-white:check`。DeepSeek 浏览器测试使用本地模拟服务。真实模型、运行库和在线翻译服务的检查步骤分别见 [Kha White OCR 验证](../plugins/kha-white-ocr/README.md#验证) 和 [DeepSeek 翻译验证](../plugins/deepseek-translation/README.md)。

## 编辑器与文件

- [ ] 新建多页项目，添加、删除和重排图片。创建点和矩形，修改译文与样式，检查撤销、重做和跨页导航。
- [ ] 保存和重开 BF，核对页序、标记、几何、译文和 Ruby 注音。导出 LabelPlus，检查矩形降级、行内格式、注音转换及警告。验证快照在重新关联原图后能恢复。
- [ ] 使用包含多个漫画项目和大量图片的目录。桌面打开其中一个项目，确认同名且校验一致的图片自动关联，同名内容不同或改名的图片留在匹配界面。确认没有校验值的 LabelPlus 页面能按文件名匹配。
- [ ] 点击“哈希匹配”，确认唯一的改名原图自动补齐，重复候选可以手动选择，已匹配页面保持原选择。缺页时可以手动选图，全部关联后才能打开项目。网页核对手动选图流程。
- [ ] 在目标系统的输入法候选窗口中测试中间插字、候选替换、确认后立即保存或切页。用目标设备检查双指手势、画布缩放、标记和图片拖拽、悬浮气泡与不同显示缩放比例。

## 桌面安装与更新

- [ ] 在目标系统启动桌面安装版，验证自定义窗口控件、标题栏拖动和双击、系统窗口动作及应用菜单。
- [ ] 在系统中双击 `.bf`，分别验证冷启动和已有实例的打开流程。验证另存为、写入失败提示，以及未保存项目的关闭确认。
- [ ] 用 Windows MSI、Windows NSIS 或 macOS 安装版验证更新检查、下载、取消和安装重启。Windows 另测通用通道的 MSI → NSIS 迁移。
- [ ] 确认取消退出或保存失败时保留工作区。更新后确认应用版本、文件关联、用户设置、项目和插件资源。GitHub/Gitee 安装包与清单的验证步骤见 [更新发布说明](../deploy/updater/README.md)。
