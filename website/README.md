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

`check-public-release.mjs` 输出 JSON。默认只检查两类在线清单。指定本地发布清单时，另核对各站点的 `version.json`、Windows 主程序和安装包。下载地址取自客户端源码。包的字节数和 SHA-256 必须与本地发布快照一致，即使所有站点都提供同一份旧包也会报错。发布清单校验失败时不会开始下载。

退出码 0 表示本次检查项一致，1 表示有站点缺文件、响应异常或内容不一致，2 表示参数或本地输入有误。只更新在线装机清单或模型目录，无法更新客户端内置的音乐脚本。
