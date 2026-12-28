---
title: 快速开始
description: 青焰音乐日记快速开始：Windows / macOS / Linux 安装步骤、运行环境要求与首次使用流程。
---
# 快速开始

青焰音乐日记是一款本地优先的桌面音乐播放器：音乐文件留在你自己的硬盘上，播放器负责整理音乐库、歌词与封面，并记录听歌日记、统计与金句卡片。

## 运行环境

| 平台 | 架构 | 安装包 |
|---|---|---|
| Windows | x64 | NSIS 安装程序（`.exe`） |
| macOS | arm64（Apple Silicon） | DMG 磁盘映像（`.dmg`） |
| Linux | x64 | AppImage（`.AppImage`） |

当前发行包在 Windows x64、macOS arm64、Linux x64 上完成随包运行时（mpv）验收。其他架构请自行从源码构建。

## 安装

安装包统一发布在 [GitHub Releases](https://github.com/Cyanflame123Git123Hub/qingyan-music-player/releases)。

### Windows

1. 下载 `qingyan-music-player-setup-<版本>.exe` 并运行。
2. 按向导选择安装目录，可选创建桌面与开始菜单快捷方式。
3. **未签名提示**：当前发行包未做代码签名，Windows 可能显示「Windows 已保护你的电脑 / 发布者未知」。点击「更多信息 → 仍要运行」即可。

### macOS

1. 下载 `qingyan-music-player-setup-<版本>.dmg`，双击打开后把应用拖入「应用程序」。
2. **未签名提示**：当前发行包未签名。首次打开若被系统阻止，请前往「系统设置 → 隐私与安全性」，在安全提示中点击「仍要打开」；或右键应用图标选择「打开」。

### Linux

1. 下载 `qingyan-music-player-setup-<版本>.AppImage`。
2. 赋予可执行权限并运行：

```bash
chmod +x qingyan-music-player-setup-*.AppImage
./qingyan-music-player-setup-*.AppImage
```

若系统缺少 FUSE 运行库，请先安装 FUSE 2，或使用 `--appimage-extract-and-run` 参数运行。

## 首次启动

1. 打开侧边栏底部的 **设置 → 音乐文件夹**，点击「+ 添加文件夹」，选择存放音乐文件的目录并确认授权。应用会自动扫描并把音频文件加入音乐库。
2. 打开侧边栏 **音乐库**，可看到已入库的歌曲；点击任意歌曲的播放按钮即可开始播放。
3. 底部的播放栏提供播放 / 暂停、上一首 / 下一首、进度拖动、音量与静音控制，以及均衡器入口。

> 提示：首次扫描大目录可能需要一些时间。之后可在「设置 → 音乐文件夹」点击「重新扫描」，或在「音乐库 → 音乐库设置」中清理失效条目、去重、重新探测时长。

## 支持的音频格式

MP3、FLAC、WAV、OGG、M4A、AAC、WMA、Opus、APE、DSF、DFF、AIFF、ALAC、MKA。歌词支持同目录同名 `.lrc` / `.txt` / `.md` 自动探测，也可在歌词库手动关联。CUE 分轨索引（`.cue`）暂不支持，请先拆成单曲音频文件。

安装时已为上述 14 种音频格式与 `.lrc` 注册文件关联，双击即可唤起本应用；如需设为系统默认音频播放器，可在「设置 → 通用 → 设为默认音频播放器」打开系统默认应用设置（Windows）或查看对应平台操作步骤，选择系统层标识 `MusicPlayer` 由你确认后生效。该标识固定，不随自定义品牌名变化。

## 下一步

- [音乐库、歌词与封面](/guide/library)
- [播放、歌单与可视化](/guide/playback)
- [听歌日记与金句卡片](/guide/diary)
- [设置与数据管理](/guide/settings-data)
