# 虾盘云创作与技能更新交接

2026-12-13 在 U-King 1.6.0 开发版验证。公开下载与应用内更新用的四路 Mac 清单和实际 ZIP 均为 1.5.2。本次是本地维护，没有发布客户端、插件或服务端。发布前重新检查线上状态。

## 用户操作

1. 在「AI 创作 → 音乐与技能」选择一键安装或更新。安装结果按实际写入的工具显示。仅导出到本机时，先打开一次要用的 AI 工具再安装。
2. 在常用 AI 中复制示例或直接说需求。先看歌词、制作方案或本地请求预览。设备钱包由脚本在本机读取，配置说明和示例命令不含密钥。
3. 下载中断时，用原钱包、原类型和任务号取回。歌曲和配乐按实际下载到的文件交付。有一首晚到或失败，先保留已完成的歌。提交结果不明时先查原单和账单，明确要再付费做一版时才用 `--force-new`。
4. 只给用户主动选择过且仍保留的工具副本自动更新。手改版本会跳过自动更新，手动同步会保留编号备份。卸载时含本地改动的目录会移到备份区，界面显示路径。

## 维护范围

- U-King 内置 `uking-aigc` 负责各生成脚本、任务记录、下载校验与命令用法。主说明保留日常操作，较长的图像和视频示例在 `EXAMPLES.md`。
- 独立工坊 `aigc-studio` 1.0.1 和 DSH 插件 `@hfshfg/dsh-aigc` 0.1.5 共用钱包适配器。歌曲、歌词、配乐和视频支持按原任务号恢复。DSH 的歌曲、配乐和参考音频上传使用 `taskId`，独立脚本使用 `--task-id`。
- DSH 插件 `dsh-xiapan-media` 0.1.2 的视频续查参数是 `task_id`。只重试查询与下载。旧媒体链接兼容处理只针对已知服务路径。
- 部署脚本共享模块以本仓及钱包适配器的源文件为准。跨仓库核对命令默认只读。确需同步时再加 `--write`，已修改的目标文件需先合并。

## 离线验证

在仓库根目录执行。先构建 CLI，再用新 CLI 核对动作清单。界面检查需要本机可用的 Playwright 和 Chrome，加载本地构建并拦截请求。测试不读取真实钱包，不开户，不提交生成。

```sh
(cd src-tauri && cargo test --locked --offline --lib && cargo build --locked --offline --bin u-king-mini)
export UKING_PARITY_EXE="$PWD/src-tauri/target/debug/u-king-mini"
pnpm run action-parity:verify
pnpm build
node scripts/check-skillpack-install.mjs
node scripts/check-xiapan-music.mjs
node scripts/check-xiapan-media.mjs
UKING_TEST_CHANNEL=chrome node scripts/check-skillpack-ui.mjs
UKING_TEST_CHANNEL=chrome node scripts/check-dsh-desktop.mjs
node scripts/sync-xiapan-skills.mjs --studio "$STUDIO_REPO" --dsh "$DSH_AIGC_REPO" --media "$DSH_MEDIA_REPO"
```

`check-skillpack-install.mjs` 在隔离用户目录运行 CLI，覆盖仅导出、七种工具、示例命令、重复同步、保留两版手改内容和卸载。实际 DSH 技能提供器也已在隔离环境读取 `uking-aigc`。未用真实付费生成验证上游音质、成功率或账单。Windows 只做交叉编译检查和模拟界面验收。

## 发布时重新验证

- 发布前对干净的候选源码树运行 `node scripts/check-leak.mjs .`。不要将本机自检输出、历史备份或私有资料打入发行包。
- 在 Mac 上对候选 ZIP 与 DMG 运行 `scripts/verify-mac-release.py`。本地 ad-hoc 包仅供开发验证，不能据此认定签名公证和生产更新已通过。
- 发布后用 `node scripts/check-public-mac-downloads.mjs 1.6.0` 比对四路清单、ZIP 哈希和包内版本。单独更新技能安装清单无法升级客户端内嵌的创作脚本。
