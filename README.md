# Mardikor

Mardikor 是本地 Markdown 与 MDK 编辑器。桌面端可以编辑单个 Markdown 文件，也可以把多篇文稿、插图和附件组织成一个 MDK 工程，并按预设导出 PDF 或 EPUB。配套的命令行工具 `mardikor` 可以在终端和脚本中创建、校验和打包工程。

[下载最新版本](https://github.com/MaidTendouAris/Mardikor/releases/latest) · [桌面使用指南](docs/USER_GUIDE.md) · [命令行指南](docs/CLI.md) · [版本记录](docs/releases/)

## 桌面端

- **写作与阅读**　可以在源码、可视化编辑和预览之间切换，也可以双栏对照。源码编辑器使用 Monaco Editor。可视化编辑按页加载，单篇文稿超过可视化编辑上限时仍可使用源码编辑。
- **工程管理**　通过工程目录编排多篇文稿，通过标题大纲定位章节。可以将资源拖入编辑器，并在交付前校验工程。
- **Windows 安装**　向导展示 MIT 许可证，首次安装默认勾选 `.md` 关联。检测到已有安装时，向导在原目录升级，并预填已保存的关联偏好。`.mdk` 和 `.mdke` 自动关联。安装版默认每日检查更新，下载和安装由用户手动发起。便携版可直接运行。

## MDK 工程格式

当前桌面端与 CLI 使用 MDK v2。普通 `.mdk` 工程采用标准 ZIP 容器，所有条目按 STORE 方式保存。解包后可以直接查看 Markdown、资源和附件。

`mdk.toml` 声明格式版本、用途和作品信息。`contents.toml` 分别登记正文和目录节点，因此同一篇正文可以在目录中出现多次。`publication.toml` 可以定义用于发布 PDF 或 EPUB 的命名预设。旧版 MDK 工程请使用对应版本的 Mardikor 打开。

| 查阅内容 | 文档 |
| --- | --- |
| 格式与示例 | [MDK v2 规范](docs/MDK%20Format%20Specification%20v2.md) · [设置字段参考](docs/MDK%20v2%20Settings%20Reference.md) · [可打包的示例工程](docs/examples/v2/README.md) |
| Markdown 语法与呈现 | [桌面端渲染规范](<docs/Markdown Rendering Specification v1.md>) · [MDK v2 扩展语法](<docs/MDK v2 Markdown Syntax Extensions v1.md>) |
| 访问保护与压缩分发 | [MDKP / MDKE 封装规范](docs/MDK%20Protection%20and%20MDKE%20Specification%20v1.md) |
| 旧格式与迁移 | [MDK v1 规范](docs/MDK%20Format%20Specification%20v1.md) · [迁移记录](docs/MIGRATION.md) |

## 使用与开发文档

| 查阅内容 | 文档 |
| --- | --- |
| 编辑与导出 | [使用指南](docs/USER_GUIDE.md) · [导出配置](docs/EXPORTING.md) · [出版字体](docs/EXPORT_FONT.md) |
| 命令行 | [中文指南](docs/CLI.md) · [English guide](docs/CLI.en.md) |
| 桌面开发 | [开发指引](docs/DEVELOPMENT.md) · [构建与打包](docs/BUILDING.md) · [图标说明](docs/ICONS.md) |
| 维护与发布 | [项目规划](docs/Planning%20Document.md) · [更新与发布](docs/UPDATING.md) · [许可证说明](docs/LICENSING.md) |

桌面端使用 Electron、TypeScript 7 和 React。从仓库根目录运行以下命令可启动开发版，需要 Node.js 22.12 或更高版本。

```sh
cd Mardikor-Desktop
npm ci
npm run dev
```

项目源码采用 [MIT 许可证](LICENSE)。
