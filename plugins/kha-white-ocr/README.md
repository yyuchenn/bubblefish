# Kha White OCR for Bubblefish

真实的本地日文漫画 OCR 插件。网页在插件 Worker 中使用 ONNX Runtime Web 1.31.1 的单线程 WASM，桌面优先使用新 SDK 的 Rust 原生 stdio 进程。两端共用 Rust 图像处理、token 选择和文本解码代码，不需要 Python、OCR 服务或 CDN。

## 构建和安装

从仓库根目录执行。需要项目要求的 Node.js、Rust、`wasm32-unknown-unknown` target，以及与 Cargo.lock 匹配的 wasm-bindgen CLI。先运行 `npm run build:wasm`，由项目锁定的 wasm-pack 准备对应 CLI。构建脚本兼容预编译工具和源码安装缓存，并校验精确版本；也可通过 `BUBBLEFISH_WASM_BINDGEN` 显式指定匹配的 CLI。

```sh
npm ci
rustup target add wasm32-unknown-unknown
npm run build:wasm
npm run plugin:kha-white:check
npm run plugin:kha-white:build -- --web-only
npm run plugin:kha-white:models
```

生成 `dist/plugins/kha-white-ocr-plugin-web.bfplugin` 和 `dist/models/kha-white-manga-ocr-fp32.bfmodel`。模型包约 440 MiB，默认从 Git 忽略的 `.cache/kha-white-ocr/onnx_model/` 读取 `encoder.onnx`、`decoder.onnx`、`config.json`、`vocab.txt` 并校验每个文件的大小与 SHA-256。已有这四个文件时，可以放入默认目录，也可以指定原有位置。

```sh
npm run plugin:kha-white:models -- --model-dir /path/to/verified/onnx_model
```

1. 在 Bubblefish 的“设置 → 插件”中安装 `.bfplugin` 并启用。
2. 打开“Kha White OCR 模型管理”，选择 `.bfmodel` 并点击“导入模型”。导入使用 4 MiB 分块、增量 SHA-256 和原子提交；可以取消，失败不会替换原有有效模型。
3. 点击“运行内置样例自检”，正确文字应为 **今日はいい天気ですね。**。
4. 打开图片项目，框选文字区域，在“OCR 插件”中选择“Kha White OCR（日文）”，点击“识别原文”。结果进入标记的原文辅助字段，可撤销、重做和保存。

模型保存在当前应用或站点的插件资源存储中。刷新后可以继续使用，清除模型和卸载插件会删除相应资源；不会写进 BF、项目历史或自动快照。浏览器存储配额不足时导入失败，需要释放空间后重试。离线指模型和运行库不需要联网；应用本身未增加 PWA，仍需能打开应用静态资源。

