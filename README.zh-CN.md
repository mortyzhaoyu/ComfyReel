[English](README.md) | 中文

# ComfyReel

**ComfyReel，基于 ComfyUI 的专业级开源无限画布创作工具。**

一个免费、开源的 AI 影视创作画布，运行在你自己的 ComfyUI 里。剧本、角色、分镜、片段、音乐和配音都是同一块画布上的节点；ComfyReel Agent 和你一起在画布上工作；所有图片、视频和音频模型都在你的显卡上运行，或在局域网里的其他 ComfyUI 机器上运行。

每个功能都有带截图的文档：**[comfyreel.org](https://comfyreel.org/zh)**（中文和英文）。

![ComfyReel 画布上的一部短片：故事、剧本、角色、分镜图、分镜视频、智能剪辑和成片](docs-site/images/canvas.webp)

## 功能

- **画布**：文本、图片、视频、音频、剧本、智能剪辑、3D 导演台和参考节点；连线就是引用；分组、预设、故事板视图、版本历史和回收站。
- **生成**：Qwen Image 2.1 和 Z-Image Turbo 出图；MiniMax H3 生成带同步音频的视频（文生、图生、首尾帧、全能参考、音频驱动、多镜头、关键帧、超长视频）；影视指导可设定风格、配色、构图、相机和节奏。
- **图片工具**：多角度、打光、宫格和设定图、高清、扩图、重绘、擦除、抠图、矢量化、元素编辑、图层分离、样机、全景。
- **视频工具**：样片转正片、片段重拍、智能续写、分两步的视频编辑（先改一帧，再应用到整段）、去字幕和主体消除、抠像、动作捕捉、音频分离、创意片头编辑器。
- **音频**：音乐、音效、配音、声音克隆、音色设计和 26 个内置音色。
- **剧本与分镜**：从大纲、故事或参考视频到分镜、资产、分镜图、视频和配音。
- **智能剪辑**：多轨时间轴，支持 AI 剪辑、标题和字幕；导出 MP4、Premiere 或剪映草稿。
- **3D 导演台**：用人偶、道具、灯光和机位排布场景，录制运镜，把手机当作相机。
- **角色**：角色造型室、十二个内置角色、主体库。
- **ComfyReel Agent 与 MCP**：Claude Code、Codex、Qwen Code、DeepSeek Harness、Hermes、CodeBuddy、OpenCode、Antigravity 或本地大模型可以驱动所有功能；任何本地 MCP 客户端也可以。

![视频编辑：原视频、改好的参考帧和修改后的视频](docs-site/images/video-edit-chain.webp)

## 安装

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/jtydhr88/ComfyReel
pip install -r ComfyReel/requirements.txt
```

重启 ComfyUI，打开 `http://127.0.0.1:8188/comfyreel/`（换成你的 ComfyUI 地址和端口）。3D 导演台的角色和动作随 ComfyReel 一起提供。字体库会在你第一次打开文字工具时自动下载（约 95 MB）。详见[快速开始](https://comfyreel.org/zh/guides/getting-started)。

## 模型

安装你要用的功能对应的模型即可。Qwen Image 2.1 覆盖出图和大部分图片工具，MiniMax H3 覆盖视频；菜单会标出缺少的内容和文件名。完整的文件、文件夹和节点包清单，以及按功能整理的速查表，见[模型](https://comfyreel.org/zh/guides/models)。文本、剧本和 ComfyReel Agent 使用本机上的 Agent，见 [ComfyReel Agent](https://comfyreel.org/zh/guides/agent)。

每个模型环节都可以换成你自己的 ComfyUI 工作流，见[自定义工作流](https://comfyreel.org/zh/guides/custom-workflows)。任意工作流还能做成你自己的动作，有自己的输入和参数，出现在节点工具栏、模型列表或自定义节点里，见[自定义动作](https://comfyreel.org/zh/guides/custom-actions)。

## 使用

从首页或空画布开始，空画布上有 **一句话出图**、**故事变分镜** 等现成组合。各部分的说明：

[画布](https://comfyreel.org/zh/guides/canvas) · [生成](https://comfyreel.org/zh/guides/generate) · [图片工具](https://comfyreel.org/zh/guides/image-tools) · [视频工具](https://comfyreel.org/zh/guides/video-tools) · [音频](https://comfyreel.org/zh/guides/audio) · [剧本与分镜](https://comfyreel.org/zh/guides/script-storyboard) · [智能剪辑](https://comfyreel.org/zh/guides/timeline) · [3D 导演台](https://comfyreel.org/zh/guides/director-3d) · [ComfyUI 实例](https://comfyreel.org/zh/guides/comfyui-instances)

## 已知限制

- MiniMax H3 每段生成 5 到 15 秒；更长的视频靠关键帧、超长视频或配乐驱动。
- 视频编辑、主体替换和视频转绘支持 15 秒以内的视频；框选或画笔圈出的修改区域需要固定机位。
- 去字幕处理硬字幕中的中文和英文。
- 配音里的停顿标记会比写的短。

更多见[问题排查与限制](https://comfyreel.org/zh/guides/troubleshooting)。

## 开发

先 `npm install`，然后 `npm run dev`（Vite，代理到 `http://127.0.0.1:8188`，可用 `COMFY_URL` 修改）、`npm run build` 重新构建 `dist/`、`npm run check` 运行完整检查、`npm run e2e` 对着模拟的 ComfyUI 做端到端回放。Python 测试：`python -m pytest tests -c pyproject.toml`。文档站在 `docs-site/`。

`nodes/vendor/mossformer2/` 里的语音降噪网络移植自 [ClearerVoice-Studio](https://github.com/modelscope/ClearerVoice-Studio)（Apache-2.0），`nodes/vendor/torchaudio_ports/` 里的 Hybrid Demucs 分离和相位声码器移植自 [torchaudio](https://github.com/pytorch/audio)（MIT 和 BSD-2-Clause）；授权和声明文件在对应文件夹里。

## 许可证

[GPL-3.0](LICENSE)
