# u-king.org 网站骨架

静态站，结构对齐 u-claw.org 的 Vercel 部署方式。

## 内容

| 路径 | 作用 |
|---|---|
| `index.html` | 下载落地页（黑金主题，下载按钮指向 `/download/...`） |
| `skills/install-windows.json` | **服务器下发的安装 skill**。app 内嵌同源兜底版；此文件 `version` 调大后，所有客户端下次安装自动用新清单（改 npm 源、加修复步骤、换 Node 版本都不用发版） |
| `skills/xiapan-models.json` | 虾盘云对话与作图模型目录。客户端只接受版本号更高且格式有效的目录。 |
| `download/`（待放置） | `U-King-Setup.exe`（NSIS 安装包）与 `U-King.exe`（绿色单 exe），从 `src-tauri/target/release/` 拷入 |

## 部署

站点为纯静态；部署由维护者的发布流程完成，见仓库根 README。


## 发布前

在同一份干净源码上生成 Windows 双包、Mac 通用 ZIP 和 DMG。用 `scripts/verify-mac-release.py` 核对 Mac 产物、两个架构及内置更新公钥，保留 `mac-release-proof.json`。将 `UKING_MAC_MANIFEST_PRIVATE_KEY_PATH` 设为仓库外的签名密钥文件路径。发布器会在本机签名，并用仓库的更新公钥回验。不要把密钥放进源码、发布配置或上传文件。

每个站点的私有配置可用 `macInstallerPaths` 指定 `install-mac.sh` 的完整落点。模型目录要覆盖客户端使用的所有 URL，包括重定向后的 `skills/xiapan-models.json`。先运行 `bash website/deploy.sh plan --config "$RELEASE_CONFIG"`。获得发布授权后用相同配置执行 `publish`，检查发布日志记录为 `completed` 后回下载验证。

## 验收实际下载

在仓库根目录运行。下面的命令只读取文件，外网检查使用匿名 HTTPS GET，不执行下载内容。

```sh
# 离线回归，不访问网站
node --test scripts/check-public-release.test.mjs

# 对照当前源码检查所有镜像的装机清单和虾盘云模型目录
node scripts/check-public-release.mjs

# 发布后，在构建该版本的源码上指定 release-uking.mjs 生成的本地发布清单
node scripts/check-public-release.mjs --manifest "$RELEASE_MANIFEST"

# macOS 上另外核对每条线路的 ZIP、内含应用版本和清单哈希
node scripts/check-public-mac-downloads.mjs
```

`check-public-release.mjs` 输出 JSON。默认只检查两类在线清单。指定本地发布清单时，另核对各站点的 `version.json`、Windows 主程序和安装包，以及本次计划包含的 Mac 安装脚本。下载地址取自客户端源码。包的字节数和 SHA-256 必须与本地发布快照一致，即使所有站点都提供同一份旧包也会报错。发布清单校验失败时不会开始下载。

退出码 0 表示本次检查项一致，1 表示有站点缺文件、响应异常或内容不一致，2 表示参数或本地输入有误。只更新在线装机清单或模型目录，无法更新客户端内置的音乐脚本。