模型管理面板在网页和桌面跟随软件当前主题。切换主题时，文件选择、进度和正在进行的模型导入保持连续。初始化超过 5 秒时可点击“重试加载”。开发约定见 [面板主题变量](../../docs/PLUGINS.md#主题与基础样式)。

在插件管理中查询状态、运行自检或释放会话时，卡片显示运行阶段、结果摘要和可展开的完整返回数据。状态包含模型导入情况、实际后端和会话状态。自检以识别出内置样例的准确文字为通过条件，可在加载、编码及逐 token 生成步骤之间取消。插件确认取消后即可运行下一条命令。替换已安装的开发包时，先保留配置和模型包，再卸载、安装并重新导入模型包。

## 准备模型文件

缺少已转换文件时，可从仓库根目录显式运行转换工具。需要 Python 3.12，并为固定依赖和模型准备本地空间。下面是 macOS 和 Linux 的命令，Windows 可使用 `py -3.12` 创建环境，并以 `.cache\kha-white-ocr\conversion\venv\Scripts\python.exe` 运行后续 Python 命令。

```sh
python3.12 -m venv .cache/kha-white-ocr/conversion/venv
.cache/kha-white-ocr/conversion/venv/bin/python -m pip install -r plugins/kha-white-ocr/conversion/requirements.txt
.cache/kha-white-ocr/conversion/venv/bin/python plugins/kha-white-ocr/conversion/convert_to_onnx.py
npm run plugin:kha-white:models
```

转换工具默认从 Hugging Face 下载固定版本的官方 checkpoint 到 `.cache/kha-white-ocr/conversion/source/`。也可以传入 `--model /path/to/checkpoint` 使用已有的本地 checkpoint。转换在 CPU 上运行，校验输入权重和 ONNX 输出，全部文件通过当前模型清单校验后才移入输出目录。可用 `--output` 指定空闲目录。常规插件构建和模型打包直接使用本地文件。

## macOS ARM64 原生包

官方 ONNX Runtime 1.31.1 ARM64 动态库要求 macOS 14.0 或更高版本。

原生包必须携带 ONNX Runtime 1.31.1 动态库。下载脚本从微软官方 [Microsoft.ML.OnnxRuntime NuGet CPU 包](https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime/1.31.1)提取目标平台的运行库，版本读取根 `package.json` 的精确 `onnxruntime-web` 依赖。下载结果保存在 `.cache/ort/1.31.1/<target>/lib/`，构建脚本自动发现该缓存：

```sh
node plugins/kha-white-ocr/fetch-runtime.mjs --target aarch64-apple-darwin
npm run plugin:kha-white:build -- --target aarch64-apple-darwin
npm run plugin:kha-white:smoke
```

也可用 `--ort-runtime /path/to/libonnxruntime.1.31.1.dylib` 或 `BUBBLEFISH_ORT_RUNTIME` 显式指定同版运行库。NuGet 内的 `libonnxruntime.dylib` 在提取时保存为 `libonnxruntime.1.31.1.dylib`。Rust 绑定 `ort 2.0.0-rc.10` 通过 ONNX Runtime 向后兼容的 C API 22 加载 CPU 运行库。

生成 `dist/plugins/kha-white-ocr-plugin-aarch64-apple-darwin.bfplugin`。包内同时保留 Web 后端。原生程序根据自身安装位置定位运行库，不依赖 `ORT_DYLIB_PATH` 或开发目录。第一次识别读取本地模型并创建两份 Session；后续复用，释放会话后再按需加载。

原生 smoke 会解压实际发布包到临时目录，移除 ORT／DYLD 环境变量，在无关工作目录运行真正 stdio 插件。它检查激活不加载模型、缺模型报错、准确文字与 tokens、命令进度和摘要、真实解码阶段取消后同进程重试、会话复用、reset 后重载、直接 OCR、停用和正常退出。可用 `--package`、`--models`、`--report` 指定输入或证据位置。

## Windows x64 构建

在安装 Rust MSVC 工具链与 Visual Studio C++ Build Tools 的 Windows x64 环境中运行，下载官方 **CPU 版 ONNX Runtime 1.31.1**：

```powershell
npm ci
rustup target add wasm32-unknown-unknown
npm run build:wasm
node plugins/kha-white-ocr/fetch-runtime.mjs --target x86_64-pc-windows-msvc
npm run plugin:kha-white:build -- --target x86_64-pc-windows-msvc
```

生成对应 `kha-white-ocr-plugin-x86_64-pc-windows-msvc.bfplugin`。也可显式传入 `--ort-runtime C:\onnxruntime-1.31.1\lib\onnxruntime.dll`，其同目录必须包含 `onnxruntime_providers_shared.dll`。构建会一并打包同目录所有 DLL，权重通过独立 `.bfmodel` 导入。CI 在 Windows 上检查构建、打包和运行库初始化与退出。完整的 Windows OCR 推理可通过安装模型后运行原生自检验证。使用其他桌面架构时可安装 Web 后端包。

检查 Windows x64 专用源码可运行 `cargo check --locked --target x86_64-pc-windows-msvc --features native -p bubblefish-kha-white-ocr --bin kha-white-ocr`。

## 算法与模型契约

来源为 `kha-white/manga-ocr-base`，固定 revision `aa6573bd10b0d446cbf622e29c3e084914df9741`，Apache-2.0；模型文件校验值记录在 `model-manifest.json`。使用已验证 FP32、opset 14、自包含 ONNX，不加入量化、GPU 或 KV cache。

预处理与旧 Rust 插件一致：图片解码、`to_luma8` 后转 RGB、Triangle 拉伸至 224×224、NCHW FP32、`(pixel * rescale_factor - .5) / .5`，其中 rescale_factor 使用配置中的 FP32 值。Pillow 和 Canvas 的灰度／缩放算法不能替代它。Encoder 产生 `[1,197,768]`；Decoder 接收 int64 token 序列、encoder 输出和全 1 mask，产生 `[1,L,6144]` logits。起始 token 为 2，每步取最后位置最大值，平局取最先索引；遇 3 停止，最多 300 步。

词表跳过五种特殊 token，移除 `##`、Unicode 空白，替换省略号。旧 Rust 对连续 `・`／`.` 使用 UTF-8 字节长度的行为被保留，例如 `・・` 变成六个点，与 Python 参考的字符长度处理有差别。

网页在解码步骤间让出事件循环并检查取消。原生由独立控制线程接收取消，在当前同步 ORT 运算结束后的检查点停止后续步骤；不会强行打断正在执行的 ORT 调用。宿主立即停止采纳取消后的结果，在确认执行结束前显示“正在取消”，并在输入改变后丢弃过期结果。取消不会关闭整个实例，其他任务及再次识别仍可使用；停用强制结束执行器时，该实例的模型内存随之释放。

## 验证

```sh
cargo test -p bubblefish-kha-white-ocr
npm run plugin:kha-white:check
cargo run --locked -p bubblefish-kha-white-ocr --features native --example runtime-check -- .cache/kha-white-ocr/aarch64-apple-darwin
npm run plugin:kha-white:smoke
node plugins/kha-white-ocr/verify-numerics.mjs
npx playwright test tests/local-resources.spec.ts tests/kha-white.spec.ts
```

`runtime-check` 接受解压后插件的根目录，不需要模型，使用与插件相同的运行库定位和初始化／退出逻辑。Windows 将示例路径中的 target 替换为 `x86_64-pc-windows-msvc`。真实 OCR 浏览器用例优先安装已生成的 `.bfmodel`，也可从默认目录的四个模型文件打包。两类输入都缺失时明确跳过。原生自检和数值校验默认使用相同的本地模型目录，也接受 `--models`。

数值检查对比 native ORT 与同版 ORT Web WASM 的 encoder 和多种 decoder 序列长度，证据输出到忽略的 `.cache/`。`preprocess-reference.json` 固定记录原版 Rust 预处理器为日文样例生成的 602,112 字节 FP32 tensor 的哈希。普通 Rust 单测即可核对该基准。完整数值校验也核对 native tensor，并逐字节比较 WASM 的结果。

模型、运行库、生成 WASM 和构建产物不提交到 Git；模型包携带完整模型来源与 Apache-2.0 许可证，插件包携带 ONNX Runtime MIT 许可证及归属说明。
