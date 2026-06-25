# 视频转 GIF 压缩器

一个本地网页版工具，用来把视频转换成适合微信群聊发送和预览的 GIF。

## 主要功能

- `微信群聊质感`：默认模式，优先保留完整时长和画面质感，超出 10 MB 时自动逐步降低尺寸、颜色和帧率。
- `限制 10M`：更强压缩，适合必须控制体积的场景。
- `原清晰 GIF`：不限制大小，尽量保留原尺寸和原帧序列。
- 文件在浏览器本机处理，不上传服务器。

## 换一台电脑怎么用

### 1. 安装 Node.js

如果电脑还没有 Node.js，请先安装 LTS 版本：

https://nodejs.org/

安装完成后，重新打开命令行或 PowerShell，确认：

```bash
node -v
npm -v
```

### 2. 下载项目

可以在 GitHub 页面点击 `Code` -> `Download ZIP`，解压后进入项目文件夹。

如果会用 git，也可以：

```bash
git clone <GitHub 仓库地址>
cd gif-under-10m
```

本项目仓库地址：

```bash
git clone https://github.com/DPhoenixd/gif-under-10m.git
cd gif-under-10m
```

### 3. 一键启动

Windows 用户可以双击：

```text
start-windows.bat
```

脚本会自动执行 `npm install`，然后启动网页工具。

启动后打开：

```text
http://127.0.0.1:5177
```

### 手动启动方式

```bash
npm install
npm run start
```

## 重要说明

GIF 格式本身没有声音，而且最多 256 色。宣传海报类动图如果时长很长、尺寸很大、画面很复杂，就很容易超过微信直接预览的体积范围。

`微信群聊质感` 模式会优先保留完整表达，再尽量压到 10 MB 内。如果已经尽力仍然超出，它会提示你稍微缩短时长，或者改用 `原清晰 GIF` 后作为文件发送。

## 开发命令

```bash
npm run start
npm run build
npm run lint
```

## 技术栈

- React
- TypeScript
- Vite
- ffmpeg.wasm
- lucide-react
